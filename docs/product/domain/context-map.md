# Context map — the fourteen bounded contexts of Sumdoor

**What:** the fourteen bounded contexts Sumdoor is made of, which lane owns each in which wave, where its tables and code live (schema band, pure package, service, routers), the two ways contexts may talk to each other, and the import rules `tooling/boundaries.test.ts` enforces. **Why:** three concurrent agent sessions plus a spine (D39, D53) build against one ledger. Boundaries let them merge without stepping on each other, and they keep the model honest: Insights never reads Provider tables, Budgets never recomputes FX, Trips never decides a Merchant. **How:** every ADR, block brief and PR names its context. A cross-context arrow is an integration event ([`events.md`](./events.md)) or a published read contract, never a table join or a cross-context SQL trigger. This file is the authority for **which lane owns which context**. [`../programme.md`](../programme.md) §3 is the authority for the **numbers**: schema bands, router ranges, minute decades and ports. `tooling/boundaries.test.ts` (B03) enforces §5, and the lane-ranges leg of `docs:check` reads the bands.

Entities per context: [`model.md`](./model.md) §2. Door ladder and jobs: ADR 0005, ADR 0006, ADR 0009. Schema files: `packages/supabase/supabase/schemas/NN_*.sql` (D22, ADR 0003).

## 1. The contexts

