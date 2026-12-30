# PRIVACY — Sumdoor

**What:** who is responsible for the personal data Sumdoor holds, what it holds and why, how long each table and store keeps it, which processors see it and where, how a User exercises their rights, what analytics and the Assistant may do, the security measures the public `/security` page states, and where breach handling, the DPIA and the transfer risk assessments stand. **Why:** a personal-finance service holds a person's whole financial life, and the only honest privacy notice is one generated from the same facts the code enforces; DZ-81 makes retention a table property and erasure one saga, DZ-68 makes every stored field carry a purpose, and this page is where those facts are written once in words a regulator, a User and the B25 privacy policy can all read. **How:** §1–§2 are the controller's record (UK GDPR Art 26 and Art 30); §3 repeats every table's retention clause and the `retention` leg of `docs:check` (B03) compares the two, so a session that adds a table adds its row here in the same PR; §4–§10 change only through a `DZ-<n>` row or the ADR that records it ([ADR 0022](./adr/0022-every-table-declares-its-retention-and-a-space-leaves-through-one-erasure-saga.md), DZ-81). The privacy policy (B25/S10) takes its content from §1, §2, §4 and §5.

Status: spec of record from 2026-10-08; B31/S8b completes it and drafts the DPIA and the TRAs for the owner's signature; the ICO fee is paid before public traffic and the DPIA is signed before the first non-owner User (DZ-81).

## 1. Roles

| Party | Role | For what |
|---|---|---|
| Comonad Limited (UK), operator of sumdoor.com | controller | everything Sumdoor stores; sole controller of the data it holds once received from a Provider |
| Comonad Limited with Salt Edge Limited (FRN 822499) | joint controllers (UK GDPR Art 26) | connection identifiers, the account data Salt Edge passes to Sumdoor, and the User's enquiries about them, under Salt Edge's Delegated AIS (UK) terms; the essence of the arrangement is published in the privacy policy, and Sumdoor is the Users' single contact point for Arts 15–22 and 34 ([R9](https://github.com/comonadhq/sumdoor/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md)) |
| Plaid | independent controller | its own end-user data, under its end-user privacy policy (R18 confirms) |
| Stripe Payments UK Ltd | processor for Billing data; controller for payment processing and fraud prevention, per Stripe's privacy terms (verify at T23) | Plans, invoices and payment methods (DZ-79) |
| Supabase, Fly.io, Vercel (including the AI Gateway), Trigger.dev, Resend, Sentry, PostHog, Plausible, Anthropic, Logo.dev (from B32/S8) and the market-data vendor T12 picks | processors | §4 |

Contacts: `privacy@sumdoor.com` for rights requests and `security@sumdoor.com` for vulnerability reports (`/.well-known/security.txt`, B25). ICO registration number of Comonad Limited: `ZB690438` (T23). EU representative under GDPR Art 27: to be named by T18 before any EEA market opens (`module-map.md` §4, gate d).

## 2. Record of processing (UK GDPR Art 30)

Lawful bases: contract for the service; legitimate interests, each with a legitimate interests assessment, for security logs and server analytics; consent for dashboard browser analytics; legal obligation for billing records (DZ-79).

