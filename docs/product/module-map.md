# Module map — connection, plan and feature states; "not enabled ≠ 0"

**What:** the states a Connection, an Account's history, a provider feature, the Space's plan and a feature flag can be in, the one discriminated read shape every door returns them in, and what each surface does when something is partial, not available or not enabled. **Why:** a personal-finance ledger lies most convincingly with a zero — a net worth that omits a bank whose consent expired, a Sankey over three of five accounts, a trip whose FX fees are "£0.00" because Plaid cards carry no `original_*`; one convention, written once, keeps "not enabled" from ever becoming 0 on the dashboard, the REST body, the MCP tool or the CLI table. **How:** `Read<T>` from `packages/permissions` on every read contract, the `connections.status` machine with `provider_status` beside it, `history_complete_from` per Account, a provider capability matrix the adapters prove with snapshot tests, `provider_routes` that enable a Market as data (D69), `spaces.plan` reserved and never read in V1 (D41), flags through `flags/next` (wired in B04) evaluated once per request.

Contexts: [`domain/context-map.md`](./domain/context-map.md). Entities: [`domain/model.md`](./domain/model.md) §2. Rendering: [`design-system.md`](./design-system.md) §4.

## 1. The discriminant

```ts
type Read<T> =
  | { state: 'ready';         data: T }
  | { state: 'partial';       data: T; completeFrom?: string; reason: Reason; detail?: string }
  | { state: 'not_available'; reason: Reason; detail?: string }
  | { state: 'not_enabled';   reason: 'feature_flag_off' | 'plan_gated' | 'provider_unsupported' }
  | { state: 'empty' };

type Reason =
  | 'history_shallow' | 'consent_expired' | 'needs_reauth' | 'sync_failed' | 'test_status_expired'
  | 'provider_unsupported' | 'no_original_amount' | 'missing_rate' | 'not_calibrated'
  | 'not_yet_detected' | 'needs_terms' | 'feature_flag_off' | 'plan_gated';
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
| `expired` | consent `expires_at` passed; Salt Edge Test gate passed (`test_status_expired`) | reconnect | "Consent expired" / "Test access ended" · `danger` | skipped | `partial` (`consent_expired` / `test_status_expired`) |
| `disconnected` | `connections.disconnect` (confirm), Space deletion, provider `destroy` callback | never (a new Connection is a new row) | "Disconnected" · `neutral`; Accounts kept, `enabled = false` | `/item/remove` / `DELETE` issued | Accounts excluded from live totals; history stays `ready` |

Derived on the connection-health page (`/settings/connections`, built in B16/S8): consent countdown read from `consents.expires_at`, never an assumed period (UK 90 d; EU up to 180 d, capped by the Institution's `max_consent_days`, [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)), last synced pill, `next_refresh_possible_at` ("Refresh now" disabled until then), `error_class` sentence, Salt Edge Test countdown (§5). Manual and CSV Connections have `status = active` for ever and no countdown.

## 3. History completeness (Ledger; B08, B11, B17, B23)

| Rule | Detail |
|---|---|
| `accounts.history_complete_from` = the earliest date for which balances and Transactions are complete; set from `min(booked_date)` of the first Import batch, the earliest date the provider's first fetch actually returned (Salt Edge: 24 months requested, capped per Institution by `max_fetch_interval`, default 60 d; Plaid `days_requested = 730`, immutable per link), `opened_at` or the first valuation for manual Accounts | written by the upsert and never moved later, only earlier |
| Reverse derivation of `account_balances_daily` stops there; earlier dates are `not_available`, never 0 (I7) | `I7_balance_roll_forward` |
| Every time axis draws `--hatch` before the earliest `history_complete_from` of the Accounts in view and the report returns `partial` with `completeFrom` | charts §5 |
| Provider history is capped per Institution (Salt Edge `max_fetch_interval`, default 60 d; [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) → the connect flow always sets `fetch_from_date` to the later of today − 24 months and today − the cap, and `history_complete_from` is what came back, never what was asked; `history_shallow` is the reason, with the Institution's cap in `detail`, when that is later than requested | adapter snapshot tests |
| CSV before bank: `sync_from_date` = max CSV `booked_date` + 1 d; the overlap, if any, is batch-merged (I18); `history_complete_from` stays at the CSV start | B11, B17 |
| Wording: "History before 3 Mar 2025 is incomplete — import a CSV to fill it" with the Import action inline | copy key `state.partial.history` |

## 4. Provider capability matrix (what each Provider can and cannot give; ADR 0008 D7)

`available` = persisted and proven by the adapter snapshot test; `hint` = ingested as a hint, never the sole source; `not_available` = the field renders the word; `varies` = pinned per R2 / R3 (fog). GoCardless has no column: [R1](https://github.com/nech-ai/nech/blob/research/gocardless-availability/docs/research/gocardless-availability.md) found it closed to new sign-ups, so no adapter is built (ADR 0008 D6; never-build list, ADR 0002).

| Capability | Salt Edge | Plaid (sandbox W1; production env-gated W5, D47) | CSV / Import | Manual |
|---|---|---|---|---|
| Transactions, cursor sync (`added/modified/removed`) | available (`from_id`) | available (`/transactions/sync`) | n/a (batch) | n/a |
| Pending → posted lifecycle | available; pending ids unstable (set replaced per fetch) | available (`pending_transaction_id`) | not_available | not_available |
| Balances (current / available) | available | available (on refresh only, cost) | derived (I7) | anchored (valuations) |
| `original_amount` / `original_currency` (card FX) | available (`extra`) | **not_available** on cards → trip FX fees "Not available" | available when the file has it | manual |
| Provider merchant id / logo | available (`merchant_id`; Salt Edge's `/merchants` returns no logo) | available (`merchant_entity_id`, `logo_url` hotlinked) | not_available | — |
| Location (country / lat / lon) | lat / lon **not_available** on the Transaction (`extra` has no coordinates); merchant point-of-sale `coordinates` are a hint when Merchant-ID matches one ([R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) | available (`location`; UK fill varies, R3) | heuristic (D33 precedence) | manual Trip |
| MCC, payment channel, bank reference | available (`mcc`); `extra.id` varies (optional, declared per Institution in `supported_transaction_extra_fields`, [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) | available (`payment_channel`); no bank ref | varies | — |
| Provider categories | available (`categorization = personal`; quota 1,000 tx/day in Pending / Test → late hint) | hint (PFC v2) | — | — |
| Recurring hints | not_available (no recurring API in v6; Financial Insights `streams.regular` is a separately quoted report, [R12](https://github.com/nech-ai/nech/blob/research/recurring-provider-apis/docs/research/recurring-provider-apis.md)) | hint (Recurring add-on: production needs a Custom contract that names it; sandbox fixture B13, [R12](https://github.com/nech-ai/nech/blob/research/recurring-provider-apis/docs/research/recurring-provider-apis.md)) | — | — |
| Liabilities (card statements, loan terms) | varies (`statement_cut_date`, `minimum_payment` per bank; `supported_account_extra_fields`) | available US/CA only; not_available UK/EU | — | manual terms (B22b) |
| Investments (holdings, trades) | varies (investment nature extras) | available US/CA only | — | manual (B27) |
| Consent kind / renewal | `uk90` / `eu180` (EU up to 180 d, capped by the Institution's `max_consent_days`), reconnect = new Connection | `plaid`; UK/EU relink = remove + new link (`bank.relink_merge`) | — | — |
| History window at connect | `fetch_from_date` (24 months requested, capped per Institution by `max_fetch_interval`, default 60 d) | `days_requested = 730`, immutable | file | — |
| Identity across relink | account id + IBAN / sort-code + mask | `persistent_account_id` (UK fill R3) | n/a | n/a |

A capability that is `not_available` for the Provider of an Account renders the state word on that Account's rows and makes any aggregate over it `partial` with `reason: provider_unsupported`; it never hides the row.

### Provider routes per Market (D69; B13, B16, B32)

| Rule | Detail |
|---|---|
| `provider_routes(country char(2), provider, enabled boolean, legal_review_ref text, …)` is the only place a Market's Provider is chosen; the connect flow reads the route for the Institution's country (`institutions.country_codes`, narrowed to the country the User picked), never a constant in code | lands in B13 with Provider interface v2 (ADR 0008 D1) |
| Launch: `GB → saltedge`, seeded by B16 and `enabled` once T11 (#174) is done; open: G16 (#208); default until answered: while Salt Edge is in Pending or Test status (non-commercial, ≤ 100 Connections) the seeded row is usable with its flag still off, which is how the owner's Test-status Connections run before T11 (ADR 0008 D8, I21); every other Market's row stays `enabled = false` until its legal review is on file in `legal_review_ref`, and B32 is the only block that flips one | EU and other accounts use CSV and manual import meanwhile (always on, D43) |
| A Market with no enabled route: the connect door returns `not_enabled` / `provider_unsupported` with the `detail` "Bank connections for <country> are not enabled yet — import a CSV instead" and the Import action; never a crash, never a 0 | parity snapshot on all four doors |
| A second Market is enabled by seed + config alone — a route row, its Institutions and its country seeds (D35) — never a code change | gate test `second-market.test.ts` (B13) |

## 5. Salt Edge Test-status clock (D50, ADR 0008 D3; B16, B32)

| Fact | Detail |
|---|---|
| Statuses | Pending (fake providers only) → **Test** (real banks; granted within about two business days; 90 days, ≤100 Connections; non-commercial; reverts to Pending at day 90 unless Salt Edge extends it in writing) → Live / Partner (Partner Program per D25; the Partner customer carries only the verified email and the EULA acceptance, D68; a signed SPA sets the fees) ([R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md)) |
| Where recorded | `private.platform_settings` (`saltedge.test_requested_at`, `saltedge.test_granted_at`, `saltedge.live_applied_at`, `saltedge.live_granted_at`; keyed, non-secret, written by the superadmin door); each Connection stores the `provider_status` it was created under |
| Gate | go-live gate = `test_granted_at + 75 days`; the Live / Partner application package is filed in W3 (B25); the gate date is shown on the connection-health page from the day Test is granted; live UK Connections also wait for the signed SPA and for Comonad on the FCA Register as Salt Edge Limited's agent (T11, [R9](https://github.com/nech-ai/nech/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)) |
| Notices | `test_status.expiring` at T−30, T−14, T−7 → `test_status_expiring` (notify · 1; [`domain/events.md`](./domain/events.md) §2.3) |
| Expiry | Connections under `provider_status = test` move to `expired` with `reason: test_status_expired`; their Accounts' history stays `ready`, live totals `partial` |
| Fallback | CSV and manual import for every Account (always on, D43) + Plaid UK once a Custom contract exists (D47); GoCardless is not built ([R1](https://github.com/nech-ai/nech/blob/research/gocardless-availability/docs/research/gocardless-availability.md)); `test_status_expiring` points to CSV import; the owner picks the Test start date after T3 (G11) so Test covers W2 → W5 |
| Counter | `≤100 Connections` is a platform counter on the same settings row; the connect flow refuses the 101st with `not_enabled` / `provider_unsupported` and a sentence, never a crash |

## 6. Plan (reserved; D41)

| Rule | Detail |
|---|---|
| `spaces.plan` exists from the base schema with default `beta`; no door, job or view reads it in V1 (free private beta) | grep gate: `plan` appears only in the schema and this page |
| A future gate goes through one guard, `requirePlan(ctx, feature)` at the door, returning `not_enabled` with `reason: plan_gated` on all four doors; never a 0, never a hidden row; API keys and MCP stay on every tier (fog: pricing) | B34 after G7 |
| Billing provider, tiers and what is gated are fog (G7); the price-lock promise lives in copy, not code | `decision-log.md` §3 (DF-14) |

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
| `pwa_push` | off | B29 | web push channel |
| `proactive_proposals` | off | B33 | assistant proposals requiring approval |
| `sample_data` | on in previews, off in production | B06 | the empty-state sample-data toggle |

Kill-switches (`sync_enabled`, `enrichment_enabled`, `crons_enabled` = `NECH_CRONS_ENABLED`) are env, not flags, and are listed in `docs/DEPLOYMENT.md` §5.

## 8. Behaviour per surface when a state is not `ready`

| Surface | `partial` | `not_available` | `not_enabled` | Owning block |
|---|---|---|---|---|
| Net worth hero / `/accounts` | banner + hatched region; stale Accounts greyed with a warning dot and the reason | the Account row shows "Not available" for the balance, the Institution and last-synced pill stay | — | B23 |
| Sankey `/flow` | banner "2 of 5 accounts synced"; nodes drawn from available rows only; totals still balance (I3b) | — | Recharts fallback when `custom_sankey` is off | B15 |
| Calendar `/calendar` | early-detection series in the Suggestions tab, never on the grid; "Detection needs ~60 days of history" | invoice without `due_date` listed in the inbox, not the grid | — | B20 |
| Trips `/trips` | Trip `ready`, FX-fees cell "Not available" with tooltip `no_original_amount` | country unknown → the Transaction is listed under "Unknown country", never dropped | map hidden when the Maps key is absent in previews; rail still renders | B28 |
| Debts `/debts` | "Rate unknown — enter it as printed" inline; the planner runs on the debts that have terms and names the ones it skipped | Statement cycle "Projected" badge when not observed | — | B22b, B26 |
| Investments `/investments` | missing prices → `holdings.valued` names them; TWR falls back to Dietz with a badge | cost basis "Not available" until the first trade | Plaid Investments hidden for UK/EU Accounts | B27 |
| Review queue | the relink summary card names the leftover count | — | — | B21 |
| Connect flow (Institution search) | — | — | a Market with no enabled Provider route: "Bank connections for <country> are not enabled yet — import a CSV instead" with the Import action (§4) | B13, B16 |
| REST `/v1/*` and MCP tools | `{state: 'partial', data, reason, detail}`; the assistant repeats `detail` before any figure | `{state: 'not_available', reason}`; the assistant says so and never estimates | `{state: 'not_enabled', reason}` with the flag or plan named | B05 |
| CLI `nech … --table` | a footer line with the `detail` sentence | the word in the cell | the word in the cell + exit code 0 | B05, B25 |
| Jobs | a `partial` input is processed; the run's `stats` record what was skipped | skipped rows counted, never zero-filled | the job exits early with `not_enabled` in `sync_runs.stats` | B17 |
| Notifications | `sync_failed`, `consent_expiring`, `test_status_expiring` carry the reason sentence | — | emitters check the flag before fan-out | B29 |

## 9. Proof

pgTAP: `connections.status` transitions (every arrow in §2, in both write orders), `history_complete_from` never moves later, the `≤100` Test counter refuses the 101st. Adapter snapshot tests (B13, B16): every `available` cell in §4 asserted persisted for fake-provider fixtures. Parity (`tooling/parity/doors.ts`): `Read<T>` serialises identically on four doors for `reports_net_worth`, `reports_sankey`, `trips_get`, `debts_payoff_plan`. e2e (lane b): consent-expiring banner at T−14; an expired Connection renders the hero `partial` with the hatched region; a Plaid-card Trip renders "Not available" for FX fees; a flag off renders the not-enabled state on a deep link without a 500.
