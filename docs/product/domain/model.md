# Domain model — entities, design rules, invariants and the ledger rules

**What:** the entities Nech stores (key fields, grouped by bounded context), the eleven design rules every table obeys, invariants I1–I20 (+ I3b, I4b) as named tests, and the rule sets a session needs before it touches money: Sankey taxonomy, transfers, recurring, dedup, FX, envelopes; it closes with the midday → Nech fork checklist. **Why:** three lanes build against one ledger; a rule written once here is cited by block briefs, pgTAP and goldens instead of being re-derived per PR, and the trust-killers of personal finance (false transfers, lost edits, resurrecting duplicates, inflated income, a Sankey that does not balance) are refused by invariant, not by review. **How:** schema is declarative SQL in `packages/supabase/supabase/schemas/NN_*.sql` (D22, ADR 0003) with the Drizzle schema derived; every invariant below is a test name a brief cites in its Gate line; terms are the glossary's (`../glossary.md`); decisions cite the plan table (`D19`) and ADRs (`ADR 0013`).

Contexts and file bands: [`context-map.md`](./context-map.md). Events: [`events.md`](./events.md). Views that render these rows: [`../design-system.md`](../design-system.md) §7. States that are "not available" rather than 0: [`../module-map.md`](../module-map.md).

## 1. Design rules (non-negotiable)

| # | Rule | Source |
|---|---|---|
| R1 | **Money** = `amount_minor bigint` + `currency char(3)` + `currencies(code, exponent, is_iso, name)`. Drizzle custom type `minorUnits()` returns a JS `number` (safe < 2^53) so no `BigInt` leaks past the driver into tRPC/REST/MCP/CLI. FX rates `numeric(20,10)`. `base_amount_minor = round_half_even(amount_minor × rate × 10^(exp_base − exp_src))`. Crypto only as holdings (`numeric(38,18)` qty × price), never as cash minor units. Never midday's `numeric(10,2)`. | D19, ADR 0003, P7 |
| R2 | **Sign**: negative = outflow, positive = inflow, in the Account's currency; adapters normalise (Plaid inverts; Salt Edge native, though v6 does not document its sign: every signed sample is negative = outflow, and a B16 fake-provider fixture asserts it before any row persists — Salt Edge research [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)). | ADR 0015 |
| R3 | **Single-entry** Transactions as providers deliver + explicit `transfers` pair table + `kind`. No double-entry. Rows Nech created carry `synthetic = true` (one-sided mirror, manual-loan interest accrual) and participate in reports but never in provider reconciliation or dedup tiers 1–4. | ADR 0015 |
| R4 | **Two classification axes**: the user's Category tree × the system's Flow type. `categories.flow_type_default` applies to outflows only; inflows are `income` unless `kind` says otherwise (§4). | D27, D46, ADR 0013 |
| R5 | **One Account per currency**; a Wallet is a display grouping of sibling Accounts (Revolut GBP/EUR/USD). `amount_minor` is always in the Account's currency: a provider amount in another currency goes to `original_*` and `amount_minor` is derived from provider exchange info or the balance delta, else the row is quarantined `status = needs_review`. One unknown→known currency transition is allowed while the Account has zero rows. | D3, I12 |
| R6 | **FX snapshot on every monetary row** (`base_amount_minor, base_currency, fx_rate, fx_rate_date`) taken at `effective_date = coalesce(authorized_date, booked_date)`, the one date used for FX, budgets, recurring detection, Sankey periods and month boundaries. Spend converts at effective date; net worth and holdings at report date. | D3, D50, ADR 0012 |
| R7 | **Provider rows are never hard-deleted**: `merged_into_id` / `superseded_by_id`. `modified[]` / `removed[]` addressed to a merged row apply to its canonical. | ADR 0014 |
| R8 | **Globals** (`merchants*`, `institutions`, `securities*`, `security_prices`, `fx_rates`, `currencies`, `country_profiles`, `account_kind_labels`, `account_wrappers`, `tax_rules`, `credit_market_rules`, `student_loan_plans`, `import_presets`, global `categories`, `category_mappings`) are written only through the audited superadmin door (`superAdminProcedure` with the `platform_audit` tee) or `nech_jobs` system jobs; everything else carries `space_id` and RLS. | D34, D38, ADR 0009 D6 |
| R9 | **Tenancy**: one Space per User (`spaces.owner_id`), renamed mechanically from the fork at B01; the `(db, spaceId, …)` query shape and `private.space_ids_for_user()` RLS helper are kept; a shared Space is fog — the model would admit a membership row later, the V1 product never shows one. | D4, D23, ADR 0004 |
| R10 | **One schema source**: declarative SQL in `packages/supabase/supabase/schemas/NN_*.sql`; `packages/db/src/schema/*.ts` is derived (every `pgPolicy()` stripped); `bun run schema:drift` (`tooling/stack/schema-drift.ts`, B02/S4) diffs `drizzle-kit pull` against it and applies the `bigint → minorUnits()` mapping post-pull. One migration runner (CI `migrate` job), additive-only. | D22, ADR 0003, ADR 0005 |
| R11 | **Identity**: Transactions keyed `(account_id, provider_txn_id)`; the Account's identity survives relink through tiers (`persistent_account_id` → IBAN / sort-code + mask → currency + type + name); `connections.supersedes_connection_id` links a relink to its predecessor; Salt Edge `extra.id` (the bank's own reference) is dedup tier 1.5 where the Institution declares it. | ADR 0014, I4, I4b |

Also binding across the model: **multi-market from day one** (D35, ADR 0012) — no UK-first defaults in code; base currency chosen at onboarding and switchable only by a background recompute; taxonomy defaults, tax-year rules, allowances, tax wrappers, consent kinds and Provider routing are data in `country_profiles` + `account_kind_labels` + `account_wrappers` + `tax_rules` + country-tagged global `categories`, and credit-market rules in `credit_market_rules` + `student_loan_plans`, seeded for UK, EU and US (ADR 0012 D1, D7, D8, ADR 0016 D9, R13); the locale is a seeded BCP 47 tag and number and date formats come from CLDR through `Intl`, never from a seed (ADR 0012 D5). **Everything is replayable** (D65): `sync_runs` with Trigger run ids, cursors committed only after the upsert succeeds, idempotency keys, the raw `provider_webhooks` log, `import_batches.undone_at`, audit-band `activities` with `undo`, `rule_runs`.

## 2. Entities by context

