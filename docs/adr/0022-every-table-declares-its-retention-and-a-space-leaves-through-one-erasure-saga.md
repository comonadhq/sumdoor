# 0022 — Every `public` and `private` table declares its retention as data that one daily sweep enforces; a Space leaves through one erasure saga that ends with its auth user; dashboard analytics wait for consent and every model call is zero-retention

- **Status:** Proposed · lands B31 (B02, B03, B04, B07, B19, B24, B25)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner; decided by delegation 2026-10-08)
- **Implements:** DZ-81 (G9, #160), D68 (every stored field has a documented purpose), D66 (Trigger run data carries IDs only), D62 (PostHog and Sentry), D36 (Anthropic only, through the AI Gateway); the erasure steps DZ-79 (the Stripe Customer) and DZ-84 (the Test-access record) require
- **Amends:** 0004 — the GDPR delete order becomes `access.erase_space` (§D3 here); 0005 — the `access.privacy_sweep` cron owns every retention purge and the `space.erasure_started` consumers join the task ids; 0006 — §D5's `profile.delete` scope and §D7's deletion-grace allowlist (§D4 here); 0008 — §D5's retention windows, Provider removal on disconnect and Salt Edge customer deletion on erasure; 0009 — §D3 adds `private.deleted_spaces` and `private.retention_runs` and the two `platform_audit` exceptions; 0014 — the erasure of a whole Space is the one exception to "never deleted" (§D7) (each rewritten in place under ADR 0010 D6)
- **Builds on:** 0003, 0004, 0005 (D2, crons), 0006 (D4, D5, D7), 0008 (D2 Agency, D5), 0009 (D3, D5, D6), 0014 (D7's erasure exception), 0019 (D5), 0020 (D6)
- **Landed:** in part · B19 — B19/S1 implements §D1 for Inbox items, Match suggestions and sender blocks. All three Inbox item rules name `file_paths` for §D2. B19/S3 uses the Storage API for §D2 cleanup. Fly keeps document bytes and mail out of job data under §D8. B19/S4 implements §D7 for classification and the first pass. Files and text go inline through `gatewayProvider` with zero data retention. The tests check the Gateway options and §D8 log omissions. B19/S4b keeps the same §D7 controls on both smart calls. The PDF retry test checks each request. The ingest job sends only IDs to Fly. B19/S7 implements §D2 file removal on confirmed deletion and supplies `eraseSpaceDocuments` for §D3. B31 calls it on Fly for `documents.erase_space`. B31 records completion only after the Vault prefix is empty. B19/S8 tests the §D1 and §D2 retention rules in `inbox.test.sql`. For §D3, `inbox-doors.test.ts` retries a partial Storage failure before the Space cascade. The other Space keeps its files and rows. For §D7 and §D8, `pipeline.test.ts` tests extraction, the invoice event, log fields and job data with synthetic files.
- **Context:** Access (owner) · Platform · every context that owns a table

> **Amended 2026-10-21 by B03/S1 — the delegated decisions are cited as decision-log rows.** This record cited `D81` as a plan decision. The plan table of `docs/product/decision-log.md` §1 ends at D72, so a reader who trusted it looked for a plan decision that does not exist. Each citation now reads `DZ-81`, the decision-log row, as ADR 0010 D8 asks. Source: B03/S1, PR #296, the `adr citations` leg.

## Context

**What:** how long each stored row and file lives and what deletes it, how a Space leaves Sumdoor when its User asks or stops using it, what the dashboard and the website measure and when, what a model call may carry, and how logs, errors and secrets are kept small. **Why:** DZ-68 made "every stored field has a purpose" a gate, but a purpose says nothing about how long the field lives; a personal-finance ledger collects bank callbacks, sync logs, emailed receipts, chats and audit rows that are needed for days, not for ever, and a purge written inside each feature drifts from its table, cannot be proven and is the first thing a refactor drops. Erasure crosses every context, two Providers, Stripe, Storage, PostHog and Supabase Auth, so a deletion assembled from per-feature cascades leaves a Provider customer or a Vault file behind with nothing to show it. **How:** the retention rule sits on the table it governs, as JSON in the table comment beside the column purposes, and one sweep reads it; one saga, keyed on one tombstone, erases a Space in a fixed order and refuses to delete the auth user until the outside world is clean; consent, model options and telemetry redaction each live in one helper with a test.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| Every column of every `public` and `private` table states its purpose in a comment, and `purpose.test.sql` fails a missing one; the same paragraph already says every table declares its retention beside its purposes | `docs/adr/0009-rls-first-ladder-private-schema-roles-superadmin.md:90` | the retention clause rides on the table comment, and `retention.test.sql` sits beside `purpose.test.sql` in B02/S3 (§D1) |
| Personal data is kept no longer than its purpose needs; a controller must show it complies | [UK GDPR](https://www.legislation.gov.uk/eur/2016/679/contents) Art 5(1)(e), Art 5(2) | a window per table, enforced by one sweep with a run log (§D1, §D2) |
| A data subject may require erasure without undue delay, and a request is answered within one month | UK GDPR Art 17, Art 12(3) | the saga completes ≤ 30 days after the request, 7 of them grace (§D3) |
| Joint controllers set out their responsibilities and make the essence available; one contact point may be named | UK GDPR Art 26; [R9](https://github.com/comonadhq/sumdoor/blob/research/fca-aisp-agent-disclosure/docs/research/fca-aisp-agent-disclosure.md) | Salt Edge's customer record is deleted by the saga (§D3); `docs/PRIVACY.md` §1 carries the roles |
| Trigger.dev Cloud keeps payloads, outputs, tags, metadata and logs in AWS `us-east-1` whatever the compute region | ADR 0005 D2; [R15](https://github.com/comonadhq/sumdoor/blob/research/trigger-dev-residency/docs/research/trigger-dev-residency.md) | sweep and saga payloads carry a table name or a Space id only (§D2, §D3) |
| The cron table already lists `access.privacy_sweep` (daily 03:30 UTC) fanning out to `access.retention_apply {table}`, `access.erase_space {spaceId}` and `access.inactivity_notice {spaceId}` | `docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md:68` | §D2 and §D3 define what those tasks do |
| A Transaction is never hard-deleted in a living Space; the erasure of a whole Space through the DZ-81 saga is the one exception | `docs/adr/0014-transaction-identity-relink-dedup-pending-merge.md:79` | the cascade from `auth.users` is the only bulk delete of ledger rows (§D3) |
| Terminal notification deliveries go by their table's retention clause, never by a purge of the feature's own; erasure cancels the Plan with the cooling-off refund judged at the request date and deletes the Stripe Customer | `docs/adr/0019-notifications-are-a-matrix-as-data-over-an-outbox-service-mail-sent-only-by-the-api.md:84`; `docs/adr/0020-paid-plans-stripe-billing-price-lock-hosted-only.md:93` | both are clauses or saga steps here (§D1, §D3) |
| On the Pro plan Supabase keeps a project's daily backups for 7 days, and they do not contain Storage objects; Supabase Auth records sign-in events with IP addresses in `auth.audit_log_entries` | [Supabase backups](https://supabase.com/docs/guides/platform/backups); [Supabase Auth audit logs](https://supabase.com/docs/guides/auth/audit-logs) | Vault files are deleted through the Storage API first; a restore replays erasures (§D3); the auth audit log is purged at 90 days (§D2) |
| Storage or access on a User's device needs consent unless an exception applies: strictly necessary for security, statistics on the service's own website with clear information and an opt-out, or adapting how a service appears to the User's choice | [PECR](https://www.legislation.gov.uk/uksi/2003/2426/contents) reg 6 and Sch A1; [ICO guidance, "What are the exceptions?"](https://cy.ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/) | dashboard analytics wait for consent; sumdoor.com is cookieless with an opt-out; display-preference cookies carry an opt-out (§D6) |
| The AI Gateway accepts a per-request zero-data-retention option and a provider allow-list; the Anthropic Files API and Batches are outside zero data retention | [Vercel AI Gateway documentation](https://vercel.com/docs/ai-gateway); [Anthropic documentation](https://docs.anthropic.com) (zero data retention) | one `gatewayOptions()` helper; documents go inline (§D7) |
| PostHog EU keeps events for 1 year on the free plan and 7 years on paid plans, and the window cannot be shortened | [PostHog documentation](https://posthog.com/docs) (data retention) | events carry a uuid and allow-listed fields only, and the person is deleted on `denied` and at erasure (§D6) |

Decision sentences (DZ-81): "Retention is data: every `public`/`private` table comment ends `retention: <json>`; one daily cron, `access.privacy_sweep`, fans out to `access.retention_apply {table}`, whose SECURITY DEFINER functions re-check each row against its clause, Vault objects through the Storage API first; no feature keeps its own purge." "After 7 days `space.erasure_started` cancels any Plan with its cooling-off refund and deletes the Stripe Customer, Provider customers, Vault, the PostHog person, any `<provider>.test_access` record naming the Space and the auth user, whose deletion cascades the Space — complete ≤ 30 d after the request." "Dashboard browser capture starts only after `users.analytics_consent = 'granted'`." "Every call carries `zeroDataRetention: true` plus `team` ZDR; no Files API, Batches, code execution or Covered Models."

## Decisions

### D1 — Every table's comment ends with its retention clause

Implements DZ-81 and D68. Each `public` and `private` table comment ends with `retention: ` followed by one JSON object `{"rules": [ … ], "export": true|false, "export_omit"?: [cols]}`. A rule has:

| Key | Value | Required |
|---|---|---|
| `keep` | `space_life`, `global`, `P<n>D`, `P<n>M` or `P<n>Y` | yes |
| `from` | a timestamp column the duration runs from | with a duration |
| `where` | `{col: 'null' \| 'not_null' \| [values]}` — the rows the rule covers | no |
| `action` | `'delete'` or `{"null": [cols]}` | yes |
| `objects` | a Vault path or path-array column whose files go first | no |
| `keep_latest_per` | a column; the newest row per value is kept whatever its age | no |

Example (`sync_runs`): `retention: {"rules":[{"keep":"P90D","from":"finished_at","keep_latest_per":"connection_id","action":"delete"}],"export":true}`. `export` says whether the table enters the GDPR export (B31/S1 builds the export registry from it) and `export_omit` drops columns from it. Postgres reads the clause with `::jsonb`; `docs:check` reads it with `JSON.parse` and a zod schema. B02/S3's `retention.test.sql` refuses a table without a parseable clause, and the `retention` leg (B03) compares every clause with `docs/PRIVACY.md` §3.

### D2 — One daily sweep applies every clause; no feature purges its own rows

Implements DZ-81 and D66. The cron `access.privacy_sweep` runs daily at 03:30 UTC behind `gatedCron` and fans out to `access.retention_apply {table}`, one task per table with a clause that is not `space_life` or `global` (ADR 0005's `db` concurrency, IDs-only payloads).

- `private.retention_due(rel regclass, rule int, lim int)` (SECURITY DEFINER) returns the due rows' primary keys as text, with their object paths.
- The objects are deleted first, through `internalProcedure` → the Storage API, at most 1,000 per call.
- `private.retention_apply(rel, rule, pks text[])` re-evaluates the clause for each key and acts only on rows still due, so a row that changed since `retention_due` read it is left alone.
- `private.record_retention_run(…)` writes `private.retention_runs(id, relation, rule, cutoff, rows_affected, objects_deleted, started_at, finished_at, status)`, whose own clause is P12M.
- `private.purge_auth_audit(cutoff)` deletes `auth.audit_log_entries` older than the cutoff and refuses any cutoff newer than 90 days.
- None of these functions is granted to `authenticated` or `anon`.
- When crons are off (`SUMDOOR_CRONS_ENABLED`), nothing is deleted.

### D3 — A Space leaves through one erasure saga keyed on one tombstone

Implements DZ-81, ADR 0014 D7's exception, and the erasure steps of DZ-79 and DZ-84. `private.deleted_spaces(space_id, user_id, reason user_request|inactivity, requested_at, erasure_due_at, cancelled_at, providers_done_at, files_done_at, completed_at)` is the tombstone; a request writes it with `erasure_due_at = requested_at + 7 days`. At `erasure_due_at`, `access.erase_space` emits `space.erasure_started`, and these steps run:

| Step | Owner | Action |
|---|---|---|
| `connections.erase_space` | Connections | Salt Edge `DELETE /customers/{id}` (a 404 counts as done); Plaid `/item/remove` per Connection; the `provider_credentials` rows; the `provider_webhooks` rows matching the Space's Provider refs and Inbox slug; stamps `providers_done_at` |
| `documents.erase_space` | Inbox & Documents | the Storage API deletes `vault/{space}/`, which holds every object the Space owns, its Merchant override logos (`space_merchant_overrides.logo_path`, DZ-75) included; stamps `files_done_at` |
| Plan | Access (billing) | the Plan is cancelled with ADR 0020 D6's cooling-off refund, judged at the request date, and the Stripe Customer is deleted (DZ-79) |
| Analytics | Access | the PostHog person is deleted |
| Platform | Platform | any `<provider>.test_access` record naming the Space is deleted, with a `platform_audit` row whose actor is `system` — the one writer of that record besides the superadmin door (DZ-84); `private.redact_platform_audit(space_id)` |
| Auth | Access | `private.erase_auth_user(user_id)` — SECURITY DEFINER, EXECUTE for `sumdoor_api` only — refuses unless the tombstone is due with `providers_done_at` and `files_done_at` set; the `auth.users` delete cascades through `users` and `spaces` to every Space row; the saga stamps `completed_at` and emits `space.erased` |

> **Amended 2026-10-09 by B02/S1 — who executes `private.erase_auth_user(user_id)` (DS-72).** Replaced, in the Auth row: “SECURITY DEFINER, EXECUTE for `sumdoor_api` only”. A reader who trusted it would grant EXECUTE to `sumdoor_api`, which since B02/S1 holds no privilege in its own name and acts only after `SET LOCAL ROLE` (ADR 0009 §D4 as amended by B02/S1, DS-72); the API calls the function on a service rung, as `sumdoor_service`, so it is executable by `sumdoor_service` only. Source: PR #239; DS-72, ratified by DZ-85.

The saga completes ≤ 30 days after the request. The tombstone's own clause nulls its ids 90 days after `completed_at`, deletes the dated row after 6 years, and deletes a cancelled row 90 days after `cancelled_at`. `private.reapply_erasures()`, run by the owner after any restore, re-deletes the Space rows, the auth users and the restored `storage.objects` metadata of every tombstone still holding ids.

### D4 — Deletion is its own scope, with a grace that suspends and never revokes

Implements DZ-81 and ADR 0006 D5. The scope `profile.delete` is in neither the `read` nor the `all` alias and is never OAuth-grantable; it goes on a PAT only when ticked, and the dashboard session holds it. It covers `profile_delete`, which takes a confirm token (ADR 0006 D6), and `profile_delete_cancel`. During the grace, API keys, OAuth tokens, syncs and the Inbox address are suspended, not revoked; the Plan is set to cancel at period end (ADR 0020 D6); every Door answers `SPACE_DELETION_PENDING` (403) except `profile_get`, `profile_delete_cancel`, `exports_create` and `exports_status`, and `POST /chat` checks this gate first (DZ-74); the portal-only `privacy.analytics_consent` also stays open, so consent can be withdrawn during the grace (ADR 0006 D7). Cancel restores everything, `cancel_at_period_end` included.

### D5 — 24 months' inactivity takes the same path

Implements DZ-81. `spaces.last_active_at date` is written at most once a day by the principal resolver, for sessions, API keys and OAuth tokens, never for Trigger runs. `space_inactivity_warned` (a `locked_on` security notice, DZ-76) goes at T−30 days and T−7 days before the 24-month mark. At 24 months, unless a paid Plan is active, the tombstone is written with reason `inactivity` and `erasure_due_at = now()`, and §D3 runs.

### D6 — Browser analytics wait for consent; server events carry a uuid

Implements DZ-81 and D62.

- `users.analytics_consent unset|granted|denied` (default `unset`) and `analytics_consent_at`, set through a portal-only control (Settings › Privacy, B31/S8b).
- Dashboard posthog-js starts with `opt_out_capturing_by_default: true` and `persistence: 'memory'`, with autocapture, session replay and heatmaps off, and captures nothing until consent is `granted`.
- sumdoor.com uses the PostHog project `sumdoor-web` with `cookieless_mode: 'always'`, `person_profiles: 'never'` and a footer notice with an opt-out (PECR Sch A1 ¶5).
- Server events pass per-event `.strict()` zod allow-lists (door, tool, scope, status, code, duration_ms, client_kind, via, requestId) with `distinct_id = users.id`; on `denied` they stop and the PostHog person is deleted.
- Sentry's browser capture runs under Sch A1 ¶4(2)(d).
- Display-preference cookies (`sumdoor_home_layout`, the table-settings cookie, theme) rely on the appearance exception, with an opt-out in Settings › Privacy that clears them and stops writing them.

> **Amended 2026-10-10 by B02/S2 — how `unset` is stored.** Replaced: “`users.analytics_consent unset|granted|denied` (default `unset`)”. A reader who trusted it would compare the column with `'unset'`, or expect a not-null column with that default, and match no row. What holds: the column is `text null check (analytics_consent in ('granted','denied'))` with no default, as B02's contract row spells it; `unset` is the state of a User who has not answered and is stored as null. Source: `docs/product/blocks/B02.md` (Contracts › `users`, `spaces`); `packages/supabase/supabase/tests/spaces.test.sql`; PR #240.

### D7 — Every model call is zero-retention, inline and anonymous

Implements DZ-81 and D36. One helper, `gatewayOptions()`, sets `zeroDataRetention: true` and `only ⊆ [anthropic, claudeaws]` on every AI Gateway call, and the Gateway's account-wide ZDR setting (Vercel's `team` setting) is on for Sumdoor's own account. Sumdoor never uses the Files API, Batches, code execution, programmatic tool calling or Covered Models (`claude-fable-*`, `claude-mythos-*`). Documents are sent inline as base64 document or image blocks (B19/S4). Prompts and Gateway metadata carry no email, user id or Space id.

### D8 — Logs and errors carry ids, never people

Implements DZ-81 and D62. The pino `redact` list removes secrets and personal fields; request logs carry route templates, never raw paths, and no client IP; logs keep ids only and live ≤ 30 days. Sentry runs with `sendDefaultPii: false`, a scrubbing `beforeSend` and no Replay.

### D9 — One cipher for every secret column

Implements DZ-81 and ADR 0009 D3. AES-256-GCM with a fresh 12-byte IV and AAD = `<primary key>:<column>:<key_version>`, so a ciphertext copied to another row or column fails to decrypt. Rotation is yearly through `SUMDOOR_ENCRYPTION_KEY_NEXT`, with the old key in offline escrow until every row is re-encrypted. It covers `private.provider_credentials` and `webhook_endpoints.secret`.

### D10 — Access is minimised at the edges

Implements DZ-81 and D68.

- Supabase enforces SSL; the Fly API connects with `verify-full`.
- `private.strip_oauth_profile()`, a trigger on `auth.users` and `auth.identities`, removes name and picture keys from OAuth profile data, once R21 confirms no sign-in flow needs them.
- `users.full_name` holds only what the User types.
- `users.avatar_path` is removed.
- `users.terms_version` and `terms_accepted_at` are added (written by B25/S10's `terms` step, DZ-77); no date of birth is stored.

## Consequences

- Easier: a reviewer reads a table's lifetime where its columns are declared; one run log shows what was deleted and when; erasure is one saga whose last step refuses to run early; a restore cannot bring an erased Space back; a new processor or market changes `docs/PRIVACY.md`, not code.
- Harder: every migration that adds a table writes a clause and a `docs/PRIVACY.md` §3 row in the same PR; a clause change on a live table is a new migration; the saga depends on Salt Edge, Plaid, Stripe, Storage and PostHog answering, so a stuck step holds the auth user until it is retried; dashboard analytics are blind for every User who never answers.
- Forbidden: a feature-owned purge job or `DELETE … WHERE created_at <` outside `private.retention_apply`; deleting `auth.users` before the tombstone's outside steps are stamped; revoking keys or tokens at a deletion request; posthog-js persistence before `granted`; a Gateway call built without `gatewayOptions()`; the Files API or Batches; an email, user id or Space id in a prompt or Gateway metadata; a client IP in a log line.
- Migrations: B02 — `retention.test.sql`, the clause on every base table, `users.analytics_consent`, `analytics_consent_at`, `terms_version`, `terms_accepted_at`, `spaces.last_active_at`, `users.avatar_path` dropped; B31 — `private.retention_*`, `private.retention_runs`, `private.deleted_spaces`, `private.erase_auth_user`, `private.redact_platform_audit`, `private.reapply_erasures`, `private.purge_auth_audit`, `private.strip_oauth_profile`; every later table carries its clause from its first migration.
- Tests that prove it: `retention.test.sql` (B02/S3: a table without a parseable clause fails); the `retention` leg of `docs:check` (B03: clauses equal `docs/PRIVACY.md` §3); pgTAP for `private.retention_apply` (a row updated after `retention_due` is skipped; `keep_latest_per` keeps the newest `sync_runs` row) and for `private.purge_auth_audit` (a cutoff newer than 90 days is refused); `erase-space.test.ts` (a fixture Space with a Salt Edge customer, a Plaid Connection, Vault files, a Stripe Customer and a Test-access record ends with every outside call made, `erase_auth_user` refused until `providers_done_at` and `files_done_at` are set, and no row left under its `space_id`); `reapply-erasures.test.sql` (a restored Space is re-deleted); a persona test that every Door but the allowlist answers `SPACE_DELETION_PENDING` during the grace; `analytics-consent.test.ts` (no capture call before `granted`; server events stop on `denied`); the `model-ids` leg also fails a Gateway call without `gatewayOptions()`; `cipher.test.ts` (a ciphertext moved to another row fails AAD); `log-redaction.test.ts` (fixture emails, tokens and amounts never reach a log line).
- Landed by: B02 (§D1's gate and base clauses, §D10's columns), B03 (the `retention` leg), B04 (§D8's logger and Sentry setup), B07 (the `activities` clauses), B19 (the Inbox clauses and §D7's inline documents), B24 (the `chats` clause and `gatewayOptions()`), B25 (the `terms` step), B31 (§D2–§D6, §D9's rotation, §D10's OAuth strip).

## Alternatives considered

- **A purge inside each feature.** Rejected: windows drift from their tables, nothing proves a purge ran, and each feature re-learns Storage deletion.
- **A retention registry in TypeScript.** Rejected: it drifts from the schema it describes; a table comment travels with the table, and pgTAP and `docs:check` both read it.
- **Hard delete at the request.** Rejected: an accidental or coerced deletion would be irreversible; a 7-day grace that suspends access, then erasure, still completes inside a month.
- **Revoking keys and tokens at the request.** Rejected: a cancelled deletion must restore the Space exactly, so access is suspended, never revoked.
- **A soft-deleted Space kept for ever.** Rejected: storage limitation; the tombstone keeps ids for 90 days only, to replay erasures after a restore.
- **Dashboard analytics under legitimate interests or implied consent.** Rejected: PECR requires consent for non-exempt storage on the device; the website's cookieless statistics are the exempt case.
- **The Anthropic Files API or Batches for documents.** Rejected: neither is covered by zero data retention.

## Open questions

| Ticket | Question | Default until answered | Decide by |
|---|---|---|---|
| R18 | Does any sign-in flow need the OAuth name or picture, and does Plaid act as an independent controller for its end-user data? | §D10's strip ships off until R18 confirms; `docs/PRIVACY.md` §1 lists Plaid as an independent controller | before B31/S8 |
| T23 | ICO registration number and the processors' DPA transfer terms | the fee is paid before public traffic; `docs/PRIVACY.md` §4 marks each transfer row unconfirmed | before B25/S10 |
| T18 | GDPR Art 27 representative for EEA Users | no EEA market opens until one is named (`module-map.md` §4 gate d) | before the first EEA route |
| — | DPIA and TRA sign-off | drafted in B31/S8b; signed before the first non-owner User | before the first non-owner invitation |

> **Note 2026-11-16, S0 — T23's ICO registration number is answered.** The owner gave the number `ZB690438` for Comonad Limited on 2026-11-16, and `docs/PRIVACY.md` §1 records it. The processors' DPA transfer terms stay open under T23 (#226). Source: PR #463.
