# Glossary — the ubiquitous language of Sumdoor

**What:** one term, one meaning, one identifier — the words every doc, enum, i18n key, MCP tool description and ADR must use, grouped by bounded context, plus the forbidden list that `docs:check` greps. **Why:** the programme is delivered by many short agent sessions on three lanes; a shared vocabulary is what stops each session inventing its own, and a mechanised grep is what catches drift before a reviewer does. **How:** UI copy uses the bold term; schema, doors and code keep the identifier in the second column; the fourth column names the aliases a reader will meet in other finance apps, in provider APIs or in the research and must not write. Decisions are cited as `D12` (`decision-log.md` §1); invariants as `I4b` (`domain/model.md`); ADRs as `ADR 0010`.

## Access and tenancy

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Space** | `spaces` / `space_id` | The owner's tenant: one row per User in V1 and the RLS boundary on every non-global table; carries `base_currency`, `home_country`, `inbox_slug`, `plan`, settings (D4, D35, DZ-77). | "team", "organisation", "workspace", "household", "family" |
| **User** | `users` + `auth.users` | Sign-in identity; owns exactly one Space; carries locale, timezone and date format (D16); the home country lives on the Space (DZ-77). | "member", "account" (reserved for money) |
| **Platform Admin** | `private.platform_admin` (`governance \| support`) | Sumdoor staff (the owner only, D18); writes global data only through the audited superadmin door; AAL2; no act-as (D34). | "superuser", "superadmin flag on users", "is_admin" |
| **Salt Edge customer** | `private.saltedge_customers(space_id, customer_id, eula_accepted_at, created_at …)` | The Space's customer at Salt Edge: the Salt Edge `customer_id` and the time the User accepted Salt Edge's EULA on the first Salt Edge connect. Salt Edge receives only the User's verified email; Sumdoor sends and stores nothing else for it — no name, date of birth, citizenship or account type; no `authenticated` grant; the GDPR delete cascade removes the row and calls Salt Edge's `DELETE /customers` (D68). | "identity record", "identity check", "profile" |
| **Data minimisation** | standing rule (D68; `AGENTS.md` §6) | Every stored field has a documented purpose; a field without one is not collected. A field a Provider or a regulator later requires returns only through a new decision and an ADR naming its purpose; DZ-81 adds a Retention clause beside every table's purposes. | "collect everything", "just in case" |
| **Retention clause** | `retention: {…}` at the end of every `public` and `private` table comment; `retention.test.sql` (B02/S3) | How long a table's rows are kept and what then happens to them: `keep` (`space_life` \| `global` \| `P<n>D\|M\|Y`), `from`, `where`, `action` (`delete` \| `{"null": [cols]}`), `objects`, `keep_latest_per`, `export` and an optional `export_omit`; applied only by the daily `access.privacy_sweep` → `access.retention_apply {table}`, never by a feature's own purge (DZ-81). | "TTL", "cleanup policy" |
| **Erasure** | `space.erasure_started` → `space.erased`; task `access.erase_space`; `private.deleted_spaces` | Deleting a Space and everything Sumdoor holds about its User, requested through `profile_delete` (scope `profile.delete`): it starts when the Deletion grace ends and completes ≤ 30 days after the request; tombstone ids stay 90 days in `private.deleted_spaces` and are replayed after any restore; 24 months' inactivity takes the same path after T−30 and T−7 emails, except while a paid Plan is active (DZ-81). | "purge", "wipe" |
| **Deletion grace** | `erasure_due_at` = request + 7 d | The 7 days between an erasure request and its start: API keys, OAuth tokens, syncs and the Inbox address are suspended, the Plan is set to cancel at period end, and Doors answer `SPACE_DELETION_PENDING` except profile get, `profile_delete_cancel` and export; cancelling lifts the suspension and restores the Plan's renewal (DZ-81, DZ-79). | "cooling-off period" (a billing term), "soft delete" |
| **Analytics consent** | `users.analytics_consent` | The User's answer about browser analytics in the dashboard: capture starts only after `granted`; server events are uuid-only and stop on `denied`; sumdoor.com itself is cookieless with an opt-out (PECR Sch A1 ¶5; DZ-81). It is not a Connection's Consent. | "Consent" alone (a Connection's), "analytics" for a Report |
| **Zero data retention** | `zeroDataRetention: true` on every AI Gateway call, plus ZDR enforced across the whole Gateway account | The model provider keeps no prompt or output; with it Sumdoor uses no Files API, Batches, code execution or Covered Models (DZ-81, D36). | "private mode", "no-log mode" |
| **Personal-data breach** | GitHub label `personal-data-breach`; `RUNBOOK.md` §breach | A security incident that destroys, loses, alters, discloses or gives access to personal data without authority (UK GDPR Art 4(12)); opened as an issue with the label and handled by the RUNBOOK's breach procedure (DZ-81). | "incident" alone, "leak" |
| **Base currency** | `spaces.base_currency` | Reporting currency chosen at onboarding, switchable by a background recompute; spend converts at effective-date rate, balances at report-date rate (D3, D35). | "default currency", "home currency" |
| **Home country** | `spaces.home_country` → `countries` | The country whose tax year, local Categories and connect default the Space uses; set at onboarding and stored only on the Space (DZ-77). | "region", "market" in this sense |
| **Tax year** | `country_profiles.tax_year_start`, `util.tax_year(country, date)` | The year a country's allowances, contribution windows and tax-year report read: 6 April – 5 April in the UK, the calendar year in every other seeded country; allowances and attribution windows are effective-dated `tax_rules` rows (D35, ADR 0012 D8, [R13](https://github.com/comonadhq/sumdoor/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)). | "fiscal year", "financial year" |
| **Onboarding** | `(app)/onboarding` (`users.onboarded_at`) | Required home country → Base currency; then optional first data → AI client → Inbox address, resumable from the Get started checklist; from B25/S10 a required Terms step comes first. The first Salt Edge connect adds one terms screen inside the connect flow, never an identity form (DZ-77, D68). | "setup wizard" |
| **Get started checklist** | Widget `get_started`; `users.checklist_dismissed_at` | The optional onboarding steps not yet done, listed on Home until each is done or the list is dismissed; progress is derived from data (DZ-77). | "setup wizard", "to-do list" |
| **Empty state** | `EmptyState` (`no_data` \| `none_yet` \| `no_match`, B06/S1b), chosen per surface by `EmptyView` (B09/S8) | What a view renders when its Door answers `empty`: `no_data` when the Space has no Account, `none_yet` with the surface's sentence and action from `design-system.md` §4.1, `no_match` under active filters; never a 0 and never a blank card; sample data appears only in Home's Sample preview (DZ-77, DZ-74). | "zero state", "blank state" |
| **Plan** | `spaces.plan` | The Space's entitlement set: `beta` (private beta) · `trial` (30 days, no card) · `core` (every feature but bank Connections) · `connected` (adds up to 20 bank Connections) · `comp` (set by a Platform Admin) · `lapsed` (read, export, disconnect, delete). Read through `requirePlan`, written only by the billing service and the superadmin door (DZ-79). | "tier", "subscription", "membership", "package", "premium" |
| **Price lock** | `space_billing.price_minor` | An active paid Plan's price never rises; a list-price change is a new Price version used only by new Plans (DZ-79). | "grandfathering", "legacy pricing" |
| **Cooling-off period** | `space_billing.cooling_off_until` | The 14 days after a first payment, an annual renewal or a switch into annual, in which cancelling refunds that payment: in full once per Space per 12 months, proportionately after (DZ-79). | "grace period", "money-back" |
| **Founding offer** | `space_billing.founding_until`, coupon `founding_30` | 30% off for as long as the Plan stays active, for beta Spaces that start a paid Plan before their launch trial ends (DZ-79). | "founding member", "lifetime deal" |
| **Assistant allowance** | `PLAN_CATALOGUE[plan].assistantAllowanceMicroUsd` | Fair-use ceiling on in-app Assistant model cost per Space per calendar month (US$2 of Gateway cost), checked by `POST /chat` after the deletion-grace and onboarding gates; MCP, REST and CLI are never metered (DZ-79, DZ-74). | "credits", "quota" |

## Connections

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Provider** | `connections.provider` `saltedge \| plaid \| manual \| csv` | Where Account data comes from; adapters live in `packages/banking/src/providers/*`; which Provider serves a Market is a Provider route (D2, D26, D69). GoCardless is not a Provider: it is closed to new sign-ups, so no adapter is built (ADR 0008 D6, never-build list ADR 0002, [R1](https://github.com/comonadhq/sumdoor/blob/research/gocardless-availability/docs/research/gocardless-availability.md)). | "aggregator", "engine", "bank API" |
| **Institution** | `institutions` | Bank or EMI catalogued by a Provider (name, logo, country codes, consent max days, fetch-history cap `max_fetch_interval_days`, [R2](https://github.com/comonadhq/sumdoor/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)); global. | "bank" in code |
| **Provider route** | `provider_routes(country char(2), provider, enabled boolean, consent_kind uk90 \| eu180 \| plaid, legal_review_ref text, …)` | Which Provider serves bank connections for one Market, the Consent kind it grants and whether it is enabled; connect flows route by the Institution's country (`institutions.country_codes`, narrowed to the country the User picked), never by code; at most one route per country is enabled (`provider_routes_one_enabled_per_country`), and only with its Market review on record (`legal_review_ref` = `comonadhq/sumdoor#<n>`), written through `provider_routes_set` (DZ-78); launch = `GB → saltedge`, `enabled = false` until B32/S1 (Live granted, SPA signed, T11 (#174) done); before the Live cut-over a route that is not enabled serves only the Test-access Space (DZ-84); adding a Market is a seed + config change, proven by `second-market.test.ts` (B13, D69). | "provider config", "country switch" |
| **Market** | `provider_routes.country` (ISO 3166-1 alpha-2) | A country whose bank connections are routed and enabled; launch has one, the UK (D69). Accounts from any other country still work through CSV and manual import, and per-country seeds (taxonomy, tax year, locale) are separate data (D35). Markets open in DZ-78's order (`module-map.md` §4); at most one enabled Provider route per Market. | "region" (a hosting term), "locale" |
| **Market review** | `provider_routes.legal_review_ref` (`comonadhq/sumdoor#<n>`, GitHub label `market-review`) | The issue that records gates a–h for one `(country, provider)` row; its closing comment points to the signed opinion held privately; availability (inviting residents) needs gates d–f only (D69, DZ-78). | "compliance sign-off", "legal check" |
| **Connection** | `connections` | Consented link to one Institution through one Provider; owns cursor, `status` active \| syncing \| needs_reauth \| expired \| disconnected, its Consent, and `supersedes_connection_id` after a Relink. | "item", "requisition", "bank link" |
| **Consent** | `consents` | Time-boxed permission behind a Connection: scopes, period (`uk90 \| eu180 \| plaid`), `expires_at`, revoke reason. | "agreement", "authorisation" |
| **Sync run** | `sync_runs` | One execution of a Connection sync: cursor before/after, stats, status; the single status surface for UI, MCP and CLI via Realtime (D65). | "job", "task run" in UI copy |
| **Provider webhook** | `provider_webhooks` | Raw log of every inbound Provider callback, written before processing, unique on idempotency key (D65). | "event log" |
| **Sync-from date** | `accounts.sync_from_date` | Per-Account cutover (default = last CSV booked date + 1 day) so the first real sync never doubles imported history (I18). | "start date" |
| **History complete from** | `accounts.history_complete_from` | Earliest date for which balances and transactions are complete; earlier periods render `partial`, never 0. | "history start", "zero" |
| **Relink** | `connections.supersedes_connection_id` | A new Connection replacing an expired or broken one at the same Institution; Accounts re-bind by identity tiers `persistent_account_id` → IBAN/sort-code+mask → currency+type+name (I4b). | "reconnect" (the user action), "re-auth" |
| **Relink merge** | `bank.relink_merge` | Deterministic batch merge over the overlap window after a Relink or CSV overlap (\|Δdate\| ≤ 1, descriptor ≥ 0.8, one-to-one) carrying links, Locked fields, rejected pairs and dismissed candidates; surfaces a one-line summary, never a queue (I4b). | "dedupe pass", "re-import" |
| **Connection health** | `/settings/connections` | Page showing status, Consent countdown and the Salt Edge Test end and go-live gate (`test_status_expiring`) (D50, DZ-82). | "bank status" |
| **Test access** | `private.platform_settings` key `saltedge.test_access` (`space_id`, `countries`, `confirmation_ref`); `connections.provider_status = test` | The owner-only permission to connect bank accounts in the listed markets (UK) through Salt Edge Test status before the Live cut-over: one Space, only with Salt Edge's written confirmation on file, ≤ 100 Connections, ending at the Test end, when the client status leaves `test`, or at the cut-over. Its connect step names Salt Edge Limited as the provider and makes no agency claim. Without the record, bank data comes by CSV and manual import (DZ-84, ADR 0008 D3). | "beta access", "early access", "sandbox" (fake Institutions) |
| **Test status** | `connections.provider_status = test`; client status from `private.provider_access` | Salt Edge's up-to-90-day, ≤ 100-Connection, non-commercial client status with real Institutions, activated on B17's full merge (DZ-82). | "trial", "sandbox" (that word is Plaid's environment) |
| **Go-live gate** | `test_granted_at + 75 days` | The fixed last day for the Live cut-over (B32/S1), shown on Connection health (D50, DZ-82). | "deadline" |
| **Test end** | `greatest(test_granted_at + 90 days, saltedge.test_extension.until)` | The day Test reverts to Pending unless extended in writing (DZ-82). | "expiry date" alone |
| **Agent (of an AISP)** | listed on the FCA Register among Salt Edge Limited's agents, FRN 822499 (T11) | Comonad Limited's legal role for UK bank connections: Sumdoor provides account information only as the registered agent of Salt Edge Limited, the account information service provider (AISP). Comonad is on the FCA Register before any live UK Connection (T11), the User's agreement for the service is with Salt Edge, and the agency is disclosed on the connect step, in the privacy policy and in the marketing footer; Salt Edge is *registered*, not authorised (D25, D47, ADR 0008, [R9](https://github.com/comonadhq/sumdoor/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)). Before T11 the only real-bank Connections are the owner's, under Test access, and copy makes no agency claim (DZ-84). | "FCA-regulated", "FCA-authorised", "licensed"; "agent" alone where an AI agent could be meant |
| **Joint controller** | privacy policy, "Bank connections" (B25); UK GDPR Art 26 | The role Comonad Limited and Salt Edge Limited share under Salt Edge's Delegated AIS (UK) terms for connection identifiers, the account data Salt Edge passes to Sumdoor and the User's enquiries. Comonad is the contact point for rights requests (Arts 15–22) and breach notices (Art 34) about that processing, and sole controller of the account data once received (D47, [R9](https://github.com/comonadhq/sumdoor/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)). Under Test access the end-user terms are those Salt Edge names (default: its Dashboard terms) and Comonad is an independent controller of the data it receives (R2 finding 11; DZ-84). | "processor", "data partner" |

## Ledger — accounts, transactions, transfers, FX

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Account** | `accounts` | One balance in one currency at one Institution (or manual); `kind` checking \| savings \| credit_card \| loan \| mortgage \| investment \| crypto \| ewallet \| cash \| property \| vehicle \| pension \| other; `classification` asset \| liability; currency immutable once it has rows (I12). | "pocket", "sub-account", "ledger" |
| **Wallet** | `wallets` | User-facing grouping of sibling Accounts (Revolut GBP/EUR/USD); display only (D3, D45). | "multi-currency account", "account group" |
| **Cash account** | `accounts.kind = cash` | Manual Account that receives Cash withdrawals; a Synthetic mirror leg is allowed. | "petty cash", "wallet" (reserved) |
| **Wrapper** | `account_wrappers` / `accounts.wrapper_code` | The tax wrapper an Account sits in (cash ISA, SIPP, 401(k), RRSP …): a nullable reference seeded per country and set only when the User confirms it, never a new `kind`; net worth groups by its `net_worth_group` and splits accessible from locked by `liquidity` (D35, ADR 0012 D7, [R13](https://github.com/comonadhq/sumdoor/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)). | "subtype", "account type" |
| **Daily balance** | `account_balances_daily` | End-of-day balance per Account with `source` provider \| derived \| reverse_derived \| valuation \| adjustment; liabilities stored positive with `flows_factor = −1` (I7). | "history", "snapshot" |
| **Valuation** | `valuations` | Dated manual anchor for an Account's value (`kind` opening_anchor \| current_anchor \| reconciliation). | "estimate", "snapshot" |
| **Minor units** | `amount_minor bigint` + `currency char(3)` + `currencies(code, exponent, is_iso)` | All money is integer minor units with the currency's exponent; Drizzle `minorUnits()` returns a JS number; crypto only as Holdings (D19). | "decimal amount", "float", `numeric(10,2)` |
| **Transaction** | `transactions` | One bank-side money event in one Account's currency; negative = outflow; one row per money event, never a debit and credit pair; `status` `pending \| posted \| excluded \| needs_review`. | "entry", "posting", "payment", "expense" |
| **Effective date** | `transactions.effective_date` = `coalesce(authorized_date, booked_date)` | The one date used for the FX snapshot, Envelopes, recurring detection, Sankey periods and month boundaries (D50). | "transaction date", "value date" |
| **Pending / Posted** | `transactions.status` | Provider lifecycle; pending shown greyed; edits migrate to the posted row via `pending_transaction_id` or Fingerprint with an FX re-snapshot (D29, I5). | "unsettled", "cleared" |
| **`excluded`** | `transactions.status = excluded` | The user hides the row from every report and Envelope; never deleted. | "hidden", "ignored" |
| **Needs review** | `transactions.status = needs_review` | Quarantined Provider row whose currency or amount could not be reconciled to the Account currency; never silently converted (I12). | "error", "unknown" |
| **Held Provider change** | Ledger compatibility state, T40 (#381) | A normalized Provider modification awaiting resolution because applying it would violate a Transaction invariant after User locks apply. The active Transaction stays valid. DZ-91 defines its reads and resolution. | "current bank amount" for the last applied amount |
| **Synthetic** | `transactions.synthetic` | A row Sumdoor created (one-sided Transfer mirror, manual-loan interest accrual); counts in reports, never in Provider reconciliation or dedup tiers 1–4. | "virtual", "fake", "placeholder" |
| **Kind** | `transactions.kind` | Structural nature: standard \| transfer \| cc_payment \| cash_advance \| balance_transfer \| loan_payment \| loan_interest \| refund \| adjustment \| cash_withdrawal (D28, D46). | "type", "class" |
| **Original currency** | `original_amount_minor`, `original_currency` | The card-side foreign amount a Provider reports; `amount_minor` stays in the Account currency (I12). | "foreign amount" |
| **FX snapshot** | `base_amount_minor`, `base_currency`, `fx_rate`, `fx_rate_date` | Rate and date frozen on every monetary row at its Effective date; re-snapshotted when the row posts unless locked (D19). | "conversion", "live rate" |
| **FX rate** | `fx_rates` (`date`, `base`, `quote`, `rate numeric(20,10)`, `provider`) | Daily ECB mid-market rate via Frankfurter, carried forward on non-trading days; a missing rate blocks, never defaults 1:1 (I10). | "conversion rate", "exchange rate table" |
| **Locked fields** | `transactions.locked_fields[]` | Columns the user edited; never overwritten by sync, enrichment or Rules (I5). | "user override" (generic) |
| **Fingerprint** | `transactions.fingerprint` | `hash(account_id, amount_minor, currency, normalised_description)`; dedup tier 4 with a ±3-day join. | "hash key", "checksum" |
| **Split** | `transaction_splits` | Child rows dividing a Transaction across Categories; Σ = parent; `splits_stale` marks review of a changed Provider amount. I1 and DZ-91 keep the active sum valid. | "line item", "sub-transaction" |
| **Tag** | `tags`, `transaction_tags` | Free marker on Transactions (trips, people, projects). | "label", "hashtag" |
| **Attachment** | `attachments` | File linked to a Transaction (`kind` receipt \| invoice \| statement) with extracted fields and line items. | "document", "upload" |
| **Import batch** | `import_batches` | One CSV/OFX load: mapping, signage, row count, `undone_at`; undo soft-deletes only rows with no edits, links or merges (I19). | "upload", "import job" |
| **Transfer** | `transfers` | Pair of Transactions across own Accounts (`kind` transfer \| cc_payment \| cash_advance \| balance_transfer \| loan_payment \| cash_withdrawal); never spend; carries the derived Implied FX cost (I2). | "internal", "excluded", "movement" |
| **Transfer suggestion** | `transfer_suggestions` (+ `rejected_transfers`) | Scored candidate pair awaiting confirm/reject; auto-linked only when unique both sides and score ≥ 0.9; rejected pairs never re-suggested and follow supersession. | "possible transfer" |
| **Card payment** | `transfers.kind = cc_payment` | Asset → credit-card liability move; hidden from the Sankey; purchases stay expenses at purchase date (D28). | "bill payment", "repayment" |
| **Cash withdrawal** | `transfers.kind = cash_withdrawal` | ATM / `card_atm` / `transaction_code=atm` outflow paired to a Cash account; without one the row stays `kind=standard`, Category Cash, `flow_type=discretionary_irregular`. | "ATM expense" |
| **Implied FX cost** | `transfers.fx_spread_minor` (derived) | `out_base − in_base − Σ linked real fee rows` at the outflow Effective date; reported "implied FX cost (est.)" under Fees & interest; left out of balances, Envelopes and cash flow; never a Transaction (D50). | "FX fee row", "spread transaction" |
| **Duplicate candidate** | `duplicate_candidates` | Scored pair suspected to be one event (tiers 1 → 5) with plain-word evidence; `status` open \| merged \| dismissed. | "dupe" |
| **Merge** | `transactions.merged_into_id` | Keeps the canonical row, moves links, applies precedence I20; the loser is hidden, never deleted, never resurrects (I14). | "delete duplicate", "combine" |
| **Reconciliation** | `reconciliations` | Statement-vs-ledger check per Account and date; marks `reconciled_at`. | "match" (reserved for the Inbox) |
| **Net worth** | derived (`reports_net_worth`) | Σ assets − Σ liabilities at report-date FX, decomposed into flows / market / FX / adjustments (I7). | "wealth", "balance sheet" |

## Enrichment — merchants, names, categories, rules

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Merchant** | `merchants` | Global directory row: canonical Nice name, domain, logo, default Category; `status` pending \| approved \| rejected \| retired; takedown flag (every logo blanked, name kept; DZ-75); `authenticated` sees `approved` only; never a person (D38). | "payee", "vendor", "brand" in code |
| **Counterparty** | `transactions.counterparty_name` | Raw bank-side name as the Provider delivered it. | "merchant" (before resolution), "description" |
| **Nice name** | `transactions.display_name` | Name shown: Merchant canonical name, Space override or user edit. | "cleaned name", "legal name", "pretty name" |
| **Merchant alias** | `merchant_aliases` | Descriptor pattern (`exact \| normalized \| regex \| prefix \| provider_entity`) → Merchant; scope global or Space; promoted to global only by Platform Admin approval of a submission or a Promotion candidate (DZ-75). | "mapping", "synonym" |
| **Merchant submission** | `merchant_submissions` | A Space's proposal to add or correct a Merchant: `kind` new \| correction; carries the normalised descriptor, name, domain and note — never a logo; reviewed through `merchants_review_queue` and `merchants_approve` / `merchants_reject` or the `(admin)` portal (D38, DZ-75). | "request", "ticket" |
| **Promotion candidate** | `private.merchant_alias_candidates()` | A pattern + country that ≥ 3 Spaces at least 14 days old, with aliases learned from non-`manual` Transactions, map to one Merchant with ≥ 75 % agreement; shown to the Platform Admin as counts only and promoted only by `merchants_approve` (DZ-75). | "crowd vote" |
| **Takedown** | `merchants.takedown`; `merchants_takedown` | Removal of every logo Sumdoor shows for a Merchant, Space overrides included, at a rights holder's request, within 5 working days; the name stays; removing the listing is a retire (DZ-75). | "ban", "hide" |
| **Space merchant override** | `space_merchant_overrides` | Per-Space display name or logo for a global Merchant, the logo kept privately in `vault`; never changes the global row, is invisible to the Platform Admin, never promotes and moves to the winner on a merge (DZ-75). | "custom merchant" |
| **Resolution chain** | `packages/merchants` | Provider entity id → exact alias → regex/prefix → trigram → Claude Haiku-class Nice name (global cache) → monogram + admin queue; the resolving step and its confidence stored. | "enrichment" (the job name), "lookup" |
| **Category** | `categories` | Tree of global seeds plus Space additions; `flow_type_default` applies to outflows only; icon, colour (D27, D35). | "PFC", "tag" |
| **Category mapping** | `category_mappings` | Provider taxonomy code (Plaid PFC v2, Salt Edge personal tree) → Category; a late hint, never the sole source. | "provider category" (raw) |
| **Flow type** | `transactions.flow_type`, `categories.flow_type_default` | The Sankey band: income \| essential_regular \| discretionary_irregular \| fees_interest \| savings_investment \| loan_principal \| refund \| transfer \| uncategorised; precedence D46; user override terminal. | "bucket", "tier", "fixed/variable" in code |
| **Rule** | `rules` | Conditions → actions (Category, Merchant, Nice name, Flow type, Tags) with affected-count preview and retroactive apply. | "smart rule", "filter", "automation" |
| **Rule run** | `rule_runs` | One application of a Rule: affected count, status, undo handle (D65). | "backfill" |

## Recurring and calendar

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Recurring series** | `recurring_series` | Detected or declared cadence grouped by direction and Merchant or name key. A monthly obligation can use its target Account as the key (DZ-104). The paying Account remains an attribute. `status` early_detection \| mature \| tombstoned \| muted; mature needs ≥3 occurrences, 2 for annual (I8). | "subscription" (an `importance` value), "schedule", "standing order" (importance `transfer`) |
| **Importance** | `recurring_series.importance` | `essential \| subscription \| income \| transfer \| other`; `transfer` marks standing orders — on the calendar, outside committed spend. | "priority", "regular important" in code |
| **Recurring event** | `recurring_events` | amount_changed \| account_changed \| missed \| resumed on a series — a price rise is never "cancelled". | "alert", "tombstone" |
| **Bill occurrence** | `bill_occurrences` | One expected instance on a date (`source` series \| invoice \| manual \| card_due \| loan_payment) linked to the satisfying Transaction; `status` expected \| overdue \| paid \| paid_different \| late \| missed \| skipped; an `overdue` occurrence stays in committed spend until it is paid or skipped (B20, [R11](https://github.com/comonadhq/sumdoor/blob/research/community-wishlists/docs/research/community-wishlists.md)). | "due", "event", "bill" alone |
| **Bills calendar** | `/calendar` | Month grid plus next-30-days agenda: series occurrences, invoice due dates, card due dates, loan payment days, manual bills (B20). | "schedule view" |

## Budgets and goals

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Budget** | `budgets(space_id, period)` | Envelope (zero-based) plan for one calendar month, covering every TBB pool; a counted row falls in its Effective-date month; never per-category spending caps (D30, ADR 0017 D1, DZ-73). | "cap", "spending plan" |
| **Budget Account** | `budget_accounts` | An Account whose cash backs the TBB pool of its currency. Checking, savings, ewallet, cash and credit_card kinds are included by default. It joins with an opening balance; only its rows while included count (ADR 0017 D2, DZ-73). | "on-budget account", "tracking account" |
| **Budget cash** | derived per currency (I22) | Σ over included asset Budget Accounts of opening + counted rows, plus the credit balance of any card in credit; always equal to pool + held + Envelopes + Unbudgeted ± Conversion due (ADR 0017 D7). | "cash on hand", "net cash" |
| **TBB pool** | `tbb_pools(currency, held_minor)` | "To be budgeted" pool per currency, derived on read: Budget Account openings and inflows land here, less any Hold, and are assigned into Envelopes; it shows "Assigned too much" when negative and "Overdrawn at start" when a negative asset opening must be covered first by new inflow (D54, D59, ADR 0017 D2, DZ-73). | "unassigned", "available cash" |
| **Hold** | `tbb_pools.held_minor`, `spaces.settings.budget_auto_hold` | Pool money kept for next month, set by hand (undoable) or automatically for chosen income series landing on or after their `from_day` (default 15) (ADR 0017 D1, DZ-73). | "buffer" |
| **Envelope** | `envelopes(currency, kind, target jsonb, account_id)` | Budget bucket in one currency fixed at creation, `kind` standard \| card_payment; available = assigned − activity + rollover; `account_id` links a standard Envelope to an Account outside the budget, so money sent there uses it; targets carry `anchor_date`; Safe to spend derives from Envelopes (D30, D54, ADR 0017 D1, D3). | "pot", "limit", "category budget" |
| **Card payment Envelope** | `envelopes.kind = card_payment` | One per included card; money set aside for the card. Funding is derived on read from Envelope-funded card spend; a `cc_payment` uses it up; underfunded = owed − available (ADR 0017 D4, DZ-73). | "card payment category", "payment pot" |
| **Envelope assignment** | `envelope_assignments(from_envelope_id, to_envelope_id, from_currency, amount_minor, fx_rate, fx_rate_date, source)` | One money movement, stored as its own row: from a TBB pool into an Envelope, between two Envelopes or back to the pool (a null Envelope id is the pool), with `source` user \| template \| agent \| conversion \| settlement; cross-currency allowed with an FX snapshot shown as "converted", which opens a Conversion due (D59, ADR 0017 D6, B22, [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md)). | "allocation" (Sankey sense), "funding" |
| **Conversion due** | derived per currency pair; `budgets_conversions_list`, `budgets_conversions_settle` | Budget value moved across currencies by a converted assignment or cross-currency activity that no real conversion has yet backed. A cross-currency Transfer between Budget Accounts settles it, or it is unwound between pools (ADR 0017 D6, DZ-73). | "FX float", "currency transfer category" |
| **Conversion difference** | derived on read from `envelope_assignments.source = conversion` | The realised amount of a real conversion minus the Conversion due it settled, booked to the destination pool. It is not the Implied FX cost (ADR 0017 D6). | "FX difference", "FX gain" |
| **Envelope activity** | `envelope_activity` | What a counted row does to an Envelope or the pool, at effective-date rate. A row counts when it is on an included Budget Account inside its window and `posted`, or `pending` per Space setting (D60). Kinds: spend, on the Envelope holding its Category; `refund`, netting against its matched purchase's Envelope (I16); `card_payment`, a `cc_payment` on the card's Card payment Envelope up to the amount owed; `transfer_out`, an asset Budget Account → an Account outside the budget, on the linked Envelope; `inflow`, income, outside → Budget Account and `cash_advance` inflows, into the pool. A Transfer is never spend or income, and a same-currency move inside the budget has no effect (D46, ADR 0017 D3). | "spent" (column), "usage" |
| **Unbudgeted** | `envelope_activity.envelope_id` null, `kind ≠ inflow` | Counted activity whose Category sits in no Envelope; its cash net closes into the pool (ADR 0017 D3, D5). | "uncategorised" (that is a Flow type) |
| **Overspend** | negative Envelope available at month close | The cash part (counted first) reduces next month's pool; the credit part becomes card underfunding; it carries only inside a carry window (`envelope_carry_windows`) (ADR 0017 D5). | "over budget" |
| **Budget line** | derived per period from `envelope_assignments` × `envelope_activity` | One Envelope's row for one Budget period: assigned, activity, available, rollover. | "cap", "limit", "line" alone |
| **Goal** | `goals` | Target on an Envelope (monthly / by-date) or an Account-linked savings goal with ETA (D60). | "target" alone, "savings plan" |
| **Safe to spend** | `budgets_safe_to_spend` door | Σ available of standard Envelopes + negative TBB pools − unpaid bills due before the next income series − card-due shortfalls, in Base currency at report-date rate; `empty` before the first Budget, never 0 for a missing value (D30, D59, ADR 0017 D8). | "disposable", "left to spend" |

## Credit and loans

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Card terms** | `card_terms` | Per-bucket `interest_rate_quote {value, basis, kind, dp}` stored as the issuer prints it (`basis` monthly \| simple_annual \| effective_annual \| nominal_apr; a representative APR is shown beside the rate, never accrued), day count, rounding, statement rule, due days, minimum-payment rule, fees, promo periods and `allocation_rule`, whose UK default is highest_rate_first per CONC 6.7.4R (ADR 0016 D1, D4, [R10](https://github.com/comonadhq/sumdoor/blob/research/credit-loan-semantics/docs/research/credit-loan-semantics.md)). | "credit agreement", "APR" alone |
| **Statement** | `card_statements` | One observed or projected billing cycle: `bucket_balances` purchase \| cash \| bt \| promo, minimum due, due date, paid, interest, `state_after`. | "bill", "invoice" |
| **Card state** | `card_statements.state_after` | transactor \| revolving; purchases are interest-free only when the card entered the cycle as transactor; revolving → transactor costs one trailing-interest cycle (I11). | "grace period flag", "in grace" |
| **Loan terms** | `loan_terms`, `loan_rate_periods`, `loan_schedule_rows` | Principal, `repayment_type` repayment \| interest_only \| income_contingent, rate periods, interest basis, term, overpayment mode, ERC rules, `interest_posting` lender \| synthetic. | "mortgage" (a `kind`), "amortisation table" |
| **Loan payment** | `transfers.kind = loan_payment` | Payment into a loan Account as a Transfer pair; interest recognised exactly once, lender-posted or Synthetic (I17). | "principal split", "repayment expense" |
| **Payoff plan** | `payoff_plans` | Simulation for `strategy` avalanche \| snowball \| custom with a monthly budget over per-bucket balances; income-contingent loans left out by default (D48). | "debt plan", "snowball" alone |
| **Interest explainer** | `debts_interest_forecast` door | ADB × DPR per bucket from the nominal rate quote, in one sentence plus the forecast (B22b). | "APR calculator" |

## Investments

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Security** | `securities`, `security_prices` | One listing of an instrument (ISIN, MIC, ISO `currency`, quote unit, `price_exponent_shift`); global catalogue or Space-private; crypto is a fungible Security priced in fiat (DZ-80). | "asset", "stock" in code |
| **Quote unit** | `securities.price_currency` + `price_exponent_shift` | The unit a listing's prices are quoted in, normalised once at ingest; GBX is pence of GBP (DZ-80). | "GBX currency" |
| **Price source** | `price_sources` | Where a Security's prices come from — manual, a Provider (Plaid) or one licence-gated vendor — with a priority that breaks same-date ties; a vendor is enabled only with a `licence_ref` (DZ-80). | "feed" |
| **Trade** | `trades` | buy \| sell \| dividend \| dividend_reinvested \| contribution_external \| fee \| split \| transfer \| cost_adjustment, with `fee_currency`; the settlement consideration `amount_minor` is authoritative; voided (`voided_at`), never deleted (DZ-80). | "order", "transaction" (reserved) |
| **Holding** | `holdings_daily` | Position per Account, Security and day: qty, price, value, `base_value_minor`, rate. | "position", "snapshot" |
| **Lot** | `lots` | Open acquisition derived from the full trade history for `fifo` / `specific_id`; materialised by `investments.recompute_pools`, never edited (DZ-80). | "tax lot" |
| **Pool** | derived (`costBasis()`; `investments.recompute_pools`) | Section 104 or average pool per pool key and capacity, derived on read from the full history, never stored incrementally (D31, DZ-80). | "average cost table" |
| **Cost-basis rule** | `cost_basis_rules` | Per country, asset class and date: the method (`section_104` \| `fifo` \| `average` \| `specific_id`), its scope (taxpayer or Account), the matching windows and whether Disposals are reportable; read for `spaces.home_country` at each Disposal's date; no row means `average` per Account, not reportable (DZ-80). | "tax method" |
| **Disposal** | `investments_disposals` | One sale or other disposal matched against acquisitions under its Cost-basis rule, with proceeds, cost and gain in the Tax currency; realised gains only, no tax due (DZ-80). | "tax lot", "realised trade" |
| **Tax currency** | `country_profiles.currency_default` of `spaces.home_country` | The currency Disposals are computed in, each trade converted at its own date; distinct from Base currency (DZ-80). | "reporting currency" (that is Base currency) |
| **External flow** | `external_flows` | contribution \| withdrawal \| employer \| tax_relief \| government_bonus \| transfer_in \| transfer_out into or out of an investment Account; splits TWR sub-periods (DZ-80). | "deposit" |
| **Return** | `investments_performance` door | Daily TWR from Holdings (Modified Dietz only as missing-price fallback) + MWR (XIRR); attribution contributions / market / dividends / FX (D31). | "performance" alone, "gain" |

## Trips

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Trip** | `trips`, `trip_transactions` | Sessionised run of away-from-home spend (≤3-day gaps): countries, dates, total, FX fees or "not available" (D33). | "journey", "holiday" |
| **Country source** | `transactions.country_code`, `country_source`, `country_confidence` | Precedence Provider location → Merchant → Original currency ≠ Account currency → MCC (D33). | "geo" alone |
| **Trips map** | `/trips` | Google Maps in 2D (`@vis.gl/react-google-maps`) choropleth of spend per country over clustered Merchant points (D33); no globe, which is out of scope ([R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)). | "MapLibre", "world view" |

## Inbox and documents

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Inbox item** | `inbox_items` | Received email or upload (`type` receipt \| invoice \| statement \| other) with extracted fields, line items, `due_date` and match status. | "document", "invoice" alone, "mail" |
| **Inbox address** | `spaces.inbox_slug` (+ `inbox_slug_rotated_at`) | Random, rotatable `{slug}@inbox.sumdoor.com` receiving address (D57). After retirement, a private hash reserves the address permanently but cannot route mail (ADR 0031 D1). | "forwarding email", "mailbox" |
| **Match suggestion** | `match_suggestions` | Scored Inbox item ↔ Transaction candidate (name, amount, date, currency scores, confidence); auto-match off until goldens pin it. | "link", "hit" |
| **Match** | `inbox_match`, `inbox_confirm_match`, `inbox_unmatch` doors | The verb for Inbox item ↔ Transaction; distinct from Merge (duplicates) and Reconcile (statements). | "merge", "reconcile" for this sense |
| **Extraction** | `packages/documents` (`ExtractionProvider`, `fake` provider in CI) | Multi-pass field and line-item extraction with Claude through AI Gateway (D36). | "OCR" alone, "parsing" |
| **Vault** | Storage bucket `vault` | Private bucket for receipts, statements and exports behind signed URLs; `media` is the public logo bucket. | "documents" (a door group), "files" |

## Insights and reports

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Sankey** | `/flow`, `reports_sankey(from, to, basis)` | Allocation view: Income (incl. "From savings/credit", "Refunds") → Allocation bands → Categories → top Merchants; Σ sources = Σ sinks (I3b); accrual basis with cash toggle (D42, D50). | "flow chart", "waterfall" |
| **Allocation band** | Sankey column 2 | Essential regular · Discretionary irregular · Fees & interest · Savings & investing · Debt principal · Kept in accounts (D42). | "bucket", "tier", "segment" |
| **Rollup** | `rollups_monthly` | Idempotent monthly aggregate per Space, currency, Category, Flow type and Merchant, keyed by Import batch or sync cursor (I15). | "cache", "summary table" |
| **Insight** | `insights` | Generated digest (weekly/monthly): metrics, anomalies, actions (B29). | "report" (a door group), "newsletter" |
| **Report** | `reports_*` doors | Query-backed view: cash flow, spending by category, fixed vs variable, net worth, savings rate, fees and interest, FX exposure, country breakdown, year in review, tax year. | "dashboard" (the app), "analytics" |

## Agentic surface

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Door** | `.meta({rest, mcp, scope})` on a tRPC procedure | One capability exposed on tRPC + REST `/v1` + MCP + CLI from one annotated procedure; `tooling/parity/doors.ts` enforces all four (D21). | "endpoint" alone, "route" |
| **Portal-only** | `packages/permissions/portal-only.ts` | Recorded exception with a reason (credential management, OAuth consent, bank-connect callbacks, Salt Edge EULA acceptance, UI prefs) — never an unrecorded gap. | "dashboard-only", "UI only" |
| **Scope** | `scopes` (`transactions.read`, …, `merchants.admin`, `markets.admin`, `profile.delete`) | Permission token on API keys and OAuth tokens; `merchants.admin` and `markets.admin` are non-grantable to third parties (D38, DZ-78); `profile.delete` sits outside the `read` and `all` aliases and is never OAuth-grantable (DZ-81). | "permission", "role" |
| **API key** | `private.api_keys` (`sumdoor_pat_…`) | Long-lived bearer for CLI and agents with Scopes and `disabled_tools`. | "token" alone, "secret" |
| **OAuth token** | `private.oauth_tokens` (`sumdoor_at_…`) | Connector token from the OAuth 2.1 AS (PKCE S256, DCR now, CIMD + RFC 8707 `resource` at W5) (D56, D67). | "session" (reserved), "access key" |
| **AI client** | `private.oauth_tokens`, `private.api_keys`; onboarding step `ai_client` | An application acting for the User through an OAuth token or API key — an MCP client such as Claude or ChatGPT, or the `sumdoor` CLI. UI copy reads "Connect an AI client", never "Connect an agent" (DZ-77). | "agent" in UI copy (reserved for the AISP agent), "bot" |
| **MCP tool** | `packages/mcp` descriptors (`transactions_list`, …) | SDK-agnostic JSON descriptor emitted by the registry and registered per request on the stateless SDK v2 server (`createMcpHandler` in Hono, D67), filtered by Scope, annotated READ / WRITE / DESTRUCTIVE (Confirm token). | "function", "action" |
| **MCP resource / prompt** | `sumdoor://…` / `monthly_review`, … | Read-only context URIs and canned workflows served by the same server. | "template" |
| **MCP App** | `ui://sumdoor/{sankey,calendar,trip-map,payoff-plan,receipt-preview}` | Interactive view returned to an MCP client through MCP Apps (ext-apps 2.x, B33). | "widget" (home), "embed" |
| **Confirm token** | `mcp.confirm` | Second-step token every DESTRUCTIVE Door requires (I13). | "are you sure" |
| **CLI** | `@sumdoor/cli`, binary `sumdoor` | Commands generated from OpenAPI operationIds; `--json \| --table \| --agent`; DCR + PKCE loopback login or `--token-stdin` (D57). | "script", "terminal app" |
| **Assistant** | chat over MCP in-process (`chats`, `messages`, `tool_calls`) | In-app AI on the chat-first home acting only through Doors, as the User minus `merchants.admin` and `markets.admin`; Sonnet-class via AI Gateway; amounts only from tool results, never invents FX; waits for Approval on confirm and approval-classified Doors; never holds a Confirm token (D32, D36, DZ-74, I23). | "bot", "copilot", "agent" in UI copy |
| **Approval** | `tool_calls.status = approved`, `proposals.status = approved` | The owner's click that lets the Assistant run one exact `approve`-classified Door call (`CHAT_WRITE_POLICY`); the runtime then re-runs the first call and replays the Confirm token only if the effect is unchanged (DZ-74, I23). | "permission", "consent", "are you sure" |
| **Proposal** | `proposals` (B33) | A Door call prepared from a detector's evidence, awaiting Approval, never auto-applied; a declined one is never re-proposed (DZ-74). | "suggestion", "recommendation", "nudge" |
| **Starter prompt** | keyed chips under `AssistantInput` | Question chips under the Assistant input, at most four, chosen from Space state with no model call (DZ-74). | "suggestion" |
| **Widget** | `components/widgets/registry.ts` | Home element rendering one Door's JSON from the registry. Defaults: Safe to spend, Upcoming bills, Money flow (Sankey mini), Net worth. Cash flow, Spending and Month on month are optional (D32, DZ-74). | "tile", "card" in code |
| **Attention strip** | Home row from `connections_status.attention` and `duplicates_summary` | The Home row above the Widgets showing Connections needing reconnection or consent and `duplicates_summary.affectsFigures`; absent when nothing makes figures wrong (DZ-74). | "alerts", "inbox" |
| **Sample preview** | `sample_data` flag; `apps/dashboard/src/fixtures/sample-home.json` | Render-only synthetic Widget data on a new Space's Home, never written to a Space or sent to the Assistant (B24/S10, DZ-74). | "demo data", "dummy data", "test data" |

## Notifications and audit

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Activity** | `activities` (`band` notify \| audit) | Event log: the notify band is user-facing, the audit band is history with `undo`; every Door mutation emits ≥1 audit row (I13). | "notification" (a band), "log", "event" alone |
| **Undo receipt** | `activity_undo_receipts(space_id, activity_id)` | Durable completion of one Activity's database inverse. The receipt commits with the inverse and prevents another execution. B09/S6 owns it (DS-174). | "audit emission" for completion |
| **Undo** | `activities.undo` | Inverse payload on an audit Activity; the undo trail for merges, imports and Rule runs (D65). | "revert", "rollback" |
| **Notification setting** | `notification_settings(space_id, type, channel, enabled)` | One row per changed cell; no row = the Notification matrix default; Security and Legal notices are locked (DZ-76). | "preferences" |
| **Notification matrix** | `NOTIFICATION_DEFINITIONS` (`packages/notifications/src/registry.ts`) | Per notify type: priority, class, channel defaults, combine rule, copy key, entity scope, digest slot and an optional send-time relevance check; in-app is always on (DZ-76). | "preferences table" |
| **Notification delivery** | `notification_deliveries` | Outbox row per Activity × channel, written in the Activity's transaction; a combined row points to its leader; no address or rendered content is stored; only the Fly API sends (DZ-76). | "message log" |
| **Security notice** | `class = security` | An email that cannot be turned off (`locked_on`): `api_key_created`, `oauth_client_authorised`, `inbox_address_rotated`, `space_deletion_requested`, `space_inactivity_warned`; sent through Quiet hours and outside the caps (DZ-76, DZ-81). | "alert" |
| **Legal notice** | `class = legal` | A billing notice the law requires — `renewal_upcoming`, `cooling_off_started`, `cancellation_received`, `payment_failed`, `plan_ended`, `plan_changing`: a `locked_on` email, never combined, outside the caps and without an unsubscribe header; its body always carries the statutory fields (amount, due date, how to cancel) and its subject none (DZ-76, DZ-79). | "billing email", "marketing email" |
| **Quiet hours** | `spaces.settings.notifications.quiet_hours` | 22:00–07:00 local time; every notice but a Security notice waits until they end (DZ-76). | "do not disturb" |
| **Email detail** | `email_detail` `minimal \| full` | How much a service email's body says, `minimal` by default; subjects and push text never carry amounts, names or identifiers (DZ-76). | "privacy mode" |
| **Weekly digest** | `insights.kind = weekly`, Activity `weekly_digest` | The weekly summary email, sent on the first weekday of the User's locale at 08:00 local time (Monday for the owner) (B29, DZ-76). | "newsletter" |
| **Push device** | `push_devices` | One browser or device that receives push notices for the Space (B29, DZ-76). | "push subscription" |
| **Outbound webhook** | `webhook_endpoints`, `webhook_deliveries` | A URL a Space registers to receive its own events, signed, with a delivery log (B33). | "callback" (Provider sense), "endpoint" |
| **Realtime** | Broadcast-from-DB (`NN_realtime.sql`) | Private per-Space topics via `realtime.broadcast_changes()`; never Postgres Changes (D46). | "live query", "subscription" |

## Programme

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Wave** | `W0`–`W5` | Planning band of Blocks with a forecast Window (programme §2): W0 Spine, W1 Ledger + CSV, W2 Flows, W3 Rhythm, W4 Depth, W5 Launch. A Block starts when its *Depends on* are met and its brief is expanded, not on its Wave's date (DZ-83). | "phase", "sprint" |
| **Lane** | `A \| B \| C` + spine; stacks `a \| b \| c \| ops` | Ownership axis: reserved schema file ranges, router ranges, migration minute decades, per-worktree Supabase stack (D39, D63). | "track", "stream" |
| **Spine** | spine PRs | Shared-file work (registry, gates, base schema) merged ahead of lane work (D39). | "core", "platform" (a context) |
| **Milestone** | `M0`–`M6` | Demo on production with the owner's data at a Wave exit; M4 = "owner uses daily" (W3; committed 2027-01-22 by DZ-83, `D53`'s mid-December target re-set under programme §1's rule); M6 = launch (D53). | "release", "version" |
| **Milestone forecast** | `bun run forecast`; programme §4 Forecast column | P50 and P85 date per Milestone from a Monte Carlo that list-schedules the remaining Sessions over §5 *Depends on* and §2 lane order, using measured Session samples (the prior until six merges). The board writes it; a Milestone's committed date changes only through a `decision` issue and a DZ row (DZ-83). | "forecast" alone (that is cash-flow forecasting, DF-19) |
| **Block** | `B01`–`B35`, `B22b` = GitHub milestone + `docs/product/blocks/B<nn>.md` | Scoped unit of 3–8 Sessions with At-a-glance, Goal, Contracts, S1..Sn, session log (D7). | "epic", "feature" |
| **Session** | `B<nn>/S<n>` = GitHub issue `block:B<nn>` → one PR | One agent run ≈ 2–4 h incl. review; branch `alex/b<nn>-s<n>-<slug>`, PR title `B07/S2 — …` (D46, D55). | "ticket" (wayfinder sense), "task" alone |
| **Claim** | issue assignee + `started by …` comment + pushed branch | Start of a Session; stale after 24 h without a commit or comment, then takeover allowed (D65). | "lock", "assignment" |
| **Checkpoint** | `bun run session checkpoint "<step>"` | Commit + push + ticked step in the brief + issue comment; the draft PR opens at the first one (D65). | "save point", "WIP" alone |
| **Hand-off** | `bun run session handoff` | 5-line session-log row + `## Hand-off` comment on PR and issue; the only legal end of a Session (D65). | "summary", "notes" |
| **Gate** | `tooling/gates.ts`, `bun run docs:check` (incl. `never-build`, `never-name`, `licenses`), `pr-screenshots`, `session-log` | Mechanised refusal in `check.yml` and `safe-merge.sh`; never a checklist (D64). | "lint" (a leg), "review" |
| **Map** | GitHub issue `wayfinder:map` | The single wayfinder issue: destination, notes, decisions so far, fog, out of scope, charting log (D6). | "roadmap doc", "board" |
| **Ticket** | `wayfinder:task \| research \| grilling \| prototype` (T/R/G/P) | Child issue of the Map resolved by the owner, AFK research, HITL grilling or a cheap artefact. | "story", "card" |
| **Decision** | `D<n>` (plan) → `DZ-<n>` (`decision-log.md` §1) | Settled row; disagreement is an amending ADR, never a re-open (ADR 0010). | "preference", "note" |
| **ADR** | `docs/adr/NNNN-*.md` | Architecture decision record with claim title, `D<n>` decisions, Landed stamps and index bijection gate (ADR 0010). | "design doc", "RFC" |
| **Preview** | PR label `preview` | Opt-in Supabase branch + per-PR Fly app + Vercel preview with a credentials comment and cleanup; never migrates production (D40). | "staging" (the persistent env) |
| **Stack** | `bun run stack:new <lane>` | Per-worktree Supabase + ports from `tooling/stack/lanes.ts`; `FORBIDDEN_BASES` guards the port bases used by other local projects on the owner's machine (D63). | "environment" alone |
| **Never-build list** | `tooling/never-build.txt` + `tooling/never-build.test.ts` (leg `never-build`) | The shapes Sumdoor does not build, each with its reason (ADR 0002): multi-user Spaces with invites and act-as, a BullMQ / Redis worker, B2B invoicing / CRM / time tracking / accounting exports, desktop and bot integrations, Teller / EnableBanking / GoCardless, Postmark inbound, OpenAI / Gemini / Mistral SDKs, `numeric(10,2)` money, Postgres-Changes realtime, `next/image` logos, `standalone` image loaders, Railway; a standalone test in B01/S2, folded into `docs:check` by B03/S1 (D70). | "blocklist", "deny list" |
| **Never-name list** | `tooling/never-name.sha256` + `tooling/never-name.test.ts` (leg `never-name`) | Tokens of codebases the docs must not name (DZ-72), held as one SHA-256 per line; the owner adds a hash, never a word. The test hashes every lowercased token of every git-tracked text file outside the agent tooling paths (ADR 0025 D1) and prints `file:line` and the hash's first 8 hex characters for a hit, never the word (ADR 0001 D2); a standalone test in B01/S2, folded into `docs:check` by B03/S1. | "banned names", "name blocklist" |
| **Agent tooling paths** | `.claude/rules/standards/`, `.claude/skills/pr-review-hardening/SKILL.md`, `.claude/pr-review-hardening.profile.md`, `.astack/`, `docs/agents/` | The five paths that hold the files of the agent plugins the sessions run; only they may name those plugins and hold their MIT notices, the agent tooling writer writes them and no session edits them by hand, and the `never-name` leg skips them (ADR 0025 D1). | "plugin folder", "third-party files" |
| **Licence allowlist** | `tooling/licenses.ts` + `tooling/licenses.test.ts` (leg `licenses`) | The dependency licences Sumdoor accepts — MIT, Apache-2.0, BSD-2/3, ISC, 0BSD, OFL-1.1 for fonts, MPL-2.0 file-level only, CC0 / Unlicense; any other licence in the lockfile reds the gate unless an exception row in `tooling/licenses.ts` names it, approved by the PR's `pr-review-hardening` reviewer and recorded in its `## Hardening <n>` comment (ADR 0024, DZ-87), and the GPL family, SSPL and BUSL are never excepted, so copyleft never enters (ADR 0001 D4); tool-generated permissive source vendored into the tree — the shadcn/ui components in `packages/ui` — is a `VENDORED` row judged by the same allowlist and listed in `NOTICE.md` §2.1 (ADR 0001 D2); a standalone test in B01/S2, folded into `docs:check` by B03/S1 (D71). | "licence scan", "compliance check" |

## Copy and localisation

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Copy locale** | `users.copy_locale` (B35); a `packages/i18n/locales.json` tag | The language of a User's UI copy, emails and legal texts; null means negotiated from `users.locale` against the released copy locales; en-GB is the only released one until B35 (DZ-86, ADR 0023 D5). | "language setting" for formatting |
| **Locale** | `users.locale` (BCP 47) | The tag that drives `Intl` number, date, week-start and currency formatting, and nothing else (D16, ADR 0012 D5). | "language" |
| **Copy catalogue** | `packages/i18n/messages/<tag>/<namespace>.json` | ICU MessageFormat JSON for one namespace in one copy locale, en-GB the source; the shared namespaces `ui`, `status`, `common` and `push` are one file per lane (ADR 0023 D2). Inside `packages/i18n`, "catalogue" alone means this. | "dictionary", "strings file" |
| **Copy key** | `<namespace>.<path>` | The id of one whole sentence or label in a copy catalogue; never assembled from fragments (ADR 0023 D3). | "string id" |
| **Pseudo-locale** | `en-XA`; manifest status `pseudo` | A generated copy locale that accents and lengthens every en-GB string to expose literals and truncation (B35/S2); never matched by negotiation and selectable only outside production (ADR 0023 D5). | "test language" |
| **Termbase** | per-locale renderings beside each glossary term (B35/S6) | The approved rendering of each glossary term in each copy locale, used by AI drafts and linguists (ADR 0023 D6). | "translation memory" (the CAT tool's) |
| **Review status** | `<namespace>.meta.json` `status` `machine \| reviewed \| counsel_approved` | Where a translated string stands: AI-drafted, fully post-edited by a native linguist, or — legal texts only — approved by counsel (ADR 0023 D6, D7); en-GB, the source, carries a status only on `legal.*` keys, always `counsel_approved` (ADR 0023 D2). | "approved" alone |

## Forbidden words (`docs:check` grep)

Rules: the gate scans prose only (fenced code and backticked spans are skipped), case-insensitively unless marked; scope `ui` = copy in `apps/dashboard`, `apps/website`, `apps/docs`, `packages/ui`, `packages/email`, `packages/cli` and the catalogues `packages/i18n/messages/**` (DZ-86; per-locale tables arrive with B35/S6); `docs` = `docs/**`, `AGENTS.md`, `REVIEW.md`, `README.md` and `.github/*.md`; `all` = both. A row qualified "(as …)" refuses the word only in that sense; the gate flags each hit for the author to rephrase or code-span. Exempt everywhere: this section, the "Aliases to avoid" column above, `NOTICE.md`, ADR 0001 and ADR 0002 (the never-build list names what it refuses). The "Aliases to avoid" column is advisory; only the rows below are refused.

| Forbidden | Write instead | Scope |
|---|---|---|
| `team`, `teams`, `team_id` | Space, `spaces`, `space_id` | all (ADR 0004 names the old words in backticks) |
| `workspace`, `organisation`, `household` (as the tenant) | Space | all |
| `member` (as the owner) | User | ui |
| `internal`, `internal transfer` | Transfer, `kind=transfer` | all (`internalProcedure`, `x-internal-key` are code spans) |
| `excluded` (as a Transfer) | Transfer, `kind=transfer` | all except `packages/i18n/messages/en-GB/status/a.json` |
| `Item` (case-sensitive), `requisition`, `bank link` | Connection | all except `packages/banking/src/providers/**` and ADR 0008 |
| `aggregator`, `engine` (as the data source) | Provider | all |
| `cleaned name`, `legal name`, `pretty name` | Nice name | all |
| `label` (as a Tag) | Tag | ui (GitHub labels in `docs` and `tooling` are exempt) |
| `bucket`, `tier` (as a Flow type) | Flow type, Allocation band | ui (`bucket_balances` and dedup tiers are code spans) |
| `payee`, `vendor` | Merchant, or Counterparty when raw | ui |
| `subscription`, `standing order` (as an entity) | Recurring series with `importance=subscription` / `transfer` | docs |
| `cap`, `limit`, `pot` (as budgeting) | Envelope, Budget line | ui |
| `dupe` | Duplicate candidate | all |
| `wealth` | Net worth | ui |
| `bot`, `copilot` | Assistant | ui |
| `endpoint` (as the concept) | Door | docs |
| `superuser`, `is_admin`, `admin flag` | Platform Admin | all |
| `phase`, `sprint` | Wave, Block, Milestone | docs |
| `zero` (for a missing value) | "not available", "partial" | ui |
| `journey` | Trip | ui |
| `default currency`, `home currency` | Base currency | all |
| `multi-currency account`, `account group` | Wallet | all |
| `entry`, `posting` (as a Transaction) | Transaction | docs |
| `bank-grade`, `bank-level`, `military-grade` | name the control (AES-256-GCM, TLS) | ui |

## Programme adoption

**Proof adoption** binds a changed Sumdoor procedure to its domain contract, bounded model, current inputs, and implementation controls.
**Adoption evidence** records the candidate, input digest, required gate results, owner grant, and preservation comparison.
**Preservation snapshot** records the complete protected file inventory and byte digests before and after preparation.
**Fresh review admission** permits a new bounded review run after every adoption prerequisite passes.
It grants no merge authority.

## Programme gates

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Gate run** | `tooling/gates.ts` | One ordered execution of Sumdoor programme checks, with each outcome reported before the summary. | conditional checks |
| **Programme document** | `Docs` | Sumdoor programme text checked against its decision records, block briefs, and session history. | unchecked specification |
| **Dependency mirror** | `Depends on` / `Unblocks` | The two directions of the same Sumdoor block or session prerequisite relation. | independent schedules |

## Financial presentation

The shared UI kernel presents money and data coverage for every consuming context.

| Term | Identifier | Meaning |
|---|---|---|
| **Amount** | `Amount` | A formatted safe integer in minor units, with an explicit currency exponent and the User's formatting locale. |
| **Read** | `Read<T>` | One display state that distinguishes a value, incomplete coverage, missing data, loading, updating, an empty result, or failure. |
| **StatusChip** | `StatusChip` | A translated status word paired with its semantic colour. |
| **Logo** | `LogoImg` | A bounded Institution or Merchant image, with a named monogram when the image is absent or fails. |