| Data class | Purpose | Lawful basis | Source | Recipients | Retention | Transfer |
|---|---|---|---|---|---|---|
| Sign-in and account: email, auth identities, sessions, MFA factors | let the User sign in and keep the account secure | contract | the User | Supabase | the Space's life; `auth.audit_log_entries` 90 d | none (UK) |
| Profile and settings: home country, base currency, locale, time zone, the name the User types, Terms version and acceptance time, analytics consent | run the service in the User's market and language; record the Terms accepted | contract | the User | Supabase, Fly | the Space's life | none (UK) |
| Ledger and planning: Accounts, Categories, Transactions, splits, Transfers, Budgets, Envelopes, Goals, Recurring series, debts, investments, Trips | the personal-finance service | contract | the User, CSV and manual import, Providers | Supabase, Fly | the Space's life | none (UK) |
| Bank connection data: Connection identifiers, Consents, Provider customer ids, encrypted Provider tokens, `sync_runs`, `provider_webhooks` | connect and sync the User's accounts | contract; joint controllership with Salt Edge for its part | Salt Edge, Plaid | Salt Edge, Plaid, Supabase, Fly | Connections the Space's life; `sync_runs` 90 d, keeping the latest per Connection; `provider_webhooks` 30 d processed, 90 d unprocessed | none (UK) for Salt Edge UK; §4 for Plaid |
| Inbox and documents: forwarded receipts and invoices, attachments, extractions, match suggestions | attach evidence to Transactions and find bills | contract | the User's forwarding and uploads | Resend (inbound), Anthropic (extraction), Supabase Storage | `other` 30 d; `no_match` and `archived` 12 months; matched Attachments the Space's life; raw MIME never stored | §4 (Resend, Anthropic) |
| Assistant chats: messages, tool calls, Gateway cost | answer the User through the same Doors | contract | the User | Vercel AI Gateway, Anthropic | 12 months after the chat's last activity | §4 (Anthropic) |
| Notifications: notify-band Activities, deliveries, push registrations | tell the User what needs them | contract | Sumdoor | Resend, the browser's push service | 90 d; push registrations deleted on unsubscribe or expiry | §4 (Resend) |
| Audit band and platform audit | undo, accountability, security | contract (undo); legitimate interests (security) | Sumdoor | Supabase | the Space's life; `platform_audit` redacted at erasure | none (UK) |
| API keys and OAuth grants (hashed) | let agents and the CLI act for the User | contract | the User | Supabase, Fly | revoked keys 90 d | none (UK) |
| Security logs: request logs (ids only), errors, auth audit | detect and fix faults and abuse | legitimate interests | Sumdoor | Fly, Vercel, Sentry, Supabase | logs ≤ 30 d; Sentry per §4; auth audit 90 d | §4 (Sentry) |
| Server analytics: uuid-keyed events on allow-lists | understand which Doors are used | legitimate interests | Sumdoor | PostHog | §4 (PostHog); stops and the person is deleted on `denied` | EEA |
| Dashboard browser analytics | understand how the dashboard is used | consent (`users.analytics_consent = 'granted'`) | the browser | PostHog | §4 (PostHog) | EEA |
| Website statistics (sumdoor.com, cookieless) | count visits to the public site | legitimate interests (PECR Sch A1 ¶5) | the browser | PostHog, Plausible | §4 (PostHog, Plausible) | EEA |
| Billing records | sell and account for Plans | contract; legal obligation for billing records | the User through Checkout; Stripe | Stripe | `space_billing` the Space's life; `private.billing_events` 30 d; Stripe keeps its own tax records | §4 (Stripe) |
| Exports and CSV source files | give the User their data; import their history | contract | Sumdoor and the User | Supabase Storage keeps the file. Fly reads and writes it. Trigger.dev processes the bytes in memory and records only IDs and counts. If no preset matches and the caller gives no mapping, Vercel AI Gateway and Anthropic receive the header and up to two sample rows. Sumdoor replaces email addresses with `[email]` in all cells. It replaces each digit in the samples with `0`. Names stay. Each cell has at most 80 characters. Neither processor retains the request. | export zips 7 d and CSV files 90 d | §4 (Trigger.dev, Vercel and Anthropic) |
| Waitlist and support mail | answer the person who wrote | consent (waitlist); legitimate interests (support) | the person | Resend | waitlist until removed, its Resend contact deleted with it; support mail 24 months | §4 (Resend) |

## 3. Retention schedule

Each `public` and `private` table's comment ends with its retention clause (ADR 0022 D1); this table repeats it, and the `retention` leg (B03) fails when the two differ. Rows are added by the session that adds the table. Since B02/S3, `retention.test.sql` refuses a table whose comment carries no valid clause and holds each B02 table to the clause the B02 brief lists, which its row here repeats; the rows of tables that later blocks add are the windows DZ-81 and the briefs decided, and until its session adds a row a table keeps `space_life` (Space rows) or `global` (global catalogues).

