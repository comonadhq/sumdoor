# Glossary — the ubiquitous language of Nech

**What:** one term, one meaning, one identifier — the words every doc, enum, i18n key, MCP tool description and ADR must use, grouped by bounded context, plus the forbidden list that `docs:check` greps. **Why:** the programme is delivered by many short agent sessions on three lanes; a shared vocabulary is what stops each session inventing its own, and a mechanised grep is what catches drift before a reviewer does. **How:** UI copy uses the bold term; schema, doors and code keep the identifier in the second column; the fourth column names the aliases a reader will meet in other finance apps, in provider APIs or in the research and must not write. Decisions are cited as `D12` (`decision-log.md` §1); invariants as `I4b` (`domain/model.md`); ADRs as `ADR 0010`.

## Access and tenancy

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Space** | `spaces` / `space_id` | The owner's tenant: one row per User in V1 and the RLS boundary on every non-global table; carries `base_currency`, `inbox_slug`, `plan`, settings (D4, D35). | "team", "organisation", "workspace", "household", "family" |
| **User** | `users` + `auth.users` | Sign-in identity; owns exactly one Space; carries locale, timezone, date format, home country (D16). | "member", "account" (reserved for money) |
| **Platform Admin** | `private.platform_admin` (`governance \| support`) | Nech staff (the owner only, D18); writes global data only through the audited superadmin door; AAL2; no act-as (D34). | "superuser", "superadmin flag on users", "is_admin" |
| **Salt Edge customer** | `private.saltedge_customers(space_id, customer_id, eula_accepted_at, created_at …)` | The Space's customer at Salt Edge: the Salt Edge `customer_id` and the time the User accepted Salt Edge's EULA on the first Salt Edge connect. Salt Edge receives only the User's verified email; Nech stores no other identity data — no name, date of birth, citizenship or account type; no `authenticated` grant; the GDPR delete cascade removes the row and calls Salt Edge's `DELETE /customers` (D68). | "identity record", "identity check", "profile" |
| **Data minimisation** | standing rule (D68; `AGENTS.md` §6) | Every stored field has a documented purpose; a field without one is not collected. A field a Provider or a regulator later requires returns only through a new decision and an ADR naming its purpose (G9 inherits the rule). | "collect everything", "just in case" |
| **Base currency** | `spaces.base_currency` | Reporting currency chosen at onboarding, switchable by a background recompute; spend converts at effective-date rate, balances at report-date rate (D3, D35). | "default currency", "home currency" |
| **Tax year** | `country_profiles.tax_year_start`, `util.tax_year(country, date)` | The year a country's allowances, contribution windows and tax-year report read: 6 April – 5 April in the UK, the calendar year in every other seeded country; allowances and attribution windows are effective-dated `tax_rules` rows (D35, ADR 0012 D8, [R13](https://github.com/nech-ai/nech/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)). | "fiscal year", "financial year" |
| **Onboarding** | `(app)/onboarding` | profile → base currency → first CSV or Account → Inbox address → connect an agent; the first Salt Edge connect adds one EULA-acceptance step, never an identity form (G5, D68). | "setup wizard" |

