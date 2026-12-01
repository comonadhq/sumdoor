# Module map — connection, plan and feature states; "not enabled ≠ 0"

**What:** the states a Connection, an Account's history, a provider feature, a Budget, the Space's plan, the Space itself and a feature flag can be in, the one discriminated read shape every door returns them in, and what each surface does when something is partial, not available or not enabled. **Why:** a personal-finance ledger lies most convincingly with a zero — a net worth that omits a bank whose consent expired, a Sankey over three of five accounts, a trip whose FX fees are "£0.00" because Plaid cards carry no `original_*`; one convention, written once, keeps "not enabled" from ever becoming 0 on the dashboard, the REST body, the MCP tool or the CLI table. **How:** `Read<T>` from `packages/permissions` on every read contract, the `connections.status` machine with `provider_status` beside it, `history_complete_from` per Account, a provider capability matrix the adapters prove with snapshot tests, `provider_routes` that enable a Market as data (D69), `spaces.plan` read only through `requirePlan` once `paid_plans` is on (DZ-79), flags through `flags/next` (wired in B04) evaluated once per request.

Contexts: [`domain/context-map.md`](./domain/context-map.md). Entities: [`domain/model.md`](./domain/model.md) §2. Rendering: [`design-system.md`](./design-system.md) §4.

## 1. The discriminant

```ts
type Read<T> =
  | { state: 'ready';         data: T }
  | { state: 'partial';       data: T; completeFrom?: string; reason: Reason; detail?: string }
  | { state: 'not_available'; reason: Reason; detail?: string }
  | { state: 'not_enabled';   reason: 'feature_flag_off' | 'plan_gated' | 'provider_unsupported' | 'market_not_open' }
  | { state: 'empty' };

type Reason =
  | 'history_shallow' | 'consent_expired' | 'needs_reauth' | 'sync_failed' | 'test_status_expired'
  | 'provider_unsupported' | 'no_original_amount' | 'missing_rate' | 'not_calibrated'
  | 'not_yet_detected' | 'needs_terms' | 'feature_flag_off' | 'plan_gated' | 'market_not_open'
  | 'deletion_pending' | 'onboarding_incomplete' | 'assistant_allowance';   // error-body reasons of the Space-state gates and the allowance (ADR 0006 D7)
```

| Rule | Detail |
|---|---|
| Every read contract that can be incomplete returns `Read<T>`; the shape is identical on tRPC, REST (`{state, data, reason}`), MCP (the tool result JSON) and the CLI (`--json`; `--table` prints the word in the value column) | `tooling/parity/doors.ts` snapshot |
| A `not_available` or `not_enabled` value is never coerced to 0, `null` or an empty array by a consumer; the UI renders the state word ([`design-system.md`](./design-system.md) §4) | type-level: `data` is absent on those variants |
| Aggregates carry the weakest state of their parts: a net worth over one `not_available` Account is `partial` with `detail: "2 of 5 accounts"`; a Sankey over a Space with one Account `needs_reauth` is `partial`; a Trip's `fx_fees_minor` null → that field is `not_available`, the Trip is `ready` | service tests per report |
| The door that reports state is never gated by that state (`connections_status`, `accounts_list`, `profile_get` are always `ready`) | parity test |
| `reason` is machine-readable and stable; `detail` is the sentence the UI shows and the assistant reads | `vocabularies.ts` |

## 2. Connection states (Connections context; B13, B16, B17)

`connections.status` is the stored machine; `provider_status` (`pending|test|live`) is the Salt Edge client status the Connection was created under (§5); the UI word is derived.