| Table | Clause (rules · export) | Lands |
|---|---|---|
| `currencies`, `countries` | `global`, delete · no export | B02/S2 |
| `fx_rates` | `global`, delete · no export | B04/S3 |
| `categories` | global rows: `global`; Space rows: `space_life`; delete · export | B10/S1 |
| `merchants` | `global`, delete · no export | B18/S1 |
| `merchant_aliases` | global rows use `global`, Space rows use `space_life`, delete · export Space rows | B18/S1 |
| `merchant_submissions` | `space_life`, delete · export | B18/S1 |
| `space_merchant_overrides` | `space_life`, delete with `objects` = `logo_path` · export | B18/S1 |
| `category_mappings`, `country_profiles`, `account_kind_labels`, `account_wrappers`, `tax_rules` | `global`, delete · no export | B10/S1 |
| `users`, `spaces` | `space_life`, delete · export | B02/S2 |
| `wallets`, `accounts`, `account_balances_daily`, `valuations` | `space_life`, delete · export | B07/S1 |
| `transactions` | `space_life`, delete · export | B07/S2 |
| `duplicate_candidates` | `space_life`, delete · export | B21/S3 |
| `reconciliations` | `space_life`, delete · export | B21/S9 |
| `recurring_series` | `space_life`, delete · export | B20/S3 |
| `recurring_events` | `space_life`, delete · export | B20/S3 |
| `bill_occurrences` | `space_life`, delete · export | B20/S3 |
| `recurring_rejections` | `space_life`, delete · export | B20/S3 |
| `rollups_monthly` | `space_life`, delete · export | B15/S2 |
| `transfers` | `space_life`, delete · export | B14/S1 |
| `rules` | `space_life`, delete · export | B14/S5 |
| `rule_runs` | `space_life`, delete · export | B14/S5 |
| `transfer_suggestions` | `space_life`, delete · export | B14/S1 |
| `rejected_transfers` | `space_life`, delete · export | B14/S1 |
| `transaction_splits`, `tags`, `transaction_tags` | `space_life`, delete · export | B07/S3 |
| `attachments` | `space_life`, delete with `objects` = `path` · export | B07/S3 |
| `activity_undo_receipts` | `space_life` · export; erased with the source Activity when the Space leaves | B09/S6 |
| `activities` | notify band: P90D from `created_at`, delete; audit band: `space_life` · export | B07/S3 |
| `notification_settings` | `space_life`, delete · export | B16b/S1 |
| `notification_deliveries` | P90D from `finished_at` for combined, sent, skipped or failed deliveries, delete · no export. Expiry of the Activity clears only `activity_id`. | B16b/S1 |
| `push_devices` | delete once `revoked_at` is set (unsubscribe or expiry) · no export | B29/S7 |
| `insights` | P24M from `created_at`, delete · export | B29/S6 |
| `private.provider_webhooks` | P90D from `received_at`, delete · no export. B17/S1 reduces this to P30D from `processed_at` for processed rows and keeps P90D from `received_at` for unprocessed rows. | Connections · S0 for B19/S2 (DS-402), reused by B13/S4, refined by B17/S1 |
| `base_currency_runs` | finished: P90D from `finished_at`, `keep_latest_per` `space_id`, delete · export | B12/S3 |
| `sync_runs` | P90D from `finished_at`, `keep_latest_per` `connection_id`, delete · export | B13, B17 |
| `inbox_items` | Keep `other` for P30D from `received_at` with `objects = file_paths`. Keep receipts, invoices and statements in `no_match` or `archived` for P12M from `received_at` with `objects = file_paths`. Keep `processing`, `pending`, `suggested` and `matched` for `space_life` with `objects = file_paths`. Delete the objects before the row in all three cases · export | B19/S1 |
| `match_suggestions` | Keep declined or expired suggestions for P90D from `decided_at`. Keep open or confirmed suggestions for `space_life`. Delete · export | B19/S1 |
| `inbox_blocklist` | `space_life`, delete · export | B19/S1 |
| `import_presets` | `global`, delete · no export | B11/S1 |
| `import_batches` | P90D from creation: `{"null": ["file_path"]}` with `objects` = `file_path`; the row stays · export | B07/S3. B11/S5 checks the clause and reads the CSV from `vault` at the stored `file_path`. B31/S8 tests the sweep after 90 days. |
| `exports` (export zips) | P7D from `created_at`, delete with `objects` = `path` · no export | B09/S7 stores the zip at `{space_id}/exports/{id}.zip`. B31/S1 adds the whole Space. |
| `chats`, `messages`, `tool_calls` | P12M from the chat's last activity, delete · export | B24/S6 |
| `private.platform_admin`, `private.provider_credentials` | `space_life`, delete · no export | B02/S3 (`provider_credentials` written from B13) |
| `private.platform_settings`, `private.oauth_clients` | `global`, delete · no export | B02/S3 |
| `private.inbox_address_reservations` | `global`, delete · no export (a non-routing hash with no Space or email link, ADR 0031 D1) | T42 before B19/S6 |
| `private.api_keys` | revoked: P90D from `revoked_at`; not revoked with an expiry: P90D from `expires_at`; neither: `space_life`; delete · no export | B02/S3 (written from B05) |
| `private.oauth_codes` | P1D from `expires_at`, delete · no export | B02/S3 |
| `private.oauth_tokens` | revoked: P30D from `revoked_at`; otherwise P30D from `refresh_expires_at`; delete · no export | B02/S3 |
| `private.platform_audit` | P6Y from `at`, delete; `space_id`, `before` and `after` nulled at erasure by `private.redact_platform_audit` (B31) · no export | B02/S3 |
| `private.saltedge_customers` | `space_life`, delete · export | B02/S3 |
| `private.account_identifiers` | `space_life`, delete · export | B07/S1 |
| `private.billing_events` | P30D, delete · no export | B34/S8 |
| `private.retention_runs` | P12M from `finished_at`, delete · no export | B31/S8 |
| `private.deleted_spaces` | ids nulled P90D after `completed_at`; row deleted P6Y after `completed_at`; cancelled rows deleted P90D after `cancelled_at` · no export | B31/S2 |