## Connections

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Provider** | `connections.provider` `saltedge \| plaid \| manual \| csv` | Where Account data comes from; adapters live in `packages/banking/src/providers/*`; which Provider serves a Market is a Provider route (D2, D26, D69). GoCardless is not a Provider: it is closed to new sign-ups, so no adapter is built (ADR 0008 D6, never-build list ADR 0002, [R1](https://github.com/nech-ai/nech/blob/research/gocardless-availability/docs/research/gocardless-availability.md)). | "aggregator", "engine", "bank API" |
| **Institution** | `institutions` | Bank or EMI catalogued by a Provider (name, logo, country codes, consent max days, fetch-history cap `max_fetch_interval_days`, [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)); global. | "bank" in code |
| **Provider route** | `provider_routes(country char(2), provider, enabled boolean, legal_review_ref text, …)` | Which Provider serves bank connections for one Market and whether that Market is enabled; connect flows route by the Institution's country (`institutions.country_codes`, narrowed to the country the User picked), never by code; a Market is enabled only after its legal review (`legal_review_ref`); launch = `GB → saltedge`, enabled once T11 (#174) is done; adding a Market is a seed + config change, proven by `second-market.test.ts` (B13, D69). | "provider config", "country switch" |
| **Market** | `provider_routes.country` (ISO 3166-1 alpha-2) | A country whose bank connections are routed and enabled; launch has one, the UK (D69). Accounts from any other country still work through CSV and manual import, and per-country seeds (taxonomy, tax year, locale) are separate data (D35). | "region" (a hosting term), "locale" |
| **Connection** | `connections` | Consented link to one Institution through one Provider; owns cursor, `status` active \| syncing \| needs_reauth \| expired \| disconnected, its Consent, and `supersedes_connection_id` after a Relink. | "item", "requisition", "bank link" |
| **Consent** | `consents` | Time-boxed permission behind a Connection: scopes, period (`uk90 \| eu180 \| plaid`), `expires_at`, revoke reason. | "agreement", "authorisation" |
| **Sync run** | `sync_runs` | One execution of a Connection sync: cursor before/after, stats, status; the single status surface for UI, MCP and CLI via Realtime (D65). | "job", "task run" in UI copy |
| **Provider webhook** | `provider_webhooks` | Raw log of every inbound Provider callback, written before processing, unique on idempotency key (D65). | "event log" |
| **Sync-from date** | `accounts.sync_from_date` | Per-Account cutover (default = last CSV booked date + 1 day) so the first real sync never doubles imported history (I18). | "start date" |
| **History complete from** | `accounts.history_complete_from` | Earliest date for which balances and transactions are complete; earlier periods render `partial`, never 0. | "history start", "zero" |
| **Relink** | `connections.supersedes_connection_id` | A new Connection replacing an expired or broken one at the same Institution; Accounts re-bind by identity tiers `persistent_account_id` → IBAN/sort-code+mask → currency+type+name (I4b). | "reconnect" (the user action), "re-auth" |
| **Relink merge** | `bank.relink_merge` | Deterministic batch merge over the overlap window after a Relink or CSV overlap (\|Δdate\| ≤ 1, descriptor ≥ 0.8, one-to-one) carrying links, Locked fields, rejected pairs and dismissed candidates; surfaces a one-line summary, never a queue (I4b). | "dedupe pass", "re-import" |
| **Connection health** | `/settings/connections` | Page showing status, Consent countdown and the Salt Edge Test-status expiry (`test_status_expiring`) (D50). | "bank status" |
| **Agent (of an AISP)** | listed on the FCA Register among Salt Edge Limited's agents, FRN 822499 (T11) | Comonad Limited's legal role for UK bank connections: Nech provides account information only as the registered agent of Salt Edge Limited, the account information service provider (AISP). Comonad is on the FCA Register before any live UK Connection (T11), the User's agreement for the service is with Salt Edge, and the agency is disclosed on the connect step, in the privacy policy and in the marketing footer; Salt Edge is *registered*, not authorised (D25, D47, ADR 0008, [R9](https://github.com/nech-ai/nech/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)). | "FCA-regulated", "FCA-authorised", "licensed"; "agent" alone where an AI agent could be meant |
| **Joint controller** | privacy policy, "Bank connections" (B25); UK GDPR Art 26 | The role Comonad Limited and Salt Edge Limited share under Salt Edge's Delegated AIS (UK) terms for connection identifiers, the account data Salt Edge passes to Nech and the User's enquiries. Comonad is the contact point for rights requests (Arts 15–22) and breach notices (Art 34) about that processing, and sole controller of the account data once received (D47, [R9](https://github.com/nech-ai/nech/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)). | "processor", "data partner" |

## Ledger — accounts, transactions, transfers, FX

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Account** | `accounts` | One balance in one currency at one Institution (or manual); `kind` checking \| savings \| credit_card \| loan \| mortgage \| investment \| crypto \| ewallet \| cash \| property \| vehicle \| pension \| other; `classification` asset \| liability; currency immutable once it has rows (I12). | "pocket", "sub-account", "ledger" |
| **Wallet** | `wallets` | User-facing grouping of sibling Accounts (Revolut GBP/EUR/USD); display only (D3, D45). | "multi-currency account", "account group" |
| **Cash account** | `accounts.kind = cash` | Manual Account that receives Cash withdrawals; a Synthetic mirror leg is allowed. | "petty cash", "wallet" (reserved) |
| **Wrapper** | `account_wrappers` / `accounts.wrapper_code` | The tax wrapper an Account sits in (cash ISA, SIPP, 401(k), RRSP …): a nullable reference seeded per country and set only when the User confirms it, never a new `kind`; net worth groups by its `net_worth_group` and splits accessible from locked by `liquidity` (D35, ADR 0012 D7, [R13](https://github.com/nech-ai/nech/blob/research/multi-market-seeds/docs/research/multi-market-seeds.md)). | "subtype", "account type" |
| **Daily balance** | `account_balances_daily` | End-of-day balance per Account with `source` provider \| derived \| reverse_derived \| valuation \| adjustment; liabilities stored positive with `flows_factor = −1` (I7). | "history", "snapshot" |
| **Valuation** | `valuations` | Dated manual anchor for an Account's value (`kind` opening_anchor \| current_anchor \| reconciliation). | "estimate", "snapshot" |
| **Minor units** | `amount_minor bigint` + `currency char(3)` + `currencies(code, exponent, is_iso)` | All money is integer minor units with the currency's exponent; Drizzle `minorUnits()` returns a JS number; crypto only as Holdings (D19). | "decimal amount", "float", `numeric(10,2)` |
| **Transaction** | `transactions` | One bank-side money event in one Account's currency; negative = outflow; single-entry; `status` pending \| posted \| excluded \| needs_review. | "entry", "posting", "payment", "expense" |
| **Effective date** | `transactions.effective_date` = `coalesce(authorized_date, booked_date)` | The one date used for the FX snapshot, Envelopes, recurring detection, Sankey periods and month boundaries (D50). | "transaction date", "value date" |
| **Pending / Posted** | `transactions.status` | Provider lifecycle; pending shown greyed; edits migrate to the posted row via `pending_transaction_id` or Fingerprint with an FX re-snapshot (D29, I5). | "unsettled", "cleared" |
| **Excluded** | `transactions.status = excluded` | The user hides the row from every report and Envelope; never deleted. | "hidden", "ignored" |
| **Needs review** | `transactions.status = needs_review` | Quarantined Provider row whose currency or amount could not be reconciled to the Account currency; never silently converted (I12). | "error", "unknown" |
| **Synthetic** | `transactions.synthetic` | A row Nech created (one-sided Transfer mirror, manual-loan interest accrual); counts in reports, never in Provider reconciliation or dedup tiers 1–4. | "virtual", "fake", "placeholder" |
| **Kind** | `transactions.kind` | Structural nature: standard \| transfer \| cc_payment \| cash_advance \| balance_transfer \| loan_payment \| loan_interest \| refund \| adjustment \| cash_withdrawal (D28, D46). | "type", "class" |
| **Original currency** | `original_amount_minor`, `original_currency` | The card-side foreign amount a Provider reports; `amount_minor` stays in the Account currency (I12). | "foreign amount" |
| **FX snapshot** | `base_amount_minor`, `base_currency`, `fx_rate`, `fx_rate_date` | Rate and date frozen on every monetary row at its Effective date; re-snapshotted on posting unless locked (D19). | "conversion", "live rate" |
| **FX rate** | `fx_rates` (`date`, `base`, `quote`, `rate numeric(20,10)`, `provider`) | Daily ECB mid-market rate via Frankfurter, carried forward on non-trading days; a missing rate blocks, never defaults 1:1 (I10). | "conversion rate", "exchange rate table" |
| **Locked fields** | `transactions.locked_fields[]` | Columns the user edited; never overwritten by sync, enrichment or Rules (I5). | "user override" (generic) |
| **Fingerprint** | `transactions.fingerprint` | `hash(account_id, amount_minor, currency, normalised_description)`; dedup tier 4 with a ±3-day join. | "hash key", "checksum" |
| **Split** | `transaction_splits` | Child rows dividing a Transaction across Categories; Σ = parent; `splits_stale` set when a pending amount changes on posting (I1). | "line item", "sub-transaction" |
| **Tag** | `tags`, `transaction_tags` | Free marker on Transactions (trips, people, projects). | "label", "hashtag" |
| **Attachment** | `attachments` | File linked to a Transaction (`kind` receipt \| invoice \| statement) with extracted fields and line items. | "document", "upload" |
| **Import batch** | `import_batches` | One CSV/OFX load: mapping, signage, row count, `undone_at`; undo soft-deletes only rows with no edits, links or merges (I19). | "upload", "import job" |
| **Transfer** | `transfers` | Pair of Transactions across own Accounts (`kind` transfer \| cc_payment \| cash_advance \| balance_transfer \| loan_payment \| cash_withdrawal); never spend; carries the derived Implied FX cost (I2). | "internal", "excluded", "movement" |
| **Transfer suggestion** | `transfer_suggestions` (+ `rejected_transfers`) | Scored candidate pair awaiting confirm/reject; auto-linked only when unique both sides and score ≥ 0.9; rejected pairs never re-suggested and follow supersession. | "possible transfer" |
| **Card payment** | `transfers.kind = cc_payment` | Asset → credit-card liability move; hidden from the Sankey; purchases stay expenses at purchase date (D28). | "bill payment", "repayment" |
| **Cash withdrawal** | `transfers.kind = cash_withdrawal` | ATM / `card_atm` / `transaction_code=atm` outflow paired to a Cash account; without one the row stays `kind=standard`, Category Cash, `flow_type=discretionary_irregular`. | "ATM expense" |
| **Implied FX cost** | `transfers.fx_spread_minor` (derived) | `out_base − in_base − Σ linked real fee rows` at the outflow Effective date; reported "implied FX cost (est.)" under Fees & interest; excluded from balances, Envelopes and cash flow; never a Transaction (D50). | "FX fee row", "spread transaction" |
| **Duplicate candidate** | `duplicate_candidates` | Scored pair suspected to be one event (tiers 1 → 5) with plain-word evidence; `status` open \| merged \| dismissed. | "dupe" |
| **Merge** | `transactions.merged_into_id` | Keeps the canonical row, moves links, applies precedence I20; the loser is hidden, never deleted, never resurrects (I14). | "delete duplicate", "combine" |
| **Reconciliation** | `reconciliations` | Statement-vs-ledger check per Account and date; marks `reconciled_at`. | "match" (reserved for the Inbox) |
| **Net worth** | derived (`reports_net_worth`) | Σ assets − Σ liabilities at report-date FX, decomposed into flows / market / FX / adjustments (I7). | "wealth", "balance sheet" |

## Enrichment — merchants, names, categories, rules

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Merchant** | `merchants` | Global directory row: canonical Nice name, domain, logo, default Category; `status` pending \| approved \| rejected \| retired; takedown flag (D38). | "payee", "vendor", "brand" in code |
| **Counterparty** | `transactions.counterparty_name` | Raw bank-side name as the Provider delivered it. | "merchant" (before resolution), "description" |
| **Nice name** | `transactions.display_name` | Name shown: Merchant canonical name, Space override or user edit. | "cleaned name", "legal name", "pretty name" |
| **Merchant alias** | `merchant_aliases` | Descriptor pattern (`exact \| normalized \| regex \| prefix \| provider_entity`) → Merchant; scope global or Space; promoted to global after ≥3 Spaces agree or Platform Admin approval (G3). | "mapping", "synonym" |
| **Merchant submission** | `merchant_submissions` | A Space's proposal to add or correct a Merchant; reviewed through the `merchants_review_*` doors or the `(admin)` portal (D38). | "request", "ticket" |
| **Space merchant override** | `space_merchant_overrides` | Per-Space display name or logo for a global Merchant; never changes the global row. | "custom merchant" |
| **Resolution chain** | `packages/merchants` | Provider entity id → exact alias → regex/prefix → trigram → Claude Haiku-class Nice name (global cache) → monogram + admin queue; the resolving step and its confidence stored. | "enrichment" (the job name), "lookup" |
| **Category** | `categories` | Tree of global seeds plus Space additions; `flow_type_default` applies to outflows only; icon, colour (D27, D35). | "PFC", "tag" |
| **Category mapping** | `category_mappings` | Provider taxonomy code (Plaid PFC v2, Salt Edge personal tree) → Category; a late hint, never the sole source. | "provider category" (raw) |
| **Flow type** | `transactions.flow_type`, `categories.flow_type_default` | The Sankey band: income \| essential_regular \| discretionary_irregular \| fees_interest \| savings_investment \| loan_principal \| refund \| transfer \| uncategorised; precedence D46; user override terminal. | "bucket", "tier", "fixed/variable" in code |
| **Rule** | `rules` | Conditions → actions (Category, Merchant, Nice name, Flow type, Tags) with affected-count preview and retroactive apply. | "smart rule", "filter", "automation" |
| **Rule run** | `rule_runs` | One application of a Rule: affected count, status, undo handle (D65). | "backfill" |

## Recurring and calendar

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Recurring series** | `recurring_series` | Detected or declared cadence keyed on Merchant or name key and direction (Account is an attribute); `status` early_detection \| mature \| tombstoned \| muted; mature needs ≥3 occurrences, 2 for annual (I8). | "subscription" (an `importance` value), "schedule", "standing order" (importance `transfer`) |
| **Importance** | `recurring_series.importance` | essential \| subscription \| income \| transfer \| other; `transfer` marks standing orders — on the calendar, outside committed spend. | "priority", "regular important" in code |
| **Recurring event** | `recurring_events` | amount_changed \| account_changed \| missed \| resumed on a series — a price rise is never "cancelled". | "alert", "tombstone" |
| **Bill occurrence** | `bill_occurrences` | One expected instance on a date (`source` series \| invoice \| manual \| card_due \| loan_payment) linked to the satisfying Transaction; `status` expected \| overdue \| paid \| paid_different \| late \| missed \| skipped; an `overdue` occurrence stays in committed spend until it is paid or skipped (B20, [R11](https://github.com/nech-ai/nech/blob/research/community-wishlists/docs/research/community-wishlists.md)). | "due", "event", "bill" alone |
| **Bills calendar** | `/calendar` | Month grid plus next-30-days agenda: series occurrences, invoice due dates, card due dates, loan payment days, manual bills (B20). | "schedule view" |

## Budgets and goals

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Budget** | `budgets(space_id, period)` | Envelope (zero-based) plan for one period; never per-category spending caps (D30). | "cap", "spending plan" |
| **TBB pool** | `tbb_pools(currency)` | "To be budgeted" pool per currency; income lands here and is assigned into Envelopes (D54, D59). | "unassigned", "available cash" |
| **Envelope** | `envelopes(currency, target jsonb)` | Budget bucket in one currency fixed at creation; available = assigned − activity + rollover; Safe to spend derives from Envelopes (D30, D54). | "pot", "limit", "category budget" |
| **Envelope assignment** | `envelope_assignments(from_envelope_id, to_envelope_id, from_currency, amount_minor, fx_rate, fx_rate_date, source)` | One money movement, stored as its own row: from a TBB pool into an Envelope, between two Envelopes or back to the pool (a null Envelope id is the pool), with `source` user \| card_auto \| rollover \| template \| agent; cross-currency allowed with an FX snapshot shown as "converted" (D59, B22, [R14](https://github.com/nech-ai/nech/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md)). | "allocation" (Sankey sense), "funding" |
| **Envelope activity** | `envelope_activity` | Spend an Envelope consumed: `kind ∈ {standard, refund}` rows at effective-date rate, a refund netting against its matched purchase's Envelope (I16); pending counted by default per Space setting (D46, D60). | "spent" (column), "usage" |
| **Budget line** | derived per period from `envelope_assignments` × `envelope_activity` | One Envelope's row for one Budget period: assigned, activity, available, rollover. | "cap", "limit", "line" alone |
| **Goal** | `goals` | Target on an Envelope (monthly / by-date) or an Account-linked savings goal with ETA (D60). | "target" alone, "savings plan" |
| **Safe to spend** | `budgets_safe_to_spend` door | Derived from Envelopes in Base currency at report-date rate until the next income series (D30, D59). | "disposable", "left to spend" |

## Credit and loans

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Card terms** | `card_terms` | Per-bucket `interest_rate_quote {value, basis, kind, dp}` stored as the issuer prints it (`basis` monthly \| simple_annual \| effective_annual \| nominal_apr; a representative APR is shown beside the rate, never accrued), day count, rounding, statement rule, due days, minimum-payment rule, fees, promo periods and `allocation_rule`, whose UK default is highest_rate_first per CONC 6.7.4R (ADR 0016 D1, D4, [R10](https://github.com/nech-ai/nech/blob/research/credit-loan-semantics/docs/research/credit-loan-semantics.md)). | "credit agreement", "APR" alone |
| **Statement** | `card_statements` | One observed or projected billing cycle: `bucket_balances` purchase \| cash \| bt \| promo, minimum due, due date, paid, interest, `state_after`. | "bill", "invoice" |
| **Card state** | `card_statements.state_after` | transactor \| revolving; purchases are interest-free only when the card entered the cycle as transactor; revolving → transactor costs one trailing-interest cycle (I11). | "grace period flag", "in grace" |
| **Loan terms** | `loan_terms`, `loan_rate_periods`, `loan_schedule_rows` | Principal, `repayment_type` repayment \| interest_only \| income_contingent, rate periods, interest basis, term, overpayment mode, ERC rules, `interest_posting` lender \| synthetic. | "mortgage" (a `kind`), "amortisation table" |
| **Loan payment** | `transfers.kind = loan_payment` | Payment into a loan Account as a Transfer pair; interest recognised exactly once, lender-posted or Synthetic (I17). | "principal split", "repayment expense" |
| **Payoff plan** | `payoff_plans` | Simulation for `strategy` avalanche \| snowball \| custom with a monthly budget over per-bucket balances; income-contingent loans excluded by default (D48). | "debt plan", "snowball" alone |
| **Interest explainer** | `debts_interest_forecast` door | ADB × DPR per bucket from the nominal rate quote, in one sentence plus the forecast (B22b). | "APR calculator" |

## Investments

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Security** | `securities`, `security_prices` | Global instrument (ticker, ISIN, FIGI, `price_currency`, exponent shift for GBX) with dated prices. | "asset", "stock" in code |
| **Trade** | `trades` | buy \| sell \| dividend \| dividend_reinvested \| contribution_external \| fee \| split \| transfer with `price_currency`, `fee_currency`. | "order", "transaction" (reserved) |
| **Holding** | `holdings_daily` | Position per Account, Security and day: qty, price, value, `base_value_minor`, rate. | "position", "snapshot" |
| **Lot** | `lots` | FIFO / specific-ID cost-basis unit; unused under Section 104. | "tax lot" |
| **Pool** | derived (`investments.recompute_pools`) | UK Section 104 pool: a pure function over the full trade history, never stored incrementally (D31). | "average cost table" |
| **External flow** | `external_flows` | contribution \| withdrawal \| employer \| tax_relief into or out of an investment Account; splits TWR sub-periods. | "deposit" |
| **Return** | `investments_performance` door | Daily TWR from Holdings (Modified Dietz only as missing-price fallback) + MWR (XIRR); attribution contributions / market / dividends / FX (D31). | "performance" alone, "gain" |

## Trips

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Trip** | `trips`, `trip_transactions` | Sessionised run of away-from-home spend (≤3-day gaps): countries, dates, total, FX fees or "not available" (D33). | "journey", "holiday" |
| **Country source** | `transactions.country_code`, `country_source`, `country_confidence` | Precedence Provider location → Merchant → Original currency ≠ Account currency → MCC (D33). | "geo" alone |
| **Trips map** | `/trips` | Google Maps in 2D (`@vis.gl/react-google-maps`) choropleth of spend per country over clustered Merchant points (D33); no globe, which is out of scope ([R7](https://github.com/nech-ai/nech/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)). | "MapLibre", "world view" |

## Inbox and documents

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Inbox item** | `inbox_items` | Received email or upload (`type` receipt \| invoice \| statement \| other) with extracted fields, line items, `due_date` and match status. | "document", "invoice" alone, "mail" |
| **Inbox address** | `spaces.inbox_slug` (+ `inbox_slug_rotated_at`) | Random, rotatable `{slug}@inbox.nech.ai` receiving address (D57). | "forwarding email", "mailbox" |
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
| **Scope** | `scopes` (`transactions.read`, …, `merchants.admin`) | Permission token on API keys and OAuth tokens; `merchants.admin` non-grantable to third parties (D38). | "permission", "role" |
| **API key** | `private.api_keys` (`nech_pat_…`) | Long-lived bearer for CLI and agents with Scopes and `disabled_tools`. | "token" alone, "secret" |
| **OAuth token** | `private.oauth_tokens` (`nech_at_…`) | Connector token from the OAuth 2.1 AS (PKCE S256, DCR now, CIMD + RFC 8707 `resource` at W5) (D56, D67). | "session" (reserved), "access key" |
| **MCP tool** | `packages/mcp` descriptors (`transactions_list`, …) | SDK-agnostic JSON descriptor emitted by the registry and registered per request on the stateless SDK v2 server (`createMcpHandler` in Hono, D67), filtered by Scope, annotated READ / WRITE / DESTRUCTIVE (Confirm token). | "function", "action" |
| **MCP resource / prompt** | `nech://…` / `monthly_review`, … | Read-only context URIs and canned workflows served by the same server. | "template" |
| **MCP App** | `ui://nech/{sankey,calendar,trip-map,payoff-plan,receipt-preview}` | Interactive view returned to an MCP client through MCP Apps (ext-apps 2.x, B33). | "widget" (home), "embed" |
| **Confirm token** | `mcp.confirm` | Second-step token every DESTRUCTIVE Door requires (I13). | "are you sure" |
| **CLI** | `@nech/cli`, binary `nech` | Commands generated from OpenAPI operationIds; `--json \| --table \| --agent`; DCR + PKCE loopback login or `--token-stdin` (D57). | "script", "terminal app" |
| **Assistant** | chat over MCP in-process (`chats`, `messages`, `tool_calls`) | In-app AI on the chat-first home acting only through Doors; Sonnet-class via AI Gateway; never invents FX, confirms merges and deletes (D32, D36). | "bot", "copilot", "agent" in UI copy |
| **Widget** | chat-first home cards | Net worth, Sankey mini, upcoming bills, cash flow around the Assistant input (D32, G2). | "tile", "card" in code |

## Notifications and audit

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Activity** | `activities` (`band` notify \| audit) | Event log: the notify band is user-facing, the audit band is history with `undo`; every Door mutation emits ≥1 audit row (I13). | "notification" (a band), "log", "event" alone |
| **Undo** | `activities.undo` | Inverse payload on an audit Activity; the undo trail for merges, imports and Rule runs (D65). | "revert", "rollback" |
| **Notification setting** | `notification_settings` | Per-type channel and default from the matrix (G4). | "preferences" |
| **Outbound webhook** | `webhook_endpoints`, `webhook_deliveries` | A URL a Space registers to receive its own events, signed, with a delivery log (B33). | "callback" (Provider sense), "endpoint" |
| **Realtime** | Broadcast-from-DB (`NN_realtime.sql`) | Private per-Space topics via `realtime.broadcast_changes()`; never Postgres Changes (D46). | "live query", "subscription" |

## Programme

| Term | Identifier | Meaning | Aliases to avoid |
|---|---|---|---|
| **Wave** | `W0`–`W5` | Calendar band of Blocks: W0 Spine, W1 Ledger + CSV, W2 Flows, W3 Rhythm, W4 Depth, W5 Launch. | "phase", "sprint" |
| **Lane** | `A \| B \| C` + spine; stacks `a \| b \| c \| ops` | Ownership axis: reserved schema file ranges, router ranges, migration minute decades, per-worktree Supabase stack (D39, D63). | "track", "stream" |
| **Spine** | spine PRs | Shared-file work (registry, gates, base schema) merged ahead of lane work (D39). | "core", "platform" (a context) |
| **Milestone** | `M0`–`M6` | Demo on production with the owner's data at a Wave exit; M4 = "owner uses daily" (W3, mid-December 2026); M6 = launch (D53). | "release", "version" |
| **Block** | `B01`–`B34`, `B22b` = GitHub milestone + `docs/product/blocks/B<nn>.md` | Scoped unit of 3–8 Sessions with At-a-glance, Goal, Contracts, S1..Sn, session log (D7). | "epic", "feature" |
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
| **Never-build list** | `tooling/never-build.txt` + `tooling/never-build.test.ts` (leg `never-build`) | The shapes Nech does not build, each with its reason (ADR 0002): multi-user Spaces with invites and act-as, a BullMQ / Redis worker, B2B invoicing / CRM / time tracking / accounting exports, desktop and bot integrations, Teller / EnableBanking / GoCardless, Postmark inbound, OpenAI / Gemini / Mistral SDKs, `numeric(10,2)` money, Postgres-Changes realtime, `next/image` logos, `standalone` image loaders, Railway; a standalone test in B01/S2, folded into `docs:check` by B03/S1 (D70). | "blocklist", "deny list" |
| **Never-name list** | `tooling/never-name.sha256` + `tooling/never-name.test.ts` (leg `never-name`) | Tokens of codebases the docs must not name (DZ-72), held as one SHA-256 per line; the owner adds a hash, never a word. The test hashes every lowercased token of every git-tracked text file and prints `file:line` and the hash's first 8 hex characters for a hit, never the word (ADR 0001 D2); a standalone test in B01/S2, folded into `docs:check` by B03/S1. | "banned names", "name blocklist" |
| **Licence allowlist** | `tooling/licenses.ts` + `tooling/licenses.test.ts` (leg `licenses`) | The dependency licences Nech accepts — MIT, Apache-2.0, BSD-2/3, ISC, 0BSD, OFL-1.1 for fonts, MPL-2.0 file-level only, CC0 / Unlicense; any other licence in the lockfile reds the gate unless an owner-approved exception row in `tooling/licenses.ts` names it, and the GPL family, SSPL and BUSL are never excepted, so copyleft never enters (ADR 0001 D4); tool-generated permissive source vendored into the tree — the shadcn/ui components in `packages/ui` — is a `VENDORED` row judged by the same allowlist and listed in `NOTICE.md` §2.1 (ADR 0001 D2); a standalone test in B01/S2, folded into `docs:check` by B03/S1 (D71). | "licence scan", "compliance check" |

## Forbidden words (`docs:check` grep)

Rules: the gate scans prose only (fenced code and backticked spans are skipped), case-insensitively unless marked; scope `ui` = copy in `apps/dashboard`, `apps/website`, `apps/docs`, `packages/ui`, `packages/email`, `packages/cli`; `docs` = `docs/**`, `AGENTS.md`, `REVIEW.md`, `README.md` and `.github/*.md`; `all` = both. A row qualified "(as …)" refuses the word only in that sense; the gate flags each hit for the author to rephrase or code-span. Exempt everywhere: this section, the "Aliases to avoid" column above, `NOTICE.md`, ADR 0001 and ADR 0002 (the never-build list names what it refuses). The "Aliases to avoid" column is advisory; only the rows below are refused.

| Forbidden | Write instead | Scope |
|---|---|---|
| `team`, `teams`, `team_id` | Space, `spaces`, `space_id` | all (ADR 0004 names the old words in backticks) |
| `workspace`, `organisation`, `household` (as the tenant) | Space | all |
| `member` (as the owner) | User | ui |
| `internal`, `internal transfer`, `excluded` (as a Transfer) | Transfer, `kind=transfer` | all (`internalProcedure`, `x-internal-key` are code spans) |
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