| Context | What it answers | Aggregate roots → invariants that must hold | Lane (wave) | `NN_` band | Pure package | Blocks |
|---|---|---|---|---|---|---|
| **Access** (identity & tenancy) | who is signed in, which Space, in which market | User → one Space, locale/tz/formats (D16). Space → `base_currency` switchable only by `ledger.recompute_base` (D35); `inbox_slug` rotatable. The Space's `home_country` and `base_currency` are set at onboarding; `users.onboarded_at` gates the dashboard redirect and every Space mutation (409 `onboarding_incomplete`) until both are set (DZ-77). Plan → entitlement set written only by the billing service and the superadmin door; Stripe references in `private.billing_customers`, display state in `space_billing` (DZ-79, ADR 0020). Stored field → has a documented purpose or is not collected; a User's identity is the verified email in Supabase Auth, and no date of birth or citizenship is held; the only name is the optional `full_name` the User types in Settings for greetings, never copied from OAuth or sent to a Provider (`model.md` R12, D68, DZ-81). | spine (W0); B31 cascade in C (W4); billing on the spine with B34 (W5) | `00–09` (`03_users`, `04_spaces`, `07_private_credentials`) · `90` (`90_billing`, B34) | `packages/permissions` (Scopes, portal-only list, flags) | B02, B04, B05, B06, B31, B34 |
| **Platform** (superadmin) | Sumdoor's operational authority over globals | Platform Admin → `private.platform_admin`, `governance\|support`, never self-grantable, AAL2, no act-as (D34). Platform audit → tee on every superadmin write (D38). `countries` → global reference table, migration-written (DZ-77). `currencies`, `country_profiles`, `account_kind_labels`, `account_wrappers`, `tax_rules`, `credit_market_rules`, `student_loan_plans` → global, system-written, effective-dated where the market fact changes by date (R8; ADR 0012 D7, D8; ADR 0016 D9). `provider_routes` → global; a market's `enabled` flag is flipped only through the superadmin door (`provider_routes_set`) after its market review, at most one enabled route per country (D69, DZ-78). `private.platform_settings` (Salt Edge clock dates and written Test extension, Test Connection counter, `saltedge.test_access`) → written only through the superadmin door and published to Connections as read contract `providerAccess(provider)` over `private.provider_access` (DZ-82, DZ-84). Approves, updates, merges, retires and takes down Merchants (I9, DZ-75, ADR 0018). | spine (W0); admin plane with B18 in C (W2) | `00–09` (`02_currencies`, `06_private_platform`); `country_profiles`, `account_wrappers`, `tax_rules` in `30–32` (B10); `credit_market_rules`, `student_loan_plans` in `55–59` (B26) | — | B02 (`platform_settings`; rows written from B16), B10 (market seeds), B18 (admin plane), B26 (credit-market seeds), B32 |
| **Connections** | which banks are linked, with what Consent, synced to where | Connection → status machine, `supersedes_connection_id`, cursor, `next_refresh_possible_at`, `provider_status` Test clock (D50) and Test access (DZ-84): before the Live cut-over a route that is not enabled serves only the Space named in `private.platform_settings` `saltedge.test_access`, read through Platform's read contract `providerAccess`. Consent → expiry drives reconnect. Sync run → one status surface. Provider webhook → raw, idempotent (D65). Institution → global catalogue. Provider route → country → Provider, `consent_kind`, per-market `enabled` flag (at most one per country) and market-review reference; a connect flow for a country with no route usable by the caller's Space is refused (I21, D69). Salt Edge customer → one per Space in `private.saltedge_customers` (`customer_id`, `eula_accepted_at`), created after the email is verified and the EULA is accepted on the first Salt Edge connect, deleted with the Space (D68). | C (W5: interface + Plaid, DZ-99) → B (W5) | `20–24` (`provider_routes` with B13; `saltedge_customers` in B02's `07_private_credentials`) | `packages/banking` (facade + adapters; the only home of the Provider words `item` / `requisition`) | B13, B16, B17, B32 |
| **Ledger** | what money moved, in which currency, worth what in base | Account → one currency, stable identity (I12, R11), `history_complete_from`. Transaction → minor units + FX snapshot at `effective_date` (R1, R6), `kind`, `locked_fields` (I5), never hard-deleted (R7). Transfer → paired legs, derived spread (I2); Transfer suggestion → reject memory. Duplicate candidate / Reconciliation → soft merge (I14, I20). Import batch → undo per I19. Daily balance → `flows_factor`, reverse derivation (I7). FX rate → dated, blocks when missing (I10). | A (W1–W2, incl. `import_batches` with B07); Import presets in B (W1), FX in C (W1; `fx_rates` created by the spine in W0), Reconciliation and multi-account app migration in B (W3), OFX/QIF in C (W4, DZ-104) | `10–17` core · `18–19` import · `25–29` FX · `45–49` reconciliation | `packages/ledger` (money, fingerprint, transfer scorer, flow-type derivation, balances, relink merge), `packages/matching` (duplicate detection in B21), `packages/import` | B07, B08, B09, B11, B12, B14, B21, B31b, B31 |
| **Enrichment** | what this row is called, who it was paid to, which Category | Merchant → global, approved only by Platform Admins (I9); aliases scoped `global\|space`; promoted only by Platform Admin approval of a submission or a ≥3-Space Promotion candidate (DZ-75, ADR 0018); submissions reviewed by door (D38). Category → country-tagged seeds + Space edits; `flow_type_default` outflows only (R4). Rule → preview + backfill, respects locks (I5), runs recorded. | B (W1: Categories) · C (W2: Merchants) · A (W2: Rules with B14) | `30–34` (Categories, mappings, country seeds `30–32`; Rules `33–34`) · `35–39` Merchants | `packages/merchants` (normaliser, resolution chain, NSI seed), `packages/categories` | B10, B14 (Rules), B18, B32 (alias promotion, NSI) |
| **Recurring & Calendar** | what comes back, when, for how much | Recurring series → grouped by Merchant or name key and amount cluster, or by target Account for monthly obligations (DZ-104). The paying Account remains an attribute; `early_detection → mature → tombstoned` (I8); events, never "cancelled"; a suggestion until the User confirms it, unless the Space's `recurring.detection = auto` admits it at `mature`. Recurring rejection → a dismissed suggestion is never re-proposed (I8). Bill occurrence → union of calendar series, invoice, card due, loan day, manual. | A (W3) | `40–44` | `packages/recurring` (detector, calendar projection) | B20 |
| **Budgets & Goals** | what is assigned, what is left, what is safe to spend | Budget → one per calendar month for every pool, zero-based (D30, ADR 0017). TBB pool → one per currency (D59). Budget Account → which Accounts back a pool, with opening. Envelope → currency fixed (D54), `available = assigned − activity + rollover`, activity scope per I16, pending counted by setting (D60). Card payment Envelope → one per card, funded on read. Conversion due → per currency pair. Month close → cash-first. I22 holds per currency (ADR 0017). Goal → target with ETA (D60). | B (W3) | `50–54` | — (Envelope maths in `packages/ledger/money`; own package only if W4 needs it) | B22 |
| **Credit & Loans** | what debt costs and how to pay it down | Card terms → `interest_rate_quote`, buckets, `allocation_rule`. Statement → observation-first, state machine (I11). Loan terms → repayment type, ERC, `interest_posting` (I17). Payoff plan → per-bucket simulation. | A (W3 Debts-lite, W4 full) | `55–59` | `packages/finance-math` (amortisation, card state machine, ADB × DPR, payoff simulation) | B22b, B26 |
| **Investments** | what is held, what it cost, how it grew | Security → one listing, global or Space-private, `price_currency` + exponent shift. Trade → kinds incl. external contributions, reinvested dividends and `cost_adjustment`. Holding (daily) → base value + rate. Pool → Section 104 or average, Lots for FIFO/specific-ID, all derived from the full history (DZ-80, ADR 0021). Cost-basis rule → data per country. Price source → licence-gated. Space-private Securities and prices → beside the global catalogue. Disposal → derived. External flow → never market gain. | A (W4) | `75–79` | `packages/finance-math` (daily TWR, XIRR, Dietz fallback, Section 104, cost basis) | B27 |
| **Trips** | where the money was spent away from home | Trip → ≤3-day gap sessionisation, countries, FX fees nullable ("not available"). Country precedence Provider location → Merchant → `original_currency` → MCC (D33). Remembered place → opt-in, Space-scoped, never promoted to the global directory; feeds the Merchant step for manual and cash Transactions (R11). | B (W4) | `80–84` | `packages/geo` (country precedence, segmentation, the country → Google place-ID map for the `COUNTRY` boundaries layer, and a Natural Earth 50m alias keyed on `ISO_A2_EH` for the Data-layer fallback that B28/S5's spike may still choose; R7) | B28 |
| **Inbox & Documents** | which receipts and invoices arrived, and which Transaction they belong to | Inbox item → status machine, unique `(space_id, file_paths[1])`, indexed `message_id` shared by files from one email, SPF/DKIM stored, `due_date` → calendar. Match suggestion → per-signal scores, confirm / decline / unmatch, auto-match off until calibrated. Connections deduplicates deliveries by `resend:<message_id>`. Ledger links an Attachment on confirmation. | C (W2) | `65–69` | `packages/documents` (extraction cascade, Claude first), `packages/inbox` (receipt and invoice scorer, `bun run eval:inbox`) | B19 |
| **Insights** | where did the money go, what is it worth, what changed | Sankey → allocation view, balanced (I3, I3b). Rollup → idempotent per batch (I15). Net worth → report-date rate, decomposition. Insight → digest content (fog). Reports are read models only, never a write model. | A (W2: reports) · C (W3: net worth) · B (W4: digest) | `60–64` (rollups, insights `60–61`; net-worth history `62–64`) | `packages/insights` (digest; W4) | B15, B23, B29 |
| **Agentic** | how agents and the owner's own tools reach every capability | Door → one annotated procedure → tRPC + REST + MCP + CLI, or recorded portal-only (D21, ADR 0006). Scope → `<area>.{read,write}` + `merchants.admin` non-grantable. API key / OAuth token → `private`, `resource` audience, `disabled_tools`. Chat → the Assistant acts only through Doors (D32). Outbound webhook → `webhook_endpoints` (W5). | spine (W0: registry) · C (W3, W5) | `70–74` (chats `70–72`, outbound webhooks `73–74`); keys and OAuth in `07_private_credentials` (B02) | `packages/mcp` (seam, descriptor loader, guard), `packages/cli`, `packages/permissions` | B05, B24, B25, B33 |
| **Notifications & Audit** | what happened, who is told, what can be undone | Activity → `band notify\|audit`, `priority`, `actor_kind user\|agent\|platform\|system`, `door`, `undo`; audit band append-only (I13). Notification matrix → data (`NOTIFICATION_DEFINITIONS`, DZ-76, ADR 0019). Notification setting → sparse cells, no row = the type's default. Notification delivery → outbox, dedup by key, combine leaders, quiet hours, send-time relevance. Push device. | A (W1: `activities` with B07) · B (W2: core with B16b, DZ-99) · B (W4: settings page, digest, push) | `85–89` (`85` activities, `86` undo receipts, `87` settings, `88` deliveries, `89` available for push devices) | `packages/notifications`, `packages/email` | B07, B16b, B29 |

Spine files `00–09` are B02's: `00_extensions`, `01_schemas_roles`, `02_currencies`, `03_users`, `04_spaces`, `05_private_helpers`, `06_private_platform`, `07_private_credentials`, `08_functions` (`util.slugify`, `util.generate_inbox`, `util.generate_inbox_fts`, `util.set_updated_at`), `09_realtime`. Storage buckets and reference data are hand-written migrations. `90–99` are reserved for spine amendments and launch (`90_billing.sql`, B34, DZ-79). Two surfaces sit outside the fourteen contexts: `apps/website` and `apps/docs` (B30) consume published read contracts only, and portability (B31) spans Access (export and delete cascade) and Ledger (OFX/QIF). Ledger owns multi-account app migration from MoneyWiz, YNAB, Monarch and Lunch Money in B31b (DZ-104).

## 2. Shared kernel (spine)

| Path | Holds |
|---|---|
| `packages/db/src/vocabularies.ts` | kinds, flow types, statuses, cadences, Account kinds, Scopes, activity types |
| `packages/ledger/src/money` | `minorUnits()`, `allocate()`, `roundHalfEven()`, `currencies` reads |
| `packages/jobs` | task ids, zod payloads, typed `triggerTask` |
| `packages/permissions` | Scopes, aliases, portal-only list, flags, the `Read<T>` discriminant ([`../module-map.md`](../module-map.md) §1) |
| `packages/cache` | LRU interface |
| `packages/llm` (`@sumdoor/llm`) | the model seam (DS-179, ADR 0022 D7). The root export holds `ExtractionProvider`, `fakeProvider` with `goldenSchema`, and `gatewayOptions()`. It is pure and imports `zod` only. `@sumdoor/llm/gateway` is the one module that imports `@ai-sdk/gateway`. It builds the provider and the model handle of a role from a key and a map of role to model id |
| `08_functions.sql`, `05_private_helpers.sql` | base SQL functions and RLS helpers |
| generic integrity triggers | `freeze_columns`, `append_only`, `same_space_lineage` |
| `packages/ui` | the kit, tokens and gates of [`../design-system.md`](../design-system.md) |
| `packages/i18n` | ICU copy catalogues (`messages/<tag>/<namespace>.json`), the `locales.json` manifest and the append-only `src/namespaces.ts` with lane sections; pure, depends on `use-intl` only (DZ-86, ADR 0023 D1–D2). A context's namespace file belongs to its owning lane; the shared namespaces `ui`, `status`, `common` and `push` are split into one file per lane |

Changing the shared kernel is a spine PR, merged first; lanes then merge `main` in, never rebase (`REVIEW.md` §6). One exception: an append inside the lane's own block-comment section of an append-only file (`vocabularies.ts`, `SCOPES`, `ROUTED_TASKS`, the notification registry, the nav manifest, `packages/i18n/src/namespaces.ts`, e2e fixtures — programme §3 rule 5), and a lane's own copy catalogue files in `packages/i18n/messages`, are lane-owned and ride the lane PR. A context adds a UI component under its own folder and never edits a primitive without a design-system gate run.

## 3. Relationships (every arrow is an event or a read contract, never a foreign table read)

```mermaid
flowchart LR
  Access -->|RLS + persona helpers + country profile| ALL[(every context)]
  Platform -->|superAdminProcedure + audit tee| Globals[merchants · institutions · provider routes · securities · fx · currencies · country profiles · market seeds · cost-basis rules · price sources]
  Access -->|space.erasure_started · space.plan_changed| Connections
  Access -->|space.erasure_started| Inbox
  Connections -->|sync.completed · connection.relinked| Ledger
  Ledger -->|transaction.posted · transaction.updated| Enrichment & Recurring & Budgets & Insights & Inbox & Trips
  Enrichment -->|transaction.enriched| Recurring & Trips & Insights
  Ledger -->|transfer.linked| Credit[Credit & Loans] & Insights & Budgets
  Ledger -->|read contracts budgetRows · balanceOn| Budgets
  Credit -->|statement.closed · loan payment days| Recurring
  Inbox -->|receipt.match_confirmed · receipt.extracted| Ledger & Recurring
  Recurring -->|bill.due_soon · series events| Notifications[Notifications & Audit]
  Investments -->|holdings.valued| Insights
  Insights -->|read models reports.*| Agentic
  ALL -->|typed activities after commit| Notifications
  Agentic -.->|Doors: tRPC · REST · MCP · CLI| ALL
```

| Arrow | Rule |
|---|---|
| **Access → everything** | every context conforms to Access: `private.space_ids_for_user()`, the procedure ladder (`public → private → space (RLS tx) → rowScoped → privileged → internal → superAdmin`, ADR 0009) and `country_profiles` are the published language; nobody re-derives who may see what, or which tax year applies |
| **Access → Connections · Inbox & Documents** | `space.erasure_started` (DZ-81, ADR 0022): Connections removes each Connection and the Salt Edge customer at its Provider, and Inbox & Documents deletes the Space's Vault objects through its own consumer. `space.plan_changed` (DZ-79, ADR 0020): Connections reads the Plan only through Access's read contract `planAllows(spaceId, feature)`, never `spaces.plan` |
| **Platform ⇢ globals** | only through `superAdminProcedure(capability)` with the `platform_audit` tee. Widening an RLS policy with an admin clause for writes is forbidden. Spaces write proposals (`merchant_submissions`, overrides) and their own Space-scoped aliases, never globals; Platform reads Space aliases only as aggregates through `private.merchant_alias_candidates()` (I9b, ADR 0018) |
| **Connections → Ledger** | `sync.completed` carries ids and cursors only. The upsert runs in the API service (`services/ledger`), never in Trigger. Ledger owns `accounts`; Connections owns their identity tuple through `getAccounts` |
| **Ledger → the fan-out** | post-upsert order is fixed: enrich → transfers → duplicates → recurring → inbox.match → rollup → broadcast. Each step consumes `transaction.posted` and is idempotent on `sync_run_id` / `import_batch_id` |
| **Enrichment → Recurring / Trips / Insights** | the Merchant and `country_code` on a row are Enrichment's answer. Recurring keys on them, Trips reads them, and nobody re-resolves a descriptor |
| **Ledger → Credit & Loans** | a `cc_payment` / `loan_payment` Transfer is the only way a payment reaches a Statement or a schedule; Credit never scans checking rows |
| **Ledger → Budgets** | Budgets reads Ledger rows and balances only through the read contracts `budgetRows` and `balanceOn`, never by joining tables (ADR 0017) |
| **Inbox → Ledger / Recurring** | proposals, never silent writes. A confirmed match writes an Attachment and an Activity; an invoice `due_date` creates a `bill_occurrences(source = invoice)` row until matched; `inbox_create_transaction` is a Door, not a trigger |
| **Insights ← everything** | read models (`reports.*`) are derived on read from Ledger / Enrichment / Recurring / Investments rows until the materialisation threshold (I15). Insights never writes a producer's table |
| **Agentic ⇢ every context** | one annotated procedure serves all four Doors. MCP tools are SDK-agnostic descriptors emitted by the registry (ADR 0011); the Assistant and the CLI never bypass a Door |
| **Notifications & Audit ← everything** | every command emits ≥1 typed Activity through the handler registry after commit. The audit band and a Transaction's own `superseded_by_id` / `merged_into_id` chain are the only history planes; `undo` is executed by the producing context's handler |

## 4. Layering inside a context (ADR 0006, ADR 0009)

```
packages/<context>                               pure domain: types, invariants, calculators, scorers — no I/O, goldens beside
apps/api/src/services/<context>/                 application services: RLS transactions, events, job handler bodies, read-contracts.ts, events.ts
apps/api/src/trpc/routers/<context>.ts           thin doors: .meta({rest, mcp, scope, confirm}), zod, call the service
apps/jobs/src/<context>.ts                       thin Trigger schemaTask wrappers → the service body (inline fallback in tests)
apps/dashboard/src/app/[locale]/(app)/(sidebar)/<route>/   UI; data through tRPC and supabase-js (user JWT) only
```

REST `/v1`, OpenAPI, MCP descriptors and CLI commands are generated from the routers by the registry, the only OpenAPI generator (ADR 0006). Router ownership by lane is [`../programme.md`](../programme.md) §3 rule 4.

## 5. Boundary rules (`tooling/boundaries.test.ts`, B03)

`active` rules fail the build from B03. A `pending` rule is printed as pending until the layer it guards exists, then switched on by the block named.

The privacy sweep (`access.privacy_sweep` → `access.retention_apply {table}`, DZ-81, ADR 0022) applies each table's declared retention clause through the `private.retention_*` functions. It is a platform mechanism, like a foreign-key cascade, not a call into another context's service, so it breaks no rule below. Vault deletion stays with Inbox & Documents, through its `space.erasure_started` consumer.

| Rule id | Statement | Mechanism | Status |
|---|---|---|---|
| `packages-never-import-apps` | no `packages/**` file imports from `apps/**` | import graph | active · B03 |
| `api-never-imports-apps` | `apps/api` never imports `apps/jobs` or `apps/dashboard`; both import `packages/jobs` for task ids | import graph | active · B03 |
| `dashboard-never-imports-db` | `apps/dashboard` never imports `pg`, `postgres`, `drizzle-orm` or `@sumdoor/db` | import graph + env-inventory (no Postgres URL on Vercel) | active · B03 |
| `provider-vocabulary-stays-in-adapters` | the Provider words `item`, `Item`, `requisition` and Provider SDK types appear only under `packages/banking/src/providers/**` | grep + `docs:check` forbidden words | active · B03 |
| `shared-kernel-is-spine` | an append inside the lane's own block-comment section of a §2 file, and an edit to the lane's own copy catalogue files in `packages/i18n/messages` (§2, programme §3 rule 5), are lane-owned and ride the lane PR; any other edit to a §2 path carries the `spine` PR marker and merges first | `docs:check` + `safe-merge.sh`: every diff hunk in a §2 file of a lane PR must either sit between that lane's section markers (`/* ── lane <x> ── */` … the next marker), add lines only, and keep the existing order, or sit in one of that lane's own copy catalogue files, which carry no section markers (ADR 0023 D2); any other hunk, including a deletion outside the lane's own catalogue files or a hunk in another lane's catalogue file, needs a spine PR | active · B03 |
| `ui-never-imports-services` | `apps/dashboard` imports `@sumdoor/trpc` types, `@sumdoor/ui`, `@sumdoor/i18n` (DZ-86, ADR 0023 D1) and `@sumdoor/supabase/client` only: never a service or a Provider adapter | import graph | pending → B06 |
| `jobs-wrap-services-only` | `apps/jobs/**` imports `apps/api/src/services/**` or calls `internalProcedure`; never a router, never `packages/db` directly | import graph | pending → B04 |
| `routers-are-thin` | a router file imports only zod, the registry meta helpers and its own context's service; no SQL, no business logic | import graph + line-count heuristic | pending → B05 |
| `descriptors-from-registry-only` | `packages/mcp` and `packages/cli` consume the registry's emitted JSON; no hand-written tool or command definitions | import graph + snapshot | pending → B05 |
| `private-schema-only-privileged` | `private.*` is reached only from `privilegedProcedure` / `superAdminProcedure` services and SECURITY DEFINER functions; `sumdoor_jobs` never selects it directly | grep + pgTAP grants (B02) | pending → B05 |
| `cross-context-via-contracts-only` | A service can import another context through its `read-contracts.ts` or `events.ts`. Access also publishes `write-contracts.ts` for Inbox rotation (ADR 0031). This rule covers service modules, database tables and query modules. Each context can import `services/emission.ts`. That file can import only the `events.ts` of a mapped context (DS-284, DS-206). | The gate checks imports in `apps/api/src/services/**` against the owners of the service directories and database exports. See the scope below. | active · B07 |
| `money-through-minor-units` | no `numeric(10,2)`, `parseFloat` or `Number(amount)` on money columns; `minorUnits()` is the only mapping | grep over `packages/db/src/schema` + schema-drift | active · B07 |
| `events-are-catalogued` | every `emit('<x>.<y>')` string has a row in [`events.md`](./events.md) and an activity type in `vocabularies.ts` | `docs:check` | active · B07 |
| `globals-written-by-platform-or-jobs` | writes to `merchants*`, `institutions`, `provider_routes`, `securities` and `security_prices` where `space_id is null`, `cost_basis_rules`, `price_sources`, `fx_rates`, `currencies`, `countries`, `country_profiles`, `account_kind_labels`, `account_wrappers`, `tax_rules`, `credit_market_rules`, `student_loan_plans`, `import_presets`, global `categories` and `category_mappings` live only in `services/platform/**` or a job body (`model.md` R8) | grep over the TypeScript under `apps/*/src` and `packages/*/src`, tests left out; a job body is a file under `services/<context>/jobs/`, and it writes only the globals `fx_rates`, `institutions` and `security_prices` (ADR 0005 D3); any other write to a table that also holds Space rows must name the Space (DS-251) | active · B10 |
| `pure-packages-have-no-io` | `packages/{ledger,import,finance-math,recurring,matching,merchants,documents,inbox,geo,notifications}` never import `@sumdoor/db` clients, `@sumdoor/supabase`, `fetch` wrappers or Provider SDKs | import graph | active for `packages/ledger` · B07, `packages/import` · B11, `packages/matching` · P8, `packages/notifications` · B16b, `packages/merchants` · B18, `packages/documents` · B19, `packages/inbox` · B19, `packages/recurring` · B20. B22b and B28 remain open. |

### Scope of the import rule

The gate examines services, job bodies and test helpers. It skips test files and the dispatcher in `services/jobs` (ADR 0005 D1).

The rule covers imports of types and values, exports from another module, `require` and dynamic imports.
The gate follows aliases, as in `const { spaces: local } = db`. A computed path or a namespace that hides the export fails the check.
The gate checks imports from `@sumdoor/db`, its subpaths and relative paths into `packages/db`. It does not parse SQL.

Each table in `packages/db/src/schema` and each module in `packages/db/src/queries` needs an owner in `tooling/boundaries.test.ts`.
Each query export has the owner of its module. Ledger owns the queries in `space_base_currency` for the switch in §1 (B12).

All contexts can use the `Db` type in `queries/db` and read `currencies` (§2).
A global table still needs a read contract for other contexts unless §2 lists its reads.
Platform supplies country codes and market data. Enrichment supplies Categories and mappings. Other contexts must ask Ledger for FX rates.

Notifications reads the Space owner through `spaceOwnerId` in Access. Access reads the OAuth audit record through `hasClientAuthorisation` in Platform.
Both contracts use the transaction and role of the caller.

The route injects `storeProviderCallback` into Inbox. Inbox imports only the Connections read contract for recovery by email ID (DS-402).

Access owns `private.inbox_address_reservations` (ADR 0031).
Inbox reads the current address through `currentInboxAddress`.
It calls `rotateInboxAddress` in a service transaction and returns the result only after commit.

## 6. Lane reservations (D39, D63)

Contexts per lane are this file's; every number in the table is copied from [`../programme.md`](../programme.md) §3 (rules 3, 4, 7, 8). If the two disagree, programme.md wins and this table is corrected in the same PR.

| Lane | Contexts owned (wave) | Schema bands written | Routers | Minute decade | Stack · app ports / Supabase base |
|---|---|---|---|---|---|
| spine | Access, Platform, shared kernel, Doors registry (W0); billing (W5, B34); every later shared-file change | `00–09`, `25` (`fx_rates`, W0), `90–99` (`90_billing.sql`, B34; `91_privacy.sql`, a spine PR before B31/S2, DZ-81; `92_transactions_search.sql`, #520, DS-300; `93_database_privileges.sql`, #567, DS-310; `94_inbox_address_reservations.sql`, #392, DS-187) | `profile.* platform.* superadmin.* billing.* privacy.*` | `00–09` | `ops` · 3540–3543 / 57020 |
| A | Ledger (W1–W2), Insights reports (W2), Rules (W2), Recurring & Calendar (W3), Credit & Loans (W3–W4), Investments (W4) | `10–17`, `18` (`import_batches`), `33–34`, `40–44`, `55–59`, `60–61`, `75–79`, `85` (`activities`) | `accounts.* wallets.* transactions.* transfers.* rules.* reports.* recurring.* debts.* investments.*` | `10–19` | `a` · 3510–3513 / 56720 |
| B | Categories & Import (W1), Connections (W5, DZ-99), Reconciliation and app migration (W3, DZ-104), Budgets & Goals (W3), Trips (W4), Notifications & Audit (W2 core with B16b; W4) | `19` (`import_presets`), `20–24` (W5), `30–32`, `45–49`, `50–54`, `80–84`, `86–89` | `categories.* import.* connections.* sync.* duplicates.* reconcile.* budgets.* envelopes.* goals.* trips.* notifications.*` | `20–29` | `b` · 3520–3523 / 56820 |
| C | FX (W1), Connections interface + Plaid (W5, DZ-99), Merchants (W2), Inbox & Documents (W2), Insights net worth (W3), Agentic (W3, W5), website, docs and portability (W4) | `17` (B23/S2 Wrapper column only), `20–24` (W5 only), `26–29`, `35–39`, `62–64`, `65–69`, `70–74` | `fx.* providers.* merchants.* inbox.* documents.* networth.* chat.* keys.* oauth.* webhooks.* onboarding.*` | `30–39` | `c` · 3530–3533 / 56920 |

A migration is `packages/supabase/supabase/migrations/<YYYYMMDDHHMMSS>_<slug>.sql`. Its minute falls in the stack lane's decade, seconds are `00`, and it starts with a `-- stack lane: <key>` header. `migration-versions.test.ts` refuses a version outside the decade or a schema file outside its context's band. Pending-register fragments and id blocks (`docs/product/pending/`) are folded by `registers:fold` on the spine.

## 7. Change protocol

1. A new table goes into its context's band, with the context named in the file's header comment. It lives in the file of the block that creates it, and its owning context is the one whose language it speaks. Known crossings, sanctioned by programme.md §3 or by the ADR named:
   - `attachments` (`10–17`, Ledger) stays with Ledger. Inbox supplies the original through its read contract. The binding supplies Ledger’s link and unlink functions to Inbox (DS-369).
   - `bill_occurrences` (`40–44`, Recurring) is fed by Inbox invoices and Credit due dates.
   - `rules` (`33–34`, Enrichment band) lands with B14 in lane A.
   - `activities` (`85`, Notifications & Audit band) lands with B07 in lane A.
   - `notification_settings` and `notification_deliveries` (`87–88`, Notifications & Audit band) land with B16b/S1 in lane B (DZ-99); send-time relevance checks (`stillRelevant`) read Connections, Recurring and Ledger only through their read contracts (DZ-76).
   - `country_profiles` (`30–32`) is a Platform global seeded by B10 in lane B.
   - `account_wrappers` and `tax_rules` (`30–32`) are Platform globals seeded by B10 in lane B (ADR 0012 D7, D8).
   - `credit_market_rules` and `student_loan_plans` (`55–59`) are Platform globals in the Credit & Loans band, seeded by B26 in lane A (ADR 0016 D9).
   - `institutions` (`20–24`) is a Platform global in the Connections band.
   - `provider_routes` (`20–24`) is a Platform global in the Connections band: created by B13 (lane C) with Provider interface v2 and `apps/api/src/services/connections/second-market.test.ts`, seeded `GB → saltedge` by B16 (lane B), other markets enabled by B32 through `provider_routes_set` after their market review, in DZ-78's order (D69).
   - `import_batches` (`18`, Ledger — import band) lands with B07 in lane A, because `transactions.import_batch_id` needs it in W1's first block; B11 (lane B) adds `import_presets` in `19`.
   - `fx_rates` (`25`, Ledger — FX band) is created by the spine in W0 (B04/S3, migration at the `ops` minute decade) so `fx.daily` runs from M0; B12 (lane C) extends the band in `26–29`.
   - `private.platform_settings` (`06_private_platform`, spine) lands with B02; its rows are written from B16 through the superadmin door.
   - B23/S2 on lane C adds only `accounts.wrapper_code` in `17` (Ledger). It adds the foreign key in `62` after `31_markets.sql` defines `account_wrappers` (ADR 0012 D7). Ledger owns the Account write. Insights reads through the published contracts.
   - For B23, lane C extends the existing `reports.netWorth` and Account contracts in lane A's routers (programme §3 rule 4). Keep one report and one Home Widget registration.
2. A new cross-context need is first expressed as a read contract or an event in the upstream context's `read-contracts.ts` / `events.ts` and a row in [`events.md`](./events.md); only then is it consumed.
3. A new capability is a Door (`add-capability-all-doors` skill) or a recorded portal-only exception with a reason. `tooling/parity/doors.ts` refuses any other state.
4. A new vocabulary value (kind, flow type, status, cadence, Scope, task id) is appended inside the owning lane's section of `vocabularies.ts` (or `SCOPES`, `ROUTED_TASKS`) in the lane PR, with its `text + CHECK` in the owning context's band. Changing or removing an existing value, writing outside the lane's section, or changing an invariant is a spine PR that also updates this map.
5. A new context is an ADR that amends this file, allocates a band in programme.md §3 and a lane here, and adds its rows to `boundaries.test.ts`.

## Programme adoption contract

Proof adoption belongs to the spine procedure, outside the fourteen product contexts.
The `AdoptionEvidence` aggregate in `tooling/proof-adoption.ts` owns the candidate, proof-input identity, prerequisites, and preservation comparison.
It reads no product tables and publishes no product event or Door.
Its decision permits only fresh review admission.
It preserves the historical review ledger and every product-context boundary.
ADR 0026 records the proposed adoption procedure and its limits.