Stores that are not tables:

| Store | Retention |
|---|---|
| `auth.audit_log_entries` | 90 d, purged by `private.purge_auth_audit`, which refuses a newer cutoff |
| Supabase backups | 7 d; Storage objects are not included, so a deleted Vault file is not restorable from them |
| Owner dumps | the last two monthly dumps, `age`-encrypted (RUNBOOK §backup) |
| Vault mirror | a weekly sync that propagates deletes |
| Resend audience contacts | deleted with their waitlist row |
| Support mail | 24 months |
| Logs (Fly, Vercel, Trigger.dev) | ids only, ≤ 30 d |

## 4. Processors and locations

| Processor | Holds | Location | Retention | Transfer · TRA |
|---|---|---|---|---|
| Supabase | database, Auth, Storage (Vault), Realtime | AWS `eu-west-2` (London) | backups 7 d; logs 7 d | none · not needed |
| Fly.io | the API; decrypts Provider tokens | `lhr` (London) | logs 7 d | none · not needed |
| Vercel, including the AI Gateway | dashboard, website and docs; model calls in transit | `lhr1` (London) | runtime logs 30 d with Observability Plus, 1 d without; the AI Gateway retains nothing (ZDR) | per the DPA (T23) · pending |
| Trigger.dev, operated by API Hero Ltd | background runs, IDs only (ADR 0005 D2) | compute `eu-central-1`; run data in `us-east-1` | logs 7 d on Hobby, 30 d on Pro; run records for the account's life plus 90 d | US: per the DPA (T23) · pending |
| Resend | outbound mail and inbound receipts | sends from `eu-west-1`; account data, metadata and logs in the US | per Resend's terms | US: per the DPA (T23) · pending |
| Anthropic, through the AI Gateway | prompts and documents in transit | global routing | ZDR; no training; Covered Models never used | per the DPA (T23) · pending |
| Sentry | errors, scrubbed (ADR 0022 D8) | EU, Frankfurt; account metadata in the US | 30 d on the `Developer` plan, 90 d on the `Team` plan | EEA; US metadata per the DPA (T23) · pending |
| PostHog | events, projects `sumdoor-app` and `sumdoor-web`; client IP discarded; uuid-only | EU | 1 y on Free, 7 y on paid plans; cannot be shortened | EEA · not needed |
| Plausible | pageviews for sumdoor.com; no cookies; raw IP address and User-Agent are not stored | EU (Estonia) | kept until the site's data is deleted | EEA · not needed |
| Stripe Payments UK Ltd | Billing data; payment methods held by Stripe | Stripe's processing locations | Stripe keeps its tax records; the Customer is deleted at erasure (DZ-79) | per Stripe's terms (T23) · pending |
| Google Maps | browser loads reveal the IP address and the map viewport | Google | Google's terms | per Google's terms · pending |
| Brandfetch and Plaid logo CDNs | hotlinks reveal the Merchant's domain and the viewer's IP address, until B32's mirror | the vendor's CDN | the vendor's terms | per the vendor's terms · pending |
| Logo.dev (B32/S8, DZ-75) | server lookups by Merchant domain only; no personal data | — | — | not a personal-data transfer |
| The market-data vendor (T12, DZ-80) | Security identifiers only; no personal data | — | — | not a personal-data transfer |
| Frankfurter | FX rates; no personal data | — | — | not a personal-data transfer |