| `status` | Entered by | Leaves on | UI word · chip | Jobs | Reads |
|---|---|---|---|---|---|
| `active` | `connection.linked`, successful sync, reconnect | sync failure class, consent expiry, disconnect | "Connected" · `positive`; "Consent expiring" · `warning` when `consent_expires_at − now ≤ 14 d` | `bank.fanout_cron` schedules per `next_refresh_possible_at` | `ready` |
| `syncing` | `bank.sync_connection` start (`sync_runs` row open) | run finished | "Syncing…" · `info`, progress from `sync_runs.stats` over Broadcast | — | `updating` (client) |
| `needs_reauth` | provider error class `reauth` / `consent_status` callback / `sync.failed` ×2 | reconnect → new Connection with `supersedes_connection_id` | "Needs reconnecting" · `danger`; CTA Reconnect | fan-out skips; `platform.consent_watch` reminds | `partial` (`needs_reauth`) for every Account under it |
| `expired` | consent `expires_at` passed; Test access ended (`test_status_expired`: the Test end passed, the client status left `test`, or the Test-access record was deleted; the Connection is removed at Salt Edge and a later `destroy` callback keeps it `expired`) | reconnect, or a new Connection (`supersedes_connection_id`) once a route is usable | "Consent expired" / "Test access ended" · `danger` | skipped | `partial` (`consent_expired` / `test_status_expired`) |
| `disconnected` | `connections.disconnect` (confirm), Space deletion, provider `destroy` callback | never (a new Connection is a new row) | "Disconnected" · `neutral`; Accounts kept, `enabled = false` | `/item/remove` / `DELETE` issued | Accounts left out of live totals; history stays `ready` |