Key fields only; types follow R1 (`*_minor` = `bigint` minor units in the row's currency). `enc` = AES-GCM in the `private` schema (D20, ADR 0009). `global` = no `space_id` (R8).

### Access · Platform

| Entity | Key fields | Rules |
|---|---|---|
| `users` | `id = auth.users.id`, `locale` (BCP 47), `timezone`, `date_format` (nullable), `number_format` (nullable), `home_country` | one Space per User; numbers, dates and week starts render through `Intl` (CLDR) from `locale`, defaulted from `country_profiles.locale_default`; `date_format` and `number_format` are per-user overrides, null meaning the locale's CLDR pattern (D16, ADR 0012 D5) |
| `spaces` | `owner_id`, `name`, `base_currency`, `home_country`, `inbox_slug`, `inbox_slug_rotated_at`, `plan` (reserved, default `beta`, D41), `flags[]`, `settings jsonb` (`budget_pending_counts` default true per D60, `sankey_basis` default `accrual`, `cash_account_id`, `recurring.detection` `suggest\|auto\|off` default `suggest` per B20) | the RLS tenant; `base_currency` changes only via `ledger.recompute_base` (D35) |
| `private.user_kyc` | `user_id`, `full_name`, `date_of_birth`, `citizenship_code`, `type_of_account`, `eula_accepted_at`, `collected_at` | collected lazily on first Salt Edge connect (D49); no `authenticated` grant; in the GDPR export/delete cascade; the field set is pending G13 (#176), because Salt Edge's Partner Customer needs only a verified email and its `kyc` object is optional (Salt Edge research [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) |
| `country_profiles` (global) | `code`, `name`, `currency_default`, `locale_default` (BCP 47 tag, never a format), `timezone_default`, `tax_year_start` (`{month, day}`: `{4, 6}` for GB, `{1, 1}` for every other seeded country, no fiscal years; `util.tax_year(country, date)` returns the tax-year key, ADR 0012 D8), `consent_kind` (`uk90\|eu180\|plaid`), `providers_in_order[]` | data-only seeds per country (UK; EU DE/FR/NL/ES/IE/IT; US) from R13; read at onboarding, by the connect flow, by card `allocation_rule` defaults and the tax-year report; band `30–32`, lands B10 (D35, ADR 0012 D1, D6) |
| `account_kind_labels` (global) | `country_code`, `kind`, `label` | display names of `accounts.kind` per market; seeded with `country_profiles`; tax wrappers (ISA, 401k, Livret A) are `account_wrappers`, never kinds (ADR 0012 D7) |
| `account_wrappers` (global) | `code` (e.g. `gb.isa.cash`), `country_code`, `kind`, `net_worth_group`, `liquidity` (`instant\|notice\|locked`), `tax jsonb` (`{in, growth, out}`), `allowance_group`, `available_from`, `available_to`, `provider_subtypes jsonb` (`{plaid: ["cash isa"]}`), `labels jsonb` | the tax wrapper as data beside `accounts.kind`; only Plaid names one (investment subtypes), so it is suggested and User-confirmed; a wrapper closed to new contracts keeps its row and gains `available_to`; band `30–32`, lands B10 (ADR 0012 D7, [R13](https://github.com/nech-ai/nech/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)) |
| `tax_rules` (global) | `country_code`, `kind` (`allowance\|attribution`), `group`, `limit_minor`, `currency`, `condition jsonb` (`{age_lt}`), `attribution jsonb` (`return_due_date_excl_extensions`, `{day_of_next_year, weekend}`), `effective_from`, `effective_to`, `source_url` | effective-dated allowances (GB ISA £20,000; GB cash ISA £12,000 under 65 from 2027-04-06) and contribution attribution windows (US IRA until the return due date; CA RRSP until day 60 of the next year, next business day), keyed by `util.tax_year`; band `30–32`, lands B10 (ADR 0012 D8) |
| `currencies` (global) | `code`, `exponent`, `is_iso`, `name`, `symbol` | ISO 4217 plus non-ISO exponents; crypto rows are `is_iso = false` and only priced holdings |
| `private.platform_admin` | `user_id`, `capabilities[]` (`governance\|support`), `granted_at`, `granted_by` | the owner is the only row (D18); never a flag on `users`; never self-grantable; AAL2; no act-as (D34, ADR 0009 D6) |
| `private.platform_audit` | `id`, `admin_id`, `capability`, `door`, `target_kind`, `target_id`, `space_id` (nullable), `before jsonb`, `after jsonb`, `request_id`, `at` | append-only tee for every superadmin write; single writer `private.record_platform_operation()`; no FK, outlives the admin (D38; B02 is the source of these columns) |
| `private.platform_settings` | `key`, `value jsonb`, `updated_by`, `updated_at` | keyed, non-secret platform facts (Salt Edge Test clock, Connection counter; [`../module-map.md`](../module-map.md) §5); written only by the superadmin door; lands B02 (`06_private_platform.sql`), rows written from B16 |

### Connections

| Entity | Key fields | Rules |
|---|---|---|
| `institutions` (global) | `provider`, `provider_ref`, `name`, `country_codes[]`, `logo_path`, `consent_max_days`, `max_fetch_interval_days`, `supported_extra_fields jsonb` | synced by `platform.sync_institutions` (Salt Edge with `include_ais_fields=true`; its public provider list omits `max_consent_days`); `consent_max_days` null = no limit; `max_fetch_interval_days` (Salt Edge default 60) caps the history a fetch can return; `supported_extra_fields` says whether `extra.id` is sent (Salt Edge research [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)); logo rendered as plain `<img>` |
| `connections` | `space_id`, `provider` (`saltedge\|plaid\|manual\|csv`), `institution_id`, `supersedes_connection_id`, `status` (`active\|syncing\|needs_reauth\|expired\|disconnected`), `consent_kind` (`eu180\|uk90\|plaid`), `consent_expires_at`, `sync_cursor`, `next_refresh_possible_at`, `last_synced_at`, `error_class`, `provider_status` (`pending\|test\|live`) | `provider_ref` lives encrypted in `private.provider_credentials`; the Provider word `item` appears only inside `packages/banking/src/providers/**`; GoCardless is deleted, being closed to new sign-ups ([R1](https://github.com/nech-ai/nech/blob/research/gocardless-availability/docs/research/gocardless-availability.md), ADR 0008 D6) |
| `consents` | `connection_id`, `provider_consent_id`, `scopes[]`, `period_days`, `expires_at`, `revoke_reason`, `collected_by` | `period_days` = the Institution's `consent_max_days` (omitted when null) and `expires_at` is stored from the Provider's response, never assumed: EU Consents reach 180 days only where the Institution allows it (Salt Edge research [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)); drives reconnect UX and `consent.expiring` |
| `sync_runs` | `connection_id`, `trigger_run_id`, `started_at`, `finished_at`, `status`, `stats jsonb` (added/modified/removed/pending), `cursor_before`, `cursor_after` | one status surface for UI, MCP and CLI (Broadcast-from-DB, never Postgres Changes) |
| `provider_webhooks` | `provider`, `event_type`, `item_ref`, `payload jsonb`, `received_at`, `processed_at`, `idempotency_key` unique | written first, 200-on-drop; replayable (D65) |
| `private.provider_credentials` | `connection_id`, `provider`, `access_token enc`, `refresh_token enc`, `key_version`, `rotated_at` | decrypted only in the Fly API behind `internalProcedure`; never on Trigger |
| `private.saltedge_customers` | `space_id`, `customer_id`, `created_at` | created only after the User's email is verified; `DELETE /customers` on Space deletion |

### Ledger

| Entity | Key fields | Rules |
|---|---|---|
| `wallets` | `space_id`, `name`, `institution_id`, `sort` | display only (D3); never a balance holder |
| `accounts` | `space_id`, `connection_id`, `wallet_id`, `provider_account_id`, `persistent_account_id`, `iban enc`, `sort_code enc`, `mask`, `name`, `kind` (`checking\|savings\|credit_card\|loan\|mortgage\|investment\|crypto\|ewallet\|cash\|property\|vehicle\|pension\|other`), `wrapper_code` (nullable → `account_wrappers`; ADR 0012 D7, lands B23), `classification` (`asset\|liability`), `balance_type` (`cash\|non_cash\|investment`), `currency`, `current_minor`, `available_minor`, `credit_limit_minor`, `cost_basis_method`, `enabled`, `manual`, `opened_at`, `closed_at`, `sync_from_date`, `history_complete_from` | one row per stable identity (R11); `currency` immutable once rows exist; liability balances stored positive = owed (I7); a tax wrapper is `wrapper_code`, never a new `kind`, and net worth groups by its `net_worth_group`, falling back to `kind` |
| `account_balances_daily` | `account_id`, `date`, `balance_minor`, `cash_minor`, `holdings_minor`, `source` (`provider\|derived\|reverse_derived\|valuation\|adjustment`) | reverse derivation stops at `history_complete_from`; earlier = `not_available`, never 0 |
| `valuations` | `account_id`, `date`, `value_minor`, `kind` (`reconciliation\|opening_anchor\|current_anchor`), `note` | manual anchors for property/vehicle/pension/crypto |
| `transactions` | `space_id`, `account_id`, `provider_txn_id`, `provider_bank_ref`, `pending_provider_id`, `fingerprint`, `booked_date`, `authorized_date`, `effective_date` (generated), `amount_minor`, `currency`, `base_amount_minor`, `base_currency`, `fx_rate`, `fx_rate_date`, `original_amount_minor`, `original_currency`, `status` (`pending\|posted\|excluded\|needs_review`), `kind`, `flow_type`, `flow_type_override`, `category_id`, `merchant_id`, `merchant_source`, `merchant_confidence`, `raw_description`, `display_name`, `counterparty_name`, `method`, `mcc`, `payment_channel`, `provider_category`, `provider_mode` (`normal\|fee\|transfer`), `country_code`, `country_source`, `country_confidence`, `lat`, `lon`, `recurring_series_id`, `trip_id`, `transfer_id`, `reconciled_at`, `merged_into_id`, `superseded_by_id`, `locked_fields[]`, `splits_stale`, `synthetic`, `notes`, `manual`, `import_batch_id` | `kind ∈ standard\|transfer\|cc_payment\|cash_advance\|balance_transfer\|loan_payment\|loan_interest\|refund\|adjustment\|cash_withdrawal`; `flow_type ∈ income\|essential_regular\|discretionary_irregular\|fees_interest\|savings_investment\|loan_principal\|refund\|transfer\|uncategorised`; fts + trgm indexes kept from the fork |
| `transaction_splits` | `transaction_id`, `amount_minor`, `category_id`, `flow_type`, `note` | Σ = parent (I1); never its own transfer |
| `tags`, `transaction_tags` | `space_id`, `name`, `colour` · `(transaction_id, tag_id)` | free Tags (trips, people, projects); never "label" |
| `attachments` | `transaction_id`, `inbox_item_id`, `path` (vault), `kind` (`receipt\|invoice\|statement`), `extracted jsonb`, `line_items jsonb` | linked on `receipt.match_confirmed` |
| `import_batches` | `space_id`, `account_id`, `source` (`csv\|ofx\|qif\|preset`), `file_path`, `mapping jsonb`, `signage`, `row_count`, `status`, `undone_at`, `superseded_from_date` | undo honours I19; overlap handled by I18 |
| `import_presets` (global) | `slug`, `institution_name`, `country_code`, `mapping jsonb`, `signage`, `date_format`, `decimal_separator` | the owner's eight banks first (Monzo, Starling, Barclays, Amex, Revolut, Wise, EU, US; D45); a Haiku-class mapping (`NECH_MODEL_FAST`) fills the rest; band `18–19`, B11 |
| `transfers` | `space_id`, `outflow_txn_id`, `inflow_txn_id`, `fee_txn_ids[]` (real provider fee rows only), `kind` (`transfer\|cc_payment\|cash_advance\|balance_transfer\|loan_payment\|cash_withdrawal`), `status` (`auto\|confirmed`), `fx_rate_date` (= outflow effective date), `fx_spread_minor` (derived; `NULL` = "not available"), `score`, `evidence jsonb` | both legs carry `transfer_id` and the pair's `kind`; spread is a column, never a row (I2, ADR 0015 D1, D4) |
| `transfer_suggestions` | `space_id`, `a_id`, `b_id`, `kind`, `score`, `evidence jsonb`, `status` (`open\|accepted\|rejected`) | the Transfer suggestion: a scored pair below auto-link; accepted → a `transfers` row with `status = confirmed`; rejected → `rejected_transfers` (ADR 0015 D3, D5) |
| `rejected_transfers` | `space_id`, `a_id`, `b_id`, `reason`, `at` | never re-suggested; carried across supersession and merge |
| `duplicate_candidates` | `space_id`, `a_id`, `b_id`, `tier`, `score`, `evidence jsonb`, `status` (`open\|merged\|dismissed`) | dismissed follows the row across supersession |
| `reconciliations` | `account_id`, `statement_date`, `statement_minor`, `ledger_minor`, `difference_minor`, `status`, `inbox_item_id` | statement-vs-ledger per Account/date; marks `transactions.reconciled_at` |
| `fx_rates` (global) | `date`, `base`, `quote`, `rate numeric(20,10)`, `provider` · unique `(date, base, quote)` | dated history, never latest-only (§8) |

### Enrichment

| Entity | Key fields | Rules |
|---|---|---|
| `merchants` (global) | `canonical_name`, `slug`, `domain`, `wikidata_id`, `nsi_id`, `country_codes[]`, `mcc[]`, `default_category_id`, `logo_path`, `logo_source`, `logo_etag`, `status` (`pending\|approved\|rejected\|retired`), `takedown`, `merged_into`, `submitted_by`, `approved_by` | only Platform Admins approve (I9); no employee id on user-visible rows |
| `merchant_aliases` | `merchant_id`, `kind` (`exact\|normalized\|regex\|prefix\|provider_entity`), `pattern`, `provider`, `country`, `weight`, `scope` (`global\|space`), `space_id` | user corrections create space aliases; promotion to global after ≥3 independent Spaces or admin approval |
| `merchant_submissions` | `space_id`, `raw_descriptor`, `proposed_name`, `domain`, `logo_upload_path`, `evidence`, `dedup_hits jsonb`, `status`, `reviewed_by`, `decision_note` | reviewed via `merchants_review_*` doors behind `merchants.admin` (D38) |
| `space_merchant_overrides` | `space_id`, `merchant_id`, `display_name`, `logo_path` | private Nice name / logo |
| `categories` | `space_id` (null = global), `parent_id`, `slug`, `name`, `icon`, `colour`, `flow_type_default` (outflows only), `system`, `excluded`, `country_codes[]`, `cadence_hint jsonb` (e.g. `{every: month, count: 10, starts: "04"}` for Council tax), `amount_agnostic`, `payee_hints[]` | global seeds are country-tagged ("Council tax" for `GB`, "Property tax" for `US`; ADR 0012 D1); a country commitment child is reached only by its seeded `payee_hints` plus its `cadence_hint`, never by a Provider code; `util.slugify` authored in `08_functions.sql` |
| `category_mappings` (global) | `provider` (`plaid_pfc_v2\|saltedge_v6\|mcc`; importers add `ofx`, `monarch`, `lunchmoney`, `ynab` in B31), `provider_code`, `country` (`*` = every market), `category_id`, `match` (`exact\|parent_only`) | PFC v2, Salt Edge personal tree and MCC → Category; a code that merges commitments (PFC v2 `GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT`, Salt Edge `fees_and_charges.taxes`, MCC 9311) maps `parent_only` and never `exact` to a country child; a late hint, never the first pass (ADR 0012 D1, [R13](https://github.com/nech-ai/nech/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)) |
| `rules` | `space_id`, `name`, `priority`, `active`, `effective_from`, `conditions jsonb`, `actions jsonb` (category / merchant / name / flow_type / tags) | preview with affected count; retroactive apply; never overwrites `locked_fields` (I5) |
| `rule_runs` | `rule_id`, `affected_count`, `status`, `undo jsonb`, `at` | replayable (D65) |

### Recurring & Calendar

| Entity | Key fields | Rules |
|---|---|---|
| `recurring_series` | `space_id`, `merchant_id` \| `name_key`, `direction`, `amount_cluster_id`, `match_rule jsonb` (`{name_key, amount_min_minor, amount_max_minor, day_window, account_id?}`, editable), `primary_account_id`, `cadence` (`weekly\|biweekly\|semi_monthly\|monthly\|quarterly\|annual\|irregular`), `day_rule jsonb`, `expected_minor`, `currency`, `membership_tolerance_pct` (default 25), `expected_tolerance_pct` (learned), `amount_agnostic`, `next_expected`, `last_seen`, `status` (`early_detection\|mature\|tombstoned\|muted`), `importance` (`essential\|subscription\|income\|transfer\|other`), `flow_type_override`, `user_confirmed`, `source` (`own\|plaid`), `provider_stream_id` (Plaid hint only) | keyed on Merchant, not Account (§6); one Merchant may carry several series, each with its own match rule; member Transaction ids are persisted, so a series survives Merchant re-resolution (B18) and renames; `importance = transfer` for standing orders; no Salt Edge `source` in V1 ([R12](https://github.com/nech-ai/nech/blob/research/recurring-provider-apis/docs/research/recurring-provider-apis.md)) |
| `recurring_events` | `series_id`, `kind` (`amount_changed\|account_changed\|missed\|resumed\|matured\|tombstoned`), `at`, `payload jsonb` | price rises and card switches are events, never "cancelled" |
| `recurring_rejections` | `space_id`, `match_rule jsonb` (of the dismissed suggestion), `at` | a dismissed suggestion is never re-proposed by `recurring.detect`; follows supersession and merge like `rejected_transfers` (B20/S3, [R11](https://github.com/nech-ai/nech/blob/research/community-wishlists/docs/research/community-wishlists.md)) |
| `bill_occurrences` | `series_id` (nullable), `source` (`series\|invoice\|manual\|card_due\|loan_payment`), `inbox_item_id`, `expected_date`, `expected_minor`, `override_amount_minor`, `currency`, `transaction_id`, `status` (`expected\|overdue\|paid\|paid_different\|late\|missed\|skipped`) | the calendar is the union of sources (§6); an `overdue` occurrence stays in remaining committed spend until it is paid or skipped |

### Budgets & Goals (envelopes, D30, D54, D59, D60)

| Entity | Key fields | Rules |
|---|---|---|
| `budgets` | `space_id`, `period` (the month's first day), `status` | one Budget per calendar month; zero-based; payday-anchored periods wait on G1 (#152) (B22/S1, [R14](https://github.com/nech-ai/nech/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md)) |
| `tbb_pools` | `budget_id`, `currency`, `income_minor`, `assigned_minor`, `held_minor` (held for next month) | one "To be budgeted" pool per currency per period (D59); `available = income + last month's pool + last month's hold − last month's cash overspend − assigned − held`; may go negative ("Assigned too much"), and new income in that currency covers it first (B22/S2) |
| `envelopes` | `space_id`, `name`, `kind` (`standard\|card_payment`), `category_ids[]`, `currency` (fixed at creation), `target jsonb` (`{behaviour: set_aside\|refill\|have_balance, cadence: {unit: week\|month\|year, every}, due_day, target_date, amount_minor}`), `carry_negative` (stored per month, applies from the chosen month onwards), `sort`, `archived_at` | currency immutable (D54); `available = assigned − activity + rollover`; one `card_payment` Envelope per credit Account in its currency, created automatically (B22/S4) |
| `envelope_assignments` | `budget_id`, `from_envelope_id` (null = the pool), `to_envelope_id` (null = the pool), `amount_minor`, `from_currency`, `from_amount_minor`, `fx_rate`, `fx_rate_date`, `converted`, `group_id`, `actor`, `source` (`user\|card_auto\|rollover\|template\|agent`) | one row per money movement, pool → Envelope or Envelope → Envelope (B22/S1, R14); cross-currency assignment allowed with an FX snapshot, shown as "converted" (D59) |
| `envelope_activity` | `envelope_id`, `budget_id`, `transaction_id` \| `split_id`, `amount_minor` (at effective-date rate), `fx_rate`, `pending` | consumes `kind ∈ {standard, refund}` (I16; a refund nets against its matched purchase's Envelope); pending counted per `spaces.settings.budget_pending_counts` (D60) |
| `goals` | `space_id`, `kind` (`envelope_target\|savings`), `envelope_id` \| `account_ids[]`, `target_minor`, `currency`, `target_date`, `monthly_minor`, `eta_date` (derived) | YNAB-style targets on Envelopes + account-linked savings Goals with ETA (D60) |

A **Budget line** is derived, not stored: one Envelope's assigned, activity, available and rollover for one Budget period (`envelope_assignments` × `envelope_activity`). There is no `budget_lines` table — D30 replaced the final revision's category caps. A `kind = refund` row nets against its matched purchase's Envelope (I16, D46). B22 takes the residual mechanics from [R14](https://github.com/nech-ai/nech/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md): a cash overspend reduces next month's pool in the Envelope's currency, a credit overspend shows as underfunding on the card's `card_payment` Envelope, and `carry_negative` keeps a negative balance in its Envelope instead. G1 (#152) still rules on payday-anchored periods and on spend in one currency charged to an Envelope in another, which converts at the effective-date rate until then (D59).

### Credit & Loans (Debts-lite B22b in W3, full B26 in W4; ADR 0016)

| Entity | Key fields | Rules |
|---|---|---|
| `card_terms` | `account_id`, `interest_rate_quote jsonb` (per bucket `purchase`, `cash`, `bt`, `mt`, `promo[]`, `instalment[]`, plus one `representative`: `{value, basis: monthly\|simple_annual\|effective_annual\|nominal_apr, kind: rate\|representative, dp}`), `day_count` (`365\|360`), `rounding` (`truncate\|half_up\|half_even`), `statement_rule jsonb`, `due_days`, `min_payment_rule jsonb` (`max(pct_of_balance, k × interest + k × fees, interest + fees + pct_of_rest, floor) + fee_due`), `fees jsonb`, `promo_periods jsonb` (`{bucket, rate, until, deferred_interest}`), `allocation_rule` (`highest_rate_first\|{minimum, excess}\|issuer_custom\|lowest_rate_first\|pro_rata`) | DPR derived from an accrual-rate quote — the issuer's printed rate is the input, an `effective_annual` entry is converted and flagged derived — never from a representative APR; a GB `min_payment_rule` is linted against CONC 6.7.5R (B26); `allocation_rule` defaulted from `country_profiles`: GB `highest_rate_first` over the whole payment with fixed instalments carved out (CONC 6.7.4R), US `{minimum, excess}` (Reg Z 1026.53) (ADR 0016 D1, D4; [R10](https://github.com/nech-ai/nech/blob/research/credit-loan-semantics/docs/research/credit-loan-semantics.md)) |
| `card_statements` | `account_id`, `period_start`, `period_end`, `observed`, `bucket_balances jsonb` (`{purchase, cash, bt, promo[]}`), `statement_minor`, `min_due_minor`, `due_date`, `paid_minor`, `interest_minor`, `paid_in_full`, `state_after` (`transactor\|revolving`), `trailing_interest_due` | observation-first (Salt Edge `statement_cut_date`, Plaid last statement); `statement_rule` is the projection fallback; the table and its projected rows (`observed = false`) land with B22b, the observed ingest with B26 (ADR 0016 D8) |
| `loan_terms` | `account_id`, `principal_minor`, `credit_product` (`dpc\|deferred_interest\|instalment_plan\|personal\|mortgage\|student_p1\|student_p2\|student_p4\|student_p5\|student_pgl\|us_federal`), `repayment_type` (`repayment\|interest_only\|income_contingent`), `rate_type` (`fixed\|variable\|tracker`), `rate`, `margin`, `interest_basis` (`monthly\|daily_365\|daily_360`), `term_months`, `start_date`, `payment_day`, `overpay_mode` (`reduce_term\|reduce_payment`), `erc_rules jsonb` (`{schedule: step_by_year[] \| per_remaining_year {pct, daily, cap_pct}, allowance: {pct, base: original_loan\|anniversary_balance, carry_over}, free_final_months}`), `interest_posting` (`lender\|synthetic`) | income-contingent loans (student plans, `us_federal`) excluded from avalanche/snowball by default; `dpc` (0%, mandatory instalments) last in avalanche; a `deferred_interest` balance must clear before its promotion ends or the retroactive interest lands; ERC is contractual and a GB fixed-rate `personal` loan's is also capped by s.95A (ADR 0016 D5, D9) |
| `loan_rate_periods` | `loan_id`, `from`, `to`, `rate`, `kind` | rate schedule |
| `loan_schedule_rows` | `loan_id`, `period`, `date`, `payment_minor`, `principal_minor`, `interest_minor`, `balance_minor`, `source` (`contract\|projected`) | drives synthetic interest accrual when `interest_posting = synthetic` (I17) |
| `payoff_plans` | `space_id`, `strategy` (`avalanche\|snowball\|custom`), `monthly_budget_minor`, `currency`, `order[]`, `include_income_contingent`, `result jsonb` (debt-free date, interest saved, per-debt schedule), `computed_at` | a simulation per bucket with allocation order; read model of `debts_payoff_plan` |
| `credit_market_rules` (global) | `market`, `rule` (`min_payment_floor\|persistent_debt\|early_repayment_cap\|dpc_regulated_from\|s75_range`), `params jsonb`, `source_url`, `effective_from`, `effective_to` | one effective-dated pack per market (GB: CONC 6.7.5R, 18 months / £200, s.95A, DPC from 2026-07-15, s.75 £100–£30,000; US: QM prepayment caps; EU: CCD2 1% / 0.5% from 2026-11-20); no market rule is a code literal; band `55–59`, seeded by B26 (ADR 0016 D9) |
| `student_loan_plans` (global) | `market`, `tax_year`, `plan`, `threshold_minor`, `rate`, `interest_rule jsonb`, `write_off_years`, `effective_from` | read by `income_contingent` loans; with several plans the lowest threshold applies; GB 2026-27: P1 £26,900, P2 £29,385 (frozen to 2029-30), P4 £33,795, P5 £25,000, PGL £21,000 at 9% (6% PGL); band `55–59`, seeded by B26 (ADR 0016 D9) |

### Investments (B27, D31)

| Entity | Key fields | Rules |
|---|---|---|
| `securities` (global) | `ticker`, `isin`, `figi`, `name`, `type`, `currency`, `price_currency`, `price_exponent_shift` | GBX → GBP via exponent shift |
| `security_prices` (global) | `security_id`, `date`, `price numeric(38,18)`, `price_currency`, `source`, `priority` | carry forward on gaps; Dietz fallback when missing |
| `trades` | `account_id`, `security_id`, `kind` (`buy\|sell\|dividend\|dividend_reinvested\|contribution_external\|fee\|split\|transfer`), `qty numeric(38,18)`, `price`, `price_currency`, `fee_minor`, `fee_currency`, `date`, `provider_ref` | dividends are Sankey income only when withdrawn to a cash Account |
| `lots` | `trade_id`, `qty_open`, `cost_minor`, `cost_currency` | FIFO / specific-ID only; Section 104 is a pure function over full history (never incremental) |
| `holdings_daily` | `account_id`, `security_id`, `date`, `qty`, `price`, `value_minor`, `value_currency`, `base_value_minor`, `fx_rate` | daily TWR from holdings with sub-periods at external flows; MWR = XIRR |
| `external_flows` | `account_id`, `date`, `amount_minor`, `currency`, `kind` (`contribution\|withdrawal\|employer\|tax_relief`), `tax_year` (defaults to `util.tax_year` of `date`; movable to the previous year only inside the country's attribution window, ADR 0012 D8) | never market gain; attribution contributions / market / dividends / FX |

### Trips (B28, D33)

| Entity | Key fields | Rules |
|---|---|---|
| `trips` | `space_id`, `name`, `start`, `end`, `countries[]`, `total_base_minor`, `fx_fees_minor` (nullable → "not available"), `status` (`auto\|confirmed`), `home_country` | ≤3-day gap sessionisation; home recurring debits ignored; pre-booked travel attached |
| `trip_transactions` | `trip_id`, `transaction_id`, `day` | country precedence: provider location → Merchant directory → `original_currency ≠ account currency` → MCC (D33) |
| `remembered_places` | `space_id`, `merchant_id` \| `name_key`, `lat`, `lon`, `captured_at` | opt-in and off by default; captured only on an explicit "Nearby" tap on the manual or cash Transaction form; several per Merchant; Space-scoped and never promoted to the global directory; feeds the Merchant step of the country precedence for manual and cash Transactions, so D33's order is unchanged; a forgotten place no longer counts (B28/S1, S3, S8, [R11](https://github.com/nech-ai/nech/blob/research/community-wishlists/docs/research/community-wishlists.md)) |

### Inbox & Documents (B19, D44)

| Entity | Key fields | Rules |
|---|---|---|
| `inbox_items` | `space_id`, `source` (`email\|upload\|chat\|mcp`), `message_id` unique, `sender`, `subject`, `received_at`, `auth_verdict jsonb` (SPF/DKIM), `file_paths[]`, `extracted jsonb`, `line_items jsonb`, `amount_minor`, `currency`, `date`, `due_date`, `merchant_guess`, `type` (`receipt\|invoice\|statement\|other`), `status` (`processing\|pending\|suggested\|matched\|no_match\|archived`) | `type = invoice` + `due_date` → `bill_occurrences(source = invoice)`; `inbox_create_transaction` for cash / unsynced Accounts |
| `match_suggestions` | `inbox_item_id`, `transaction_id`, `name_score`, `amount_score`, `date_score`, `currency_score`, `confidence`, `match_type`, `status` | auto-match off until ≥20 labelled pairs (fog) |
| `inbox_blocklist` | `space_id`, `sender_pattern`, `reason` | decline memory |

### Insights · Agentic · Notifications & Audit

| Entity | Key fields | Rules |
|---|---|---|
| `rollups_monthly` | `space_id`, `month`, `currency`, `category_id`, `flow_type`, `merchant_id`, `income_minor`, `expense_minor`, `count`, `import_batch_id`, `sync_run_id` | rebuilt idempotently (I15); derive-on-read below the materialisation threshold |
| `insights` | `space_id`, `period`, `kind` (`weekly\|monthly`), `metrics jsonb`, `anomalies jsonb`, `actions jsonb`, `generated_at` | digest content model is fog |
| `private.api_keys` | `space_id`, `user_id`, `name`, `hash`, `prefix` (`nech_pat_`), `hint`, `scopes[]`, `disabled_tools[]`, `last_used_at`, `expires_at`, `revoked_at` | scoped read-only by default; lands B02 (`07_private_credentials.sql`) |
| `private.oauth_clients` / `oauth_codes` / `oauth_tokens` | `registration_kind` (`dcr\|cimd\|static`), redirect allowlist · PKCE S256 code challenge, `resource` · `token_hash` (`nech_at_`), refresh rotation, `resource` audience column from the base schema (B02) | the OAuth token of the glossary; DCR at W0, CIMD + RFC 8707 at W5 (D56, ADR 0011) |
| `webhook_endpoints`, `webhook_deliveries` | `space_id`, `url`, `secret enc`, `events[]` · `endpoint_id`, `event`, `status`, `attempts`, `last_error` | outbound webhooks (B33) |
| `chats`, `messages`, `tool_calls` | `space_id`, `title` · `chat_id`, `role`, `content` · `message_id`, `tool`, `input`, `output`, `door` | assistant persistence (B24); every tool call goes through the same doors |
| `activities` | `space_id`, `type`, `band` (`notify\|audit`), `priority`, `actor_kind` (`user\|agent\|platform\|system`), `door`, `payload jsonb`, `undo jsonb`, `status`, `group_id`, `dedup_key` | audit band = history + undo (I13); notify band = user-facing |
| `notification_settings` | `space_id`, `type`, `channels[]`, `enabled` | no row = enabled (matrix in G4) |

## 3. Invariants as named tests

Each invariant is one test name a brief's Gate line cites; pgTAP tests live in `packages/supabase/supabase/tests/invariants/<Id>.sql`, pure tests beside their package, service tests under `apps/api/src/services/<ctx>/__tests__`.

| Id | Invariant | Test | Where · lands |
|---|---|---|---|
| I1 | Σ `transaction_splits.amount_minor` = parent; a Split never carries its own Transfer; when a pending row's amount changes on posting, `splits_stale = true` and the row enters the review queue instead of auto-merging. | `I1_splits_sum_to_parent` | pgTAP constraint trigger + `packages/ledger` · B07, B21 |
| I2 | Transfer legs: different Accounts, same Space, opposite signs. Same currency → exact, or the delta is fully explained by linked real fee rows (`fee_txn_ids`) or within the per-currency absolute floor. Cross-currency → both legs converted at the **outflow** effective-date mid rate, `\|in_base / out_base − 1\| ≤ 3%` (or floor). `fx_spread_minor = out_base − in_base − Σ linked real fees` is a derived column on `transfers`, never a Transaction; reported as "implied FX cost (est.)" under fees & interest and excluded from balances, budgets and cash-flow totals. | `I2_transfer_legs_and_derived_spread` | `packages/ledger` goldens (P8) · B14 |
| I3 | `kind ∈ {transfer, cc_payment, cash_advance, balance_transfer, loan_payment, cash_withdrawal}` and `status ∈ {excluded, needs_review}` never count in spend, income or budgets. Sankey is an allocation view on the accrual (effective-date) basis with a cash-basis toggle (D28, D42). | `I3_hidden_kinds_never_spend` | report queries · B15 |
| I3b | For every rendered period Σ sources = Σ sinks: net allocation per destination Account class (savings, investment, debt principal) = in − out; a negative net renders as the source "From savings/credit"; residual surplus renders as the sink "Kept in accounts"; negative Category nets after refunds fold into an income-side "Refunds" node; same-class moves and `cc_payment` never appear (D50). | `I3b_sankey_balances` | P10 fixture · B15 |
| I4 | `(account_id, provider_txn_id)` unique; pending rows superseded via `superseded_by_id`, never deleted; Salt Edge pending ids are never stable keys (pending set replaced each fetch); Plaid `removed[]` tombstones; `modified[]` / `removed[]` addressed to a merged row apply to its canonical. | `I4_provider_identity` | pgTAP + sync service test · B13, B17 |
| I4b | Relink never produces a user-visible duplicate: a new Connection with `supersedes_connection_id` re-binds existing Accounts by identity tiers, then runs the deterministic batch merge over the overlap window (same Account, exact amount, \|Δdate\| ≤ 1, normalised descriptor ≥ 0.8, one-to-one) carrying links, locked fields, rejected pairs and dismissed candidates; only leftovers reach the queue. | `I4b_relink_no_duplicates` | fixtures: Plaid remove + relink, Salt Edge new connection id (P9) · B17 |
| I5 | `locked_fields` are never overwritten by sync, enrichment or Rules; pending → posted carries category, notes, Tags, links and the Transfer link via `pending_provider_id` or fingerprint and re-snapshots FX at the new effective date unless `base_amount_minor` is locked; `rejected_transfers` and dismissed `duplicate_candidates` follow the row across supersession and merge. | `I5_locked_fields_survive` | service tests · B14, B17, B21 |
| I6 | Flow type precedence (§4.2) and the MVP refund rule: a positive amount on a liability Account that is not a `cc_payment` leg, or a positive amount at a Merchant with prior outflows in the Space within 180 days, → `kind = refund`; a refund matched to a purchase (same Merchant, amount ≤ purchase, ≤ 90 days later) takes the purchase's Category and FX rate, the rate difference reported as FX gain/loss; an unmatched refund nets against its Category or the `refund` bucket; a refund is never income (ADR 0013 D5). | `I6_flow_type_precedence` | `packages/ledger` · B10, B14 |
| I7 | Liability balances stored positive = owed; `flows_factor = (classification = liability ? −1 : +1)`; `balance_t = balance_{t−1} + flows_factor × Σ flows_t`; reverse derivation `balance(d) = balance(today) − flows_factor × Σ flows(d, today]` down to `history_complete_from`, else `not_available` (never 0); `net_worth(d) = Σ sign × balance(d) × rate(ccy → base, d)`; Δ decomposed as flows + market + fx + adjustments; a discrepancy vs the provider balance (compared under the provider's own pending semantics) becomes an `adjustment` row only after N = 3 consecutive syncs; synthetic rows never enter provider reconciliation. | `I7_balance_roll_forward` | `packages/ledger` + snapshot job test · B08, B23 |
| I8 | A Recurring series reaches `mature` only with ≥3 occurrences (2 for annual) within membership tolerance; an amount move ≤25% emits `amount_changed` and keeps the series; a paying-Account change emits `account_changed` and keeps the series; `tombstoned` when missed by >1.5× period; only a calendar series (`user_confirmed`, or `mature` when the Space's `recurring.detection = auto`) reaches the calendar and fires reminders, so a suggestion never does; a dismissed suggestion (`recurring_rejections`) is never re-proposed; detection uses `effective_date`. | `I8_series_lifecycle` | `packages/recurring` goldens · B20 |
| I9 | Only a `private.platform_admin` row, through `superAdminProcedure('governance')`, sets `merchants.status = approved`; Spaces write only submissions and overrides; no employee id on any user-visible row. | `I9_merchant_approval_is_platform_only` | pgTAP persona matrix · B18 |
| I10 | A missing FX rate blocks `base_amount_minor` (the job retries), never defaults 1:1; weekends and holidays carry forward the last ECB rate. | `I10_missing_rate_blocks` | `packages/ledger` + `fx.daily` test · B12 |
| I11 | Card state machine: a card is `transactor` after statement n is paid in full by its due date and `revolving` otherwise; purchases in cycle n+1 are interest-free iff the card was `transactor` entering n+1; a revolving → transactor transition incurs one trailing-interest cycle; cash advances and balance transfers accrue from day 1 at their bucket rate; payments are allocated across buckets by `allocation_rule`. | `I11_card_state_machine` | `packages/finance-math` (R10 fixtures, P11) · B22b, B26 |
| I12 | One `accounts` row per stable identity; `currency` immutable once the Account has rows; `amount_minor` is in the Account currency; `original_*` carries the provider's foreign amount; rows that cannot be reconciled are `needs_review`, never silently converted. | `I12_account_identity_and_currency` | pgTAP + adapter snapshot tests · B08, B13, B16 |
| I13 | Every door mutation emits ≥1 audit-band Activity after commit; destructive doors require a confirm token; the Activity records `actor_kind` and `door`. | `I13_doors_emit_audit` | `tooling/parity/doors.ts` leg · B05 |
| I14 | `merged_into_id` rows are hidden, never deleted; a resync of a merged provider id updates the canonical and never resurrects the loser. | `I14_no_resurrection` | sync + merge service test · B21 |
| I15 | Rollups are rebuilt idempotently per `import_batch_id` / sync cursor; Sankey, calendar and map derive on read until the materialisation threshold (fog: >50k rows per Space). | `I15_rollups_idempotent` | `analytics.rollup` test · B15 |
| I16 | Envelope activity consumes `kind ∈ {standard, refund}` rows — a refund nets against its matched purchase's Envelope (I6), an unmatched one against its Category's Envelope — at the effective-date rate in the Envelope's currency; `status = posted` always counts; `status = pending` counts when `spaces.settings.budget_pending_counts` is true (default) and is shown with a badge; `excluded` / `needs_review` never count. **D60 (with D46) supersedes the final revision's I16 wording "pending shown with a badge but excluded from budgets".** | `I16_envelope_activity_scope` | `packages/ledger` + service test · B22 |
| I17 | A payment into a loan Account is a `loan_payment` Transfer pair (both legs excluded from spend). Interest is recognised exactly once: the lender's posted interest row on the loan Account (`flow_type = fees_interest`) when `interest_posting = lender`; otherwise a `synthetic = true` `loan_interest` accrual row on the loan Account from the schedule. No split on the checking side. | `I17_loan_interest_once` | `packages/finance-math` + service test · B14 (`loan_payment` pairs), B22b/S3 (synthetic accrual for manual loans), B26/S3 (lender-posted interest) |
| I18 | A provider row whose fingerprint matches an import-batch row within ±3 days on the same Account is linked to it (CSV row = loser, provider row = canonical), never inserted twice; the per-Account `sync_from_date` cutover makes this the exception path, not the rule. | `I18_csv_overlap_links` | fixture (P9) · B17 |
| I19 | Undo of an Import batch soft-deletes only rows with no user edits, links or merges; the rest are listed for manual review. | `I19_import_undo_scope` | service test · B11 |
| I20 | Precedence on merge: user-edited beats provider; survivor beats loser; loser values are shown in the preview and kept in `evidence`. | `I20_merge_precedence` | `packages/matching` + sheet e2e · B21 |

## 4. Sankey taxonomy (D27, D42, D46, D50; ADR 0013)

### 4.1 Columns and nodes

| Column | Nodes | Rule |
|---|---|---|
| 1 · Income sources | salary, pension, benefits, dividends withdrawn to cash, other income; **Refunds** (negative Category nets after netting); **From savings/credit** (when net allocation to an Account class is negative) | inflows are `income` unless `kind` says otherwise (I6) |
| 2 · Flow bands | **Essential regular** (`essential_regular`) · **Discretionary irregular** (`discretionary_irregular`, incl. "Cash (unallocated)") · **Fees & interest** (`fees_interest`, incl. "implied FX cost (est.)" from `transfers.fx_spread_minor`) · **Savings & investing** (`savings_investment`, net allocation) · **Debt principal** (`loan_principal`, net allocation) · **Kept in accounts** (residual sink) | Σ sources = Σ sinks per period (I3b) |
| 3 · Categories | the user's tree under each band | drill re-lays out the filtered graph |
| 4 · Top merchants | top N per Category, tail folded into "Other" | — |

Never drawn: same-class Account moves (`kind = transfer` current ↔ current, savings ↔ savings) and `cc_payment` (D28, D42). Basis = effective date (accrual) with a cash toggle (`spaces.settings.sankey_basis`); the cash view shows outflows from current Accounts, so card purchases shift to the payment month.

### 4.2 Flow type precedence (I6; D46, ADR 0013 D4)

Evaluated top-down, first match wins; the result is stored as `transactions.flow_type` and recomputed by `ledger.enrich` when an input changes, unless `flow_type` is in `locked_fields`.

| # | Signal | Result |
|---|---|---|
| 1 | `flow_type_override` set by the user | that value (terminal) |
| 2 | `kind ∈ {transfer, cc_payment, cash_advance, balance_transfer, loan_payment, cash_withdrawal}` | `transfer` — hidden; the Savings & investing and Debt principal bands come from the pair's net allocation per destination class (I3b), never from a row |
| 3 | `kind = loan_interest`, or a provider institution-fee signal: Plaid PFC `BANK_FEES_*`, Salt Edge `mode = fee` or `fees_and_charges.{provider_fee, service_fee, loans}` — **never `taxes`** | `fees_interest` |
| 4 | `kind = refund` (MVP refund rule, I6) | `refund` — nets against the matched purchase's Category, never income |
| 5 | `recurring_series.importance` when `user_confirmed` | `essential` → `essential_regular` · `subscription` → `essential_regular` (D27 lists confirmed subscriptions as fixed commitments) · `income` → `income` · `transfer` → hidden from committed spend |
| 6 | outflow with `categories.flow_type_default` | that default (outflows only, R4) |
| 7 | inflow | `income` |
| 8 | otherwise | `uncategorised` |

`loan_principal` appears on a row only through a Category default or a user override when the loan Account is not tracked (no pair exists); with a tracked loan Account the Debt principal band is the `loan_payment` pair's net allocation less the interest row (I17, ADR 0016 D6).

Default bands come from the country-tagged Category seeds (D27, ADR 0013 D3): fixed commitments (rent/mortgage, council/property tax, utilities, telecom, insurance, childcare and school fees, confirmed subscriptions) → `essential_regular`; groceries, transport, dining, shopping → `discretionary_irregular`; bank, card, FX and ATM fees and interest paid → `fees_interest`; each overridable per Category and per Recurring series.

## 5. Transfer rules (D28, D46; ADR 0015)

| Rule | Detail |
|---|---|
| Candidates | different Accounts, same Space, opposite signs; window by type: same Institution ≤1d, domestic ≤3d, cross-currency / international ≤7d |
| Amount | same currency: exact, or delta explained by linked real fee rows, or within the per-currency absolute floor (seed GBP/EUR/USD 1.00, JPY 100; pinned by P8 goldens); cross-currency: FX ratio within max(3%, floor) at the outflow effective-date mid rate |
| Hints (score bonus) | Salt Edge `mode = transfer`, `extra.transfer_account_name`; Plaid `TRANSFER_IN/OUT_*`, `transaction_code = transfer`; own IBAN / sort-code / last-4 in the descriptor |
| Auto-link | only when unique on both sides and score ≥ 0.9 → `transfers.status = auto`; otherwise a `transfer_suggestions` row (`status = open`) awaits confirm or reject in the review queue |
| Kind by class | asset → liability card = `cc_payment` · liability card → asset = `cash_advance` · liability → liability = `balance_transfer` · → loan / mortgage Account = `loan_payment` · ATM / `method = card_atm` / `transaction_code = atm` with a `kind = cash` Account = `cash_withdrawal` (one-sided synthetic mirror allowed) · otherwise `transfer` |
| No cash Account | ATM row stays `kind = standard`, Category "Cash", `flow_type = discretionary_irregular`, Sankey node "Cash (unallocated)" |
| Memory | rejected pairs never re-suggested; `rejected_transfers` follow supersession and merge (I5) |
| Unsynced destination | one-sided Transfer allowed with a `synthetic = true` mirror on the manual Account |
| Spread | `fx_spread_minor` derived at the outflow effective date only (I2), recomputed when a rate or fee link changes, `NULL` ("not available") when a leg lacks a rate or `original_*`; `fee_txn_ids[]` reference real provider fee rows only (Salt Edge `mode = fee`, Wise fee line), and a linked fee row is `flow_type = fees_interest` |
| Loans | the full payment is the pair; interest recognised once (I17); principal = the loan-side leg feeds the Debt principal band |

## 6. Recurring rules (I8; D27, ADR 0012 D3)

| Rule | Detail |
|---|---|
| Grouping | by (Space, `merchant_id` \| normalised `name_key`, direction); 1-D amount clustering inside the group before cadence inference, so Apple / Google / PayPal / Amazon bundles become several series; Account is a series attribute, never a key |
| Cadence | gap histogram on `effective_date` vs weekly ±2d, biweekly ±3d, semi-monthly, monthly ±4d, quarterly ±7d, annual ±14d; a Category's `cadence_hint` (Council tax: 10 monthly from April) bounds the expected months, so a 10-instalment series is not `missed` in February and March (ADR 0012 D1, [R13](https://github.com/nech-ai/nech/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)) |
| Tolerances | membership 25% (a move inside it emits `amount_changed`, outside it starts a new series); expected-amount tolerance learned per series from CV (seed 2% fixed / 40% variable); `amount_agnostic` from the Category (`categories.amount_agnostic`: utility and telecom) |
| States | `early_detection` (2 occurrences) → `mature` (≥3; 2 for annual) → `tombstoned` (missed by >1.5× period); `muted` by the user; a resumed series emits `resumed` |
| Detection | per Space, `recurring.detection`: `suggest` (default) keeps a detected series a suggestion until the User confirms it; `auto` admits mature series; `off` stops detection. Suggestions raise no notification and never reach the calendar; Dismiss writes `recurring_rejections` (B20/S4, S8, [R11](https://github.com/nech-ai/nech/blob/research/community-wishlists/docs/research/community-wishlists.md)) |
| Events | `amount_changed`, `account_changed`, `missed`, `resumed`, `matured`, `tombstoned` → `recurring_events`; price rises and card switches are never "cancelled" |
| Importance | `essential` · `subscription` · `income` (own tolerance for safe-to-spend) · `transfer` (standing orders: on the calendar, muted, excluded from committed spend) · `other` |
| Hints | Nech's own detector is the only V1 source in UK production. Plaid streams arrive through the optional `getRecurringStreams?()` (sandbox from B13; production only if the D47 contract names the Recurring add-on) as hints that corroborate, never as the sole source; `source` and `provider_stream_id` record them. Salt Edge has no hint adapter in V1: Financial Insights `streams.regular` is a sales-quoted lender report with no stream id, next date or status; its `salary` category seeds income series instead ([R12](https://github.com/nech-ai/nech/blob/research/recurring-provider-apis/docs/research/recurring-provider-apis.md)) |
| Calendar | union of calendar series' next N occurrences (suggestions never) + invoice due dates (`bill_occurrences.source = invoice`) + card due dates + loan payment days + manual bills |
| Reminders | `recurring.remind` 3 days before, only for calendar series (`user_confirmed`, or `mature` under `recurring.detection = auto`); notify band `bill_due` / `invoice_due` |
| Thresholds | starting points; pinned by goldens from the owner's history (fog) |

## 7. Dedup rules (I4, I4b, I14, I18, I20; ADR 0014)

| Tier | Key | Scope |
|---|---|---|
| 1 | `(account_id, provider_txn_id)` | provider rows |
| 1.5 | Salt Edge `extra.id` (bank reference) → `provider_bank_ref`, only when the Institution declares `id` in `supported_transaction_extra_fields` and the value is non-null | Salt Edge |
| 2 | Plaid `pending_transaction_id` → `pending_provider_id` | pending → posted |
| 2b | pending-link rule when no pending id exists (Salt Edge, which replaces its pending set every fetch): same Account, same sign, \|Δ `effective_date`\| ≤ 3, `amount_minor` equal or — card-present — larger by ≤ 25 % (tips), normalised descriptor ≥ 0.6 after stripping `PENDING` and processor prefixes, one-to-one, best score first; never the tier-4 fingerprint, which a tip or a prefix changes (ADR 0014 D4) | pending → posted |
| 3 | Salt Edge `duplicated` / `extra.possible_duplicate` | provider flag |
| 4 | `fingerprint = hash(account_id, amount_minor, currency, normalised_description)` with index `(account_id, fingerprint, booked_date)` and a ±3d join | CSV ↔ bank, relink |
| 5 | fuzzy: same Account, exact amount, \|Δdate\| ≤ 3, trigram ≥ 0.6 | suggestion only |

Pending → posted merges automatically unless the amount changed (then `splits_stale` + review, I1). A pending row missing from a newer pending set is held while its link window is open (`effective_date` + 7 days) and then superseded with no successor (`superseded_by_id` null, `status = excluded`), never dropped; if it carried user edits it enters the review queue. Relink and CSV overlap run the deterministic batch merge (I4b, I18) and surface only leftovers; everything else is proposed with plain-word evidence ("same amount, 1 day apart, merchant 0.92 similar"). A merge keeps the canonical row, moves links and Attachments, takes the bank's posted date and descriptor, keeps the user's Category, notes and Tags (I20), sets `merged_into_id`, and emits an audit Activity with `undo`; user merges are pushed to Salt Edge `PUT /transactions duplicate: true`. Synthetic rows never enter tiers 1–4 (R3).

## 8. FX rules (D3, D19, D35, D59; ADR 0012)

| Rule | Detail |
|---|---|
| Source | `fx.daily` loads Frankfurter v2 (ECB) into `fx_rates` after 17:00 CET; backfill from ECB `eurofxref-hist`; weekends and holidays carry forward (I10); a missing rate blocks, never 1:1 |
| Spend | converts at the effective-date rate, snapshotted on the row; re-snapshotted on posting unless `base_amount_minor` is locked (I5) |
| Balances | net worth and holdings at the report-date rate; `account_balances_daily` stays in Account currency |
| Refunds | matched refunds reuse the purchase's rate; the difference is fx gain/loss, not spend (I6) |
| Transfers | `fx_spread_minor` at the outflow effective date only (I2) |
| Card FX | `original_*` kept to compute the implied fee vs the mid rate; absent `original_*` (Plaid cards) renders "not available", never 0 |
| Rounding | `round_half_even` across exponents (JPY 0 → GBP 2 fixtures, P7); `allocate()` for Splits sums exactly |
| Base currency switch | `spaces.base_currency` changes only through `ledger.recompute_base`, which re-snapshots every row at its own effective date and rebuilds rollups (D35) |
| Constant-rate view | report toggle (W4); never stored |

### 8.1 Envelope FX (D54, D59, D60)

One "To be budgeted" pool per currency per period (`tbb_pools`); an Envelope's currency is fixed at creation; a cross-currency assignment snapshots `fx_rate` / `fx_rate_date` at assignment time and renders as "converted"; foreign-currency spend hits an Envelope at the effective-date rate; totals and safe-to-spend render in base at the report-date rate; pending counts by default (I16).

## 9. midday → Nech mapping (fork checklist; fork pinned `e5f45ed0d`, ADR 0002)

| Nech | midday source | Verdict |
|---|---|---|
| `spaces` / `users` | `teams`, `users`, `users_on_team`, `user_invites` | rename `teams → spaces`, `team_id → space_id` mechanically at B01 (D23); drop membership, invites, roles, Polar columns |
| `connections` / `accounts` / `wallets` | `bank_connections`, `bank_accounts` | adapt; drop `unique(institution_id, team_id)`; add kind / classification / consent / identity / history fields; `wallets` new |
| `transactions` | `transactions` | adapt columns; replace money type (R1); `internal_id → (account_id, provider_txn_id)`; keep fts + trgm indexes |
| `transfers`, `transfer_suggestions`, `rejected_transfers` | `internal` boolean + excluded categories | new (the boolean is forbidden vocabulary) |
| `merchants*` | `transaction_enrichments` (dead) + `packages/banking/src/sync-logos.ts` | replace; reuse the logo mirror for own uploads only |
| `categories` | `transaction_categories` (slug generated in the hosted DB) | replace taxonomy with per-market seeds; author `slugify` in the base SQL; keep parent/child seeding and `color-system.ts` |
| `recurring_series` | `transactions.recurring` / `frequency`, `reports.getRecurringExpenses` | new detector; keep columns as hints |
| `fx_rates` | `exchange_rates` (`numeric(10,2)`, latest only) | replace with dated history |
| `inbox_items` / `match_suggestions` | `inbox`, `transaction_match_suggestions`, `queries/transaction-matching.ts` (1154 lines, float amounts, `team_id`) | port to minor units / `space_id` (budgeted rewrite); Postmark → Resend; author `generate_inbox_fts` / `generate_inbox()` in the base SQL |
| inbox / document processors | `apps/worker/src/processors/{inbox,documents,transactions}` (maintained) | port to Trigger `schemaTask`; delete the stale `packages/jobs/src/tasks/{inbox,document}` copies at B01 |
| sync upsert | `packages/jobs/src/tasks/bank/transactions/upsert.ts` (`ignoreDuplicates: true`, full-row payloads) | replace: in-run upsert via `packages/db`, IDs-only payloads, `modified` / `removed`, pending carry-over |
| `activities` | `activities` (notification centre) | adapt: single recipient, `band`, `undo`, `actor_kind`, finance types |
| `private.api_keys`, `oauth_*` | `api_keys`, `oauth_*` | adapt into `private`; add `resource`, `disabled_tools`, `nech_pat_` prefix |
| `private.platform_admin`, `platform_audit` | none (the fork has no staff plane) | new, cadae shape (ADR 0009 D6) |
| cards, loans, investments, trips, envelopes, rules, rollups, webhooks, `provider_webhooks`, `user_kyc`, `country_profiles`, `account_kind_labels`, `account_wrappers`, `tax_rules`, `credit_market_rules`, `student_loan_plans`, `recurring_rejections`, `remembered_places`, `import_presets`, `currencies` | none | new |
| `invoices*`, `customers*`, `tracker*`, `accounting`, `platform_*`, `short_links`, `apps` | — | drop (B2B scope, out of scope) |

No "midday" in UI copy; every derived file carries the ADR 0001 D2 provenance header — fatal in `docs:check` while `NOTICE.md` Status reads `verbal`, a warning once it reads `written` (D9).