The EEA rows rely on the UK's adequacy regulations for the EEA. A "pending" transfer row is confirmed against the processor's DPA at T23 and its transfer risk assessment is signed in B31/S8b.

## 5. Rights and service levels

- Export and deletion are self-serve: the GDPR export (B31/S1) and `profile_delete` with its 7-day grace (ADR 0022 D3–D4); erasure completes ≤ 30 days after the request.
- A request by email to `privacy@sumdoor.com` is answered within one month.
- Identity is proved by signing in or by a one-time code sent to the account email, never with identity documents (DZ-68).
- Restriction and objection are handled by email (fog).
- A request about data Salt Edge holds is forwarded to Salt Edge within 5 working days, Sumdoor remaining the User's contact point.

## 6. Analytics and PECR

- Sentry's browser capture runs under PECR Sch A1 ¶4(2)(d).
- sumdoor.com's statistics run under Sch A1 ¶5: PostHog project `sumdoor-web` with `cookieless_mode: 'always'`, `person_profiles: 'never'`, and Plausible on the same site with no cookies and no stored IP address. A footer notice offers an opt-out that stops both.
- The dashboard needs consent: posthog-js captures nothing until `users.analytics_consent = 'granted'`; server events are uuid-only and stop on `denied` (ADR 0022 D6; `module-map.md` §10).
- Display-preference cookies (`sumdoor_home_layout`, the table-settings cookie, theme) rely on PECR's appearance exception, which applies to storage that adapts how a service appears or functions in line with the user's preference. The exception requires clear information and a simple, free means to object; browser settings alone are not enough. Settings › Privacy (B31/S8b) offers "Stop remembering display preferences on this device", which clears these cookies and stops writing them. Source: ICO, storage and access technologies guidance, ['What are the exceptions?'](https://cy.ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/).

## 7. LLM data handling

- Anthropic models only, through the Vercel AI Gateway (D36); every call goes through `gatewayOptions()` with `zeroDataRetention: true` and a provider allow-list, and the Gateway's account-wide ZDR setting is on (ADR 0022 D7).
- No Files API, Batches, code execution, programmatic tool calling or Covered Models; documents are sent inline.
- Prompts and Gateway metadata carry no email, user id or Space id.
- The Assistant acts only through the User's Doors, quotes amounts only from tool results, treats tool-result text as data, and gives information only — no personal recommendation on an investment or product and no advice on which debt to repay (DZ-74).

## 8. Security measures (the source for `/security`)

- TLS everywhere; data at rest encrypted by Supabase (AES-256); Provider tokens and webhook secrets encrypted with AES-256-GCM, AAD bound to row, column and key version, keys rotated yearly (ADR 0022 D9).
- Row-level security on every Space table, forced; `private` tables have no `authenticated` grant; no staff access to a Space and no act-as; Platform Admin actions need AAL2 and are audited (ADR 0009).
- API keys stored hashed and read-only by default; destructive Doors take a confirm token.
- Read-only bank access through Salt Edge and Plaid; Sumdoor never sees bank credentials.
- Supabase SSL enforced, with `verify-full` from the Fly API.
- Logs carry ids only; Sentry scrubs personal data and runs without Replay (ADR 0022 D8).
- Backups 7 d plus two `age`-encrypted monthly dumps; erasure within 30 days, replayed after any restore.
- Vulnerability reports to `security@sumdoor.com` (`security.txt`, RFC 9116).

## 9. Breach

Detection, containment, the ICO notification within 72 hours where required (Art 33), notice to Users without undue delay where the risk is high (Art 34), and notice to Salt Edge for data held jointly follow [`RUNBOOK.md`](./RUNBOOK.md) §breach.

## 10. DPIA and TRA

| Document | Status | Sign-off | Review triggers |
|---|---|---|---|
| DPIA | drafted in B31/S8b | before the first non-owner User | a new data class, processor, market or LLM use; yearly |
| TRAs (§4's US and other non-adequate rows) | drafted in B31/S8b | with the DPIA | a processor or location change; yearly |
| ICO fee | registered as `ZB690438` (T23) | — | yearly renewal |