Derived on the connection-health page (`/settings/connections`, built in B16/S8): consent countdown read from `consents.expires_at`, never an assumed period (UK 90 d; EU up to 180 d, capped by the Institution's `max_consent_days`, [R2](https://github.com/comonadhq/sumdoor/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)), last synced pill, `next_refresh_possible_at` ("Refresh now" disabled until then), `error_class` sentence, Salt Edge Test countdown (§5). Manual and CSV Connections have `status = active` for ever and no countdown.

## 3. History completeness (Ledger; B08, B11, B17, B23)

| Rule | Detail |
|---|---|
| `accounts.history_complete_from` = the earliest date for which balances and Transactions are complete; set from `min(booked_date)` of the first Import batch, the earliest date the provider's first fetch actually returned (Salt Edge: 24 months requested, capped per Institution by `max_fetch_interval`, default 60 d; Plaid `days_requested = 730`, immutable per link), `opened_at` or the first valuation for manual Accounts | written by the upsert and never moved later, only earlier |
| Reverse derivation of `account_balances_daily` stops there; earlier dates are `not_available`, never 0 (I7) | `I7_balance_roll_forward` |
| Every time axis draws `--hatch` before the earliest `history_complete_from` of the Accounts in view and the report returns `partial` with `completeFrom` | charts §5 |
| Provider history is capped per Institution (Salt Edge `max_fetch_interval`, default 60 d; [R2](https://github.com/comonadhq/sumdoor/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) → the connect flow always sets `fetch_from_date` to the later of today − 24 months and today − the cap, and `history_complete_from` is what came back, never what was asked; `history_shallow` is the reason, with the Institution's cap in `detail`, when that is later than requested | adapter snapshot tests |
| CSV before bank: `sync_from_date` = max CSV `booked_date` + 1 d; the overlap, if any, is batch-merged (I18); `history_complete_from` stays at the CSV start | B11, B17 |
| Wording: "History before 3 Mar 2025 is incomplete — import a CSV to fill it" with the Import action inline | copy key `state.partial.history` |

## 4. Provider capability matrix (what each Provider can and cannot give; ADR 0008 D7)

`available` = persisted and proven by the adapter snapshot test; `hint` = ingested as a hint, never the sole source; `not_available` = the field renders the word; `varies` = pinned per R2 / R3 (fog). GoCardless has no column: [R1](https://github.com/comonadhq/sumdoor/blob/research/gocardless-availability/docs/research/gocardless-availability.md) found it closed to new sign-ups, so no adapter is built (ADR 0008 D6; never-build list, ADR 0002).

| Capability | Salt Edge | Plaid (sandbox W1; production env-gated W5, D47) | CSV / Import | Manual |
|---|---|---|---|---|
| Transactions, cursor sync (`added/modified/removed`) | available (`from_id`) | available (`/transactions/sync`) | n/a (batch) | n/a |
| Pending → posted lifecycle | available; pending ids unstable (set replaced per fetch) | available (`pending_transaction_id`) | not_available | not_available |
| Balances (current / available) | available | available (on refresh only, cost) | derived (I7) | anchored (valuations) |
| `original_amount` / `original_currency` (card FX) | available (`extra`) | **not_available** on cards → trip FX fees "Not available" | available when the file has it | manual |
| Provider merchant id / logo | available (`merchant_id`; Salt Edge's `/merchants` returns no logo) | available (`merchant_entity_id`; `logo_url` stored per row in `transactions.provider_logo_url` from B32/S4 and hotlinked on that row only, never written to the global Merchant, DZ-75) | not_available | — |
| Location (country / lat / lon) | lat / lon **not_available** on the Transaction (`extra` has no coordinates); merchant point-of-sale `coordinates` are a hint when Merchant-ID matches one ([R2](https://github.com/comonadhq/sumdoor/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) | available (`location`; UK fill varies, R3) | heuristic (D33 precedence) | manual Trip |
| MCC, payment channel, bank reference | available (`mcc`); `extra.id` varies (optional, declared per Institution in `supported_transaction_extra_fields`, [R2](https://github.com/comonadhq/sumdoor/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) | available (`payment_channel`); no bank ref | varies | — |
| Provider categories | available (`categorization = personal`; quota 1,000 tx/day in Pending / Test → late hint) | hint (PFC v2) | — | — |
| Recurring hints | not_available (no recurring API in v6; Financial Insights `streams.regular` is a separately quoted report, [R12](https://github.com/comonadhq/sumdoor/blob/research/recurring-provider-apis/docs/research/recurring-provider-apis.md)) | hint (Recurring add-on: production needs a Custom contract that names it; sandbox fixture B13, [R12](https://github.com/comonadhq/sumdoor/blob/research/recurring-provider-apis/docs/research/recurring-provider-apis.md)) | — | — |
| Liabilities (card statements, loan terms) | varies (`statement_cut_date`, `minimum_payment` per bank; `supported_account_extra_fields`) | available US/CA only; not_available UK/EU | — | manual terms (B22b) |
| Investments (holdings, trades) | balance only (`nature = investment`), no Holdings in V1 | sandbox only until a US route (D69); `isin`/`cusip` null without a CUSIP licence | trades CSV (B27/S12) | trades, prices, Valuations (B27) |
| Consent kind / renewal | `uk90` / `eu180` (EU up to 180 d, capped by the Institution's `max_consent_days`), reconnect = new Connection | `plaid`; UK/EU relink = remove + new link (`bank.relink_merge`) | — | — |
| History window at connect | `fetch_from_date` (24 months requested, capped per Institution by `max_fetch_interval`, default 60 d) | `days_requested = 730`, immutable | file | — |
| Identity across relink | account id + IBAN / sort-code + mask | `persistent_account_id` (UK fill R3) | n/a | n/a |

A capability that is `not_available` for the Provider of an Account renders the state word on that Account's rows and makes any aggregate over it `partial` with `reason: provider_unsupported`; it never hides the row.

### Provider routes per Market (D69, DZ-78, DZ-84; B13, B16, B32)

| Rule | Detail |
|---|---|
| `provider_routes(country char(2) references countries(code), provider, consent_kind, enabled boolean, legal_review_ref text, …)` is the only place a Market's Provider is chosen; the connect flow reads the route for the Institution's country (`institutions.country_codes`, narrowed to the country the User picked), never a constant in code | lands in B13 with Provider interface v2 (ADR 0008 D1) |
| One enabled route per country: unique index `provider_routes_one_enabled_per_country on (country) where enabled`; a route that is not enabled serves only under Test access (DZ-84, §5), and only while no route of its country is enabled | B13/S1 pgTAP: a second enabled row for one country is refused |
| `consent_kind uk90\|eu180\|plaid not null` lives on the route, moved off `country_profiles` (DZ-78); `connections.consent_kind` is copied from the route at connect | B13/S1 |
| `legal_review_ref` = `comonadhq/sumdoor#<n>`, the closed `market-review` issue that records gates a–h below; `check (not enabled or legal_review_ref ~ '^comonadhq/sumdoor#[1-9][0-9]*$')`; one opinion may cover several countries; GB's ref stays T11 (#174) | B13/S1 pgTAP: a malformed ref is refused |
| Launch: `GB → saltedge`, seeded by B16 with `enabled = false` and enabled by B32/S1 at the Live cut-over once T11 (#174) is done; before then the row serves only the Test-access Space for the markets its record lists (`private.platform_settings` `saltedge.test_access`, written once Salt Edge confirms in writing; ADR 0008 D3, I21, DZ-84), and every other Space sees the not-enabled state; every other Market's row stays `enabled = false` until its legal review is on file in `legal_review_ref`, and B32 is the only block that flips one | EU and other accounts use CSV and manual import meanwhile (always on, D43) |
| Turn-off: a route that is not usable by a Space refuses that Space's new connects, reconnects and Consent renewals; existing Connections sync until their Consent ends, and Provider removal always runs | B13/S2 (one predicate, `usableRoutes`) |
| Doors: `provider_routes_list` (`connections.read`, B13/S6) feeds the country selector; `provider_routes_set` (`superAdminProcedure('governance')`, scope `markets.admin`, confirm token, `platform_audit` tee; B32/S1b, run before S1) is the only writer outside seeds | parity snapshot on all four doors |
| A Market with no route usable by the caller's Space: the connect door returns `not_enabled` / `provider_unsupported` with the `detail` "Bank connections for <country> are not enabled yet — import a CSV instead" and the Import action; never a crash, never a 0 | parity snapshot on all four doors |
| A second Market is enabled by seed + config alone — a route row, its Institutions and its country seeds (D35) — never a code change | gate test `second-market.test.ts` (B13) |

### Market order (DZ-78)

Later markets open bank connections in this order, which picks the review funded first; a market whose gates pass may open ahead of a stalled one. Country seeds exist for GB, IE, DE, FR, NL, ES, IT, US and CA.

| Position | Markets | Route · consent kind | Opens when, beyond gates a–h | Amended by |
|---|---|---|---|---|
| launch | GB | saltedge · `uk90` | T11 (#174) + B25/S10 | — |
| standby | GB | plaid · `plaid` | R3 shows usable UK fill, the contract names GB, Comonad is on the FCA Register as Plaid Financial Ltd's agent; only while GB → saltedge is off | R3, T9/R17 |
| 1 | US | plaid · `plaid` | the contract names US; a US review per the research ticket filed with DZ-78 | T9/R17 |
| 2 | IE, NL, DE | saltedge · `eu180` if Salt Edge confirms in writing which EU-licensed entity contracts with Partners' EU Users and counsel clears it, else plaid (Plaid B.V.) · `plaid`; Salt Edge wins a tie | EU counsel (one opinion may cover several states); Art 27 representative named; English copy accepted per country | Salt Edge's EU answer, R17 |
| 3 | FR, ES, IT; CA | the EU route of position 2; plaid · `plaid` for CA | the route: its own review in DZ-78's order, with gates d–f judged for the residence countries already open (DZ-86); residents of FR, ES, IT and CA: their copy locale released by B35 and the legal texts counsel-approved in it; CA also: counsel on the Quebec Charter and privacy law, and on accreditation under the Consumer-Driven Banking Act | DZ-86 |
| — | every other country | none | CSV and manual import (DF-16) | — |

A `(country, provider)` row is enabled only when its `market-review` issue records:

- (a) counsel's opinion on who provides AIS to the User and Comonad's status;
- (b) a Provider contract naming the market;
- (c) approved connect, privacy and marketing wording;
- (d) privacy notice, controller roles, transfer basis and, for the EEA, a GDPR Art 27 representative (T18);
- (e) consumer-law and language clearance for the residents the route serves; for residents of FR, ES, IT and CA, their released copy locale (DZ-86);
- (f) Assistant AI disclosure live, and allowance-headroom copy cleared or hidden;
- (g) verified seeds and synced Institutions;
- (h) a preview dry run with `second-market.test.ts` green.

Availability: non-owner invitations follow the residence country's gates d–f — they go only to residents of countries whose gates d–f pass, GB at launch, and, for FR, ES, IT and CA, once B35 releases the country's copy locale and counsel approves its legal texts in it (DZ-86).

## 5. Salt Edge Test-status clock (D50, ADR 0008 D3, DZ-82, DZ-84; B16, B32)

| Fact | Detail |
|---|---|
| Statuses | Pending (fake providers only) → **Test** (real banks; granted to a Partner only on Salt Edge's review and approval (Partner ToU §4.2; the v6 docs give Clients two business days); 90 days, ≤100 Connections; non-commercial; reverts to Pending at day 90 unless Salt Edge extends it in writing) → Live / Partner (Partner Program per D25; the Partner customer carries only the verified email and the EULA acceptance, D68; a signed SPA sets the fees) ([R2](https://github.com/comonadhq/sumdoor/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) |
| Start (DZ-82) | Test-access application and written request with the chosen start date by M1 (2026-11-25); activated within one working day of B16 through S11 and B17 being merged and deployed (I18 cutover and named tests green; B16/S12, the notification centre, is not needed), with G16's confirmation on file; target grant 2026-12-18 |
| Where recorded | `private.platform_settings` (`saltedge.test_requested_at`, `saltedge.test_granted_at`, `saltedge.test_extension` `{until, confirmation_ref}`, `saltedge.test_access` (`space_id`, `countries`, `confirmation_ref`), `saltedge.live_applied_at`, `saltedge.live_granted_at`; keyed, non-secret, written through the portal-only `superadmin.settings.*` procedures of the audited superadmin door (AAL2, `platform_audit`; B16/S8b), never by a production seed, with no `authenticated` grant); each Connection stores the `provider_status` it was created under |
| Test access (DZ-84) | before the Live cut-over, real-bank Connections for one Space only, for the markets in `countries`, only with Salt Edge's written confirmation on file, only under `test`, ≤ 100 Connections; the connect step names Salt Edge Limited as the provider with no agency claim; data, never a flag; deleted at the cut-over (DZ-84) |
| Gate | go-live gate = `test_granted_at + 75 days`, fixed; Test end = `greatest(test_granted_at + 90 days, test_extension.until)`, both from `private.provider_access('saltedge')`; targets 2027-03-03 and 2027-03-18; Live/Partner package by M4 (B25/S11), not waiting for Test; the gate date is shown on the connection-health page from the day Test is granted; live UK Connections also wait for the signed SPA and for Comonad on the FCA Register as Salt Edge Limited's agent (T11, [R9](https://github.com/comonadhq/sumdoor/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)) |
| Notices | `test_status.expiring` at T−30, T−14, T−7, days counted to the Test end → `test_status_expiring` (notify · 1; email on by default, DZ-76; [`domain/events.md`](./domain/events.md) §2.3) |
| Expiry | When Test access ends (Test end = grant + 90 days or the written extension; client status no longer `test`; record deleted), Connections under `provider_status = test` move to `expired` (`test_status_expired`) and are removed at Salt Edge; their Accounts' history stays `ready`, live totals `partial`; after the cut-over the owner connects again (relink merge) |
| Fallback | CSV and manual import for every Account (always on, D43), plus Plaid UK only as §4's standby route (DZ-78); GoCardless is not built ([R1](https://github.com/comonadhq/sumdoor/blob/research/gocardless-availability/docs/research/gocardless-availability.md)); `test_status_expiring` points to CSV import; readiness checks at grant + 15 days (T11) and grant + 45 days (SPA, Live review); written extension asked at the first miss, ≤ grant + 60 days; expiry drill in M5's release checklist and B32/S10 (DZ-82); without a Test-access record the owner's UK Accounts import by CSV from day one (DZ-84) |
| Counter | `≤100 Connections` is a platform counter on the same settings row; the connect flow refuses the 101st with `not_enabled` / `provider_unsupported` and a sentence, never a crash; Salt Edge's `ConnectionLimitReached` (406) maps to the same refusal; fake (XF) Connections created under Test count too (Partner ToU §4.2) |

## 6. Plan (Access; B34; DZ-79)

Comonad Limited sells Sumdoor's Plans itself on a Stripe UK account (Billing, hosted Checkout, the Customer Portal and Stripe Tax; card details are never typed into a Sumdoor page). The private beta stays free until `paid_plans` turns on at M6 (§7).

| Rule | Detail |
|---|---|
| Values: `spaces.plan` is `beta\|trial\|core\|connected\|comp\|lapsed` (CHECK and column grants from B02), SQL default `beta`; `billing.daily` starts a 30-day trial, with no card, for each post-launch `beta` Space, after which an unpaid Space is `lapsed`; `billing.launchConversion` converts beta Spaces at go-live (a 60-day trial and the founding offer); the owner's Space is `comp`; there is no permanent free Plan | ADR 0020 |
| Writers: only `apps/api/src/services/access/billing/**` and `superadmin.spaces.setPlan` | grep leg `plan-writers`; pgTAP on the column grants |
| Every Plan check goes through one guard, `requirePlan(ctx, feature)` at the Door, active only while `paid_plans` is on; off, it passes and every Space keeps its Plan | B34 |
| Entitlements (ADR 0020 D2) depend on the Plan only; I21 governs routes. Features are `write`, `bank_connections` and `assistant`: `beta`, `trial`, `comp` and `connected` have all three; `core` has `write` and `assistant` (everything except bank Connections); `lapsed` has none and keeps read, export, disconnect, delete, billing, security settings and read-scope keys. Connected is offered only when the Space's `home_country` has an enabled `provider_routes` row; its ceiling is 20 Connections in `active\|syncing\|needs_reauth`, with reconnects exempt | ADR 0020 D2 |
| A refusal is `not_enabled` / `plan_gated` (403 `NOT_ENABLED`) with `requiredFeature`, its sentence naming the Plan that includes the feature, on all four Doors; never a 0, never a hidden row | parity snapshot |
| Never gated (`.meta.plan: 'none'`): every query, export Doors, `profile.delete`, `connections.disconnect`, `billing.*`, `notification_settings.*`, `preferences.*`, MFA and session management, revoking a key and minting one whose scopes all end in `.read`, and marking Activities read; MCP, REST and the CLI are never metered | ADR 0020 D2; `never-gated.test.ts` (B34/S8) |
| Plans are sold only where `home_country` is in `SALES_MARKETS` (GB, GBP at launch), VAT-inclusive; elsewhere `billing_checkout_start` answers `not_enabled` / `market_not_open`, and Connected without an enabled route answers `provider_unsupported` | ADR 0020 D5 |
| `billing_get` returns the read shape of ADR 0020 D5; a value that does not apply is omitted, never 0 or `null` | parity snapshot |
| Assistant allowance: US$2 of Gateway cost per Space-month on in-app Assistant turns (`POST /chat`, DZ-74), checked after the deletion-grace and onboarding gates; over it, `POST /chat` answers 429 `RATE_LIMITED` with `reason: assistant_allowance` until the 1st | ADR 0020 D2 |
| `lapsed` UI: a read-only banner; Connections paused (their Accounts read `partial` with `plan_gated`), then disconnected after 30 days with history kept; data never hidden | ADR 0020 D7 |
| The price lock is enforced (ADR 0020 D8): an active Plan's price never rises and Prices are immutable versions; the only system price change is Connected → Core at renewal, after `billing.daily` detects that the country's route was turned off | ADR 0020 D8 |

## 7. Feature flags (`flags/next`; B04)

Flags are declared once in `packages/permissions/src/flags.ts` (`key`, `default`, `owner block`, `kill-switch?`) and evaluated through `flags/next` on the dashboard (`FLAGS_SECRET`, Vercel Toolbar overrides on previews) and through the same module with env fallbacks in the API, jobs and CLI; a flag is evaluated once per request and passed down, never read inside a component. A flag that is off returns `not_enabled` / `feature_flag_off` from the door and hides the navigation item; it never changes stored data.

| Flag | Default | Owner | Meaning |
|---|---|---|---|
| `plaid_production` | off | B32 | production Plaid adapter (gated on the Custom contract, D47) |
| `passkeys` | off | B34 | Supabase passkeys as MFA when GA (R8) |
| `chat_home` | on from B24 | B24 | chat-first home (D32); off = widget grid only |
| `custom_sankey` | on from B15 | B15 | custom `d3-sankey` component; off = Recharts fallback behind the same `SankeyProps` (D41) |
| `auto_match_receipts` | off | B19 | auto-confirm receipt matches at or above the Space's auto-match floor (900 by default; clamp(suggested floor + 300, 880, 950) once calibrated) once ≥ 20 labelled pairs exist (fog, DF-04) |
| `auto_merge_duplicates` | off | B21 | tier-5 auto-merge; batch merges (I4b, I18) are never flagged |
| `pwa_push` | off | B29 | web push channel; defaults per DZ-76 |
| `proactive_proposals` | off | B33 | detector-sourced Assistant proposals awaiting Approval (DZ-74) |
| `sample_data` | on in every environment from B24/S10 | B24 | Home's render-only Sample preview for a new Space: client-side fixtures (`apps/dashboard/src/fixtures/sample-home.json`), never written to a Space or sent to the Assistant (DZ-74, DZ-77); off hides the toggle; Sample previews on other views are fog until B34 |
| `paid_plans` | off | B34 | pricing, Checkout, plan settings, trials and `requirePlan` active (§6); off = beta copy, every Space keeps its Plan, `requirePlan` passes; turned on at M6 (DZ-79) |

Legal permissions are data, never flags: `provider_routes.enabled` and `<provider>.test_access` are written only through the audited superadmin door, because a flag is evaluated per request and can be overridden on previews (DZ-84).

Kill-switches (`sync_enabled`, `enrichment_enabled`, `crons_enabled` = `SUMDOOR_CRONS_ENABLED`) are env, not flags, and are listed in `docs/DEPLOYMENT.md` §5.

## 8. Behaviour per surface when a state is not `ready`

Every surface's `empty` state renders the `EmptyState` of [`design-system.md`](./design-system.md) §4.1 — `no_data`, `none_yet` or `no_match`, with that section's sentence and action — never a 0 and never a blank chart (DZ-77).

| Surface | `partial` | `not_available` | `not_enabled` | Owning block |
|---|---|---|---|---|
| Home `/` | the Widget shows its own partial banner and the Attention strip names the Connection | the Widget renders the word, never 0 | when `chat_home` is off, the input is hidden and the Widget grid stays; Assistant unavailable (Gateway error): the input is disabled with "Assistant unavailable — your Widgets are unaffected" | B24 |
| Net worth hero / `/accounts` | banner + hatched region; stale Accounts greyed with a warning dot and the reason | the Account row shows "Not available" for the balance, the Institution and last-synced pill stay | — | B23 |
| Sankey `/flow` | banner "2 of 5 accounts synced"; nodes drawn from available rows only; totals still balance (I3b) | — | Recharts fallback when `custom_sankey` is off | B15 |
| Calendar `/calendar` | early-detection series in the Suggestions tab, never on the grid; "Detection needs ~60 days of history" | invoice without `due_date` listed in the inbox, not the grid | — | B20 |
| Trips `/trips` | Trip `ready`, FX-fees cell "Not available" with tooltip `no_original_amount` | country unknown → the Transaction is listed under "Unknown country", never dropped | map hidden when the Maps key is absent in previews; rail still renders | B28 |
| Debts `/debts` | "Rate unknown — enter it as printed" inline; the planner runs on the debts that have terms and names the ones it skipped | Statement cycle "Projected" badge when not observed | — | B22b, B26 |
| Investments `/investments` | missing prices → `holdings.valued` names them; a price older than 7 days; a Disposal with a missing FX rate; `rule_transition`; TWR falls back to Dietz with a badge; a Disposal with no cost-basis rule for this country and class (bonds included) is marked "Not reportable" (`reportable = false`), never given a tax figure | cost basis "Not available" until the first trade; a Disposal with `acquisitions_missing`; a holding in an unofficial currency code | Plaid Investments hidden for UK/EU Accounts; vendor prices until the price source has a licence reference (DZ-80) | B27 |
| Review queue | the relink summary card names the leftover count | — | — | B21 |
| Connect flow (Institution search; onboarding's `first_data` step and the add-data sheet, DZ-77) | — | — | a Market with no Provider route usable by the caller's Space (under Salt Edge Test status, every Space except the Test-access Space): "Bank connections for <country> are not enabled yet — import a CSV instead" with the Import action (§4); the add-data sheet hides Connect a bank when no country is usable | B13, B16, B09 |
| REST `/v1/*` and MCP tools | `{state: 'partial', data, reason, detail}`; the assistant repeats `detail` before any figure | `{state: 'not_available', reason}`; the assistant says so and never estimates | `{state: 'not_enabled', reason}` with the flag or plan named | B05 |
| CLI `sumdoor … --table` | a footer line with the `detail` sentence | the word in the cell | the word in the cell + exit code 0 | B05, B25 |
| Jobs | a `partial` input is processed; the run's `stats` record what was skipped | skipped rows counted, never zero-filled | the job exits early with `not_enabled` in `sync_runs.stats` | B17 |
| Notifications | `sync_failed`, `consent_expiring`, `test_status_expiring` carry the reason sentence in the body; email subjects and push text never carry amounts or names (DZ-76) | — | emitters check the flag before fan-out; with `pwa_push` off, the settings page shows the Push column as Not enabled | B16, B29 |

## 9. Budget states (Budgets & Goals; B22, ADR 0017 D8, DZ-73)

| State | When | Renders |
|---|---|---|
| `empty` | before the first Budget, `budgets_status` and `budgets_safe_to_spend` return `{state: 'empty'}` | "Start a budget to see what is safe to spend", never £0 or a 0 in any currency |
| `partial` (`needs_reauth`, `consent_expired`, `sync_failed`, `test_status_expired`, `history_shallow`) | a Budget Account whose Connection is `needs_reauth`, `consent_expired`, `sync_failed` or `test_status_expired`, or whose opening was `history_shallow` until the opening is entered | pools, Envelopes and Safe to spend are `partial` with the `detail` "n of m Budget Accounts" |
| `not_available` (`missing_rate`) | a cross-currency row without a rate, until the rate lands (I10) | the word; never a 1:1 conversion |
| Conversion due, Conversion difference | whenever either exists (DZ-73) | both currencies at their exponents, never as 0 |

No new `Reason` value is added.

## 10. Space lifecycle and analytics consent (Access; B31; DZ-81, ADR 0022)

The lifecycle is derived from the erasure tombstone `private.deleted_spaces` (ADR 0022 D3); the Plan's state is §6.

| State | Entered by | Leaves on | What the User sees | Doors and jobs |
|---|---|---|---|---|
| `active` | sign-up; `profile_delete_cancel` during the grace | a deletion request (`profile_delete`, scope `profile.delete`) or 24 months' inactivity | the dashboard | every Door, per the Plan (§6) |
| `deletion_scheduled` | `profile_delete`: the tombstone is written with `erasure_due_at` 7 days on and the Plan is set to cancel at period end | `profile_delete_cancel` → `active` (keys, tokens, syncs, the Inbox address and the Plan restored); `erasure_due_at` → `erasing` | a banner with the erasure date; sign-in shows only cancel and export | every Door answers `SPACE_DELETION_PENDING` (403) except the allowlist `profile_get`, `profile_delete_cancel`, `exports_create`, `exports_status` (and the portal-only `privacy.analytics_consent`); API keys, OAuth tokens, syncs and the Inbox address are suspended, not revoked (ADR 0022 D4) |
| `erasing` | `space.erasure_started` at `erasure_due_at`; 24 months' inactivity enters here directly after the T−30 and T−7 d emails, except while a paid Plan is active | the saga completes, ≤ 30 d after the request | sign-in is refused | the Plan is cancelled with its cooling-off refund; the Stripe Customer, Provider customers, Vault, the PostHog person and any `<provider>.test_access` record naming the Space are deleted; then the auth user, whose deletion cascades the Space |
| `erased` | `space.erased` | never | — | tombstone ids kept 90 d and replayed after any restore |

| `users.analytics_consent` | Dashboard browser | Server events |
|---|---|---|
| null (the `unset` state: no answer yet; the column has no default) | posthog-js opted out by default with memory-only persistence; autocapture, replay and heatmaps off; nothing is captured | uuid-only (`distinct_id = users.id`) on per-event allow-lists |
| `granted` | capture starts | as `unset` |
| `denied` | nothing is captured | events stop and the PostHog person is deleted |

The state is set only through a portal-only control, which stamps `analytics_consent_at` (ADR 0022 D6). Whatever the state, sumdoor.com is cookieless with an opt-out (PECR Sch A1 ¶5) and Sentry's browser capture runs under Sch A1 ¶4(2)(d). Display-preference cookies (`sumdoor_home_layout`, the table-settings cookie, theme) rely on PECR's appearance exception; Settings › Privacy's "Stop remembering display preferences on this device" clears them and stops writing them.

## 11. Proof

pgTAP: `connections.status` transitions (every arrow in §2, in both write orders), `history_complete_from` never moves later, the `≤100` Test counter refuses the 101st, a second enabled route for one country and a malformed `legal_review_ref` are refused, and `private.provider_access` makes a not-enabled route usable for the Test-access Space only (B13/S1–S2, DZ-78, DZ-84). Adapter snapshot tests (B13, B16): every `available` cell in §4 asserted persisted for fake-provider fixtures. Parity (`tooling/parity/doors.ts`): `Read<T>` serialises identically on four doors for `reports_net_worth`, `reports_sankey`, `trips_get`, `debts_payoff_plan`. e2e (lane b): consent-expiring banner at T−14; an expired Connection renders the hero `partial` with the hatched region; a Plaid-card Trip renders "Not available" for FX fees; a flag off renders the not-enabled state on a deep link without a 500.
