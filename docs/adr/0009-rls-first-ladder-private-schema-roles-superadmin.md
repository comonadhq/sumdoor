# 0009 — Every door runs inside an RLS transaction on a seven-rung procedure ladder; credentials and KYC live in `private` behind the missing grant; `nech_api` and `nech_jobs` are the only runtime roles; Platform Admin writes go through one audited door, and merchant review rides it as doors behind `merchants.admin`

- **Status:** Proposed · lands B02 (ladder and doors B05; KYC step B16; merchant review doors B18)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D20 (RLS-first), D34 (superadmin plane), D38 (merchant review as doors), D49 (Partner KYC in `private`), D18 (owner-only superadmin)
- **Builds on:** 0004 (tenancy = `spaces`), 0005 (jobs model, roles, per-runtime secrets), 0006 (doors registry)
- **Context:** Access · Platform · Agentic (every door of every context passes through this ladder)

## Context

**What:** where tenancy is enforced, which Postgres role each runtime holds, where the crown jewels (provider tokens, API keys, OAuth tokens, Salt Edge customer ids, KYC) live, and how Nech's one Platform Admin writes global data. **Why:** the fork enforces tenancy in application code over a service-role client, so its RLS policies are never exercised; its Trigger tasks ship bank tokens into a third-party cloud; and the owner must curate the merchant directory from Claude and the CLI without a second application. **How:** port shocking-energy's one-statement RLS context into cadae's procedure ladder, keep the `private` schema with no `authenticated` grant, split the API and jobs onto two Postgres roles that never hold the service key, and port cadae's audited superadmin door minus act-as.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| midday's tRPC init opens a service-role Postgres client and gates on `withTeamPermission` backed by a Redis cache | `midday:apps/api/src/trpc/init.ts@e5f45ed0d:112-126`, `trpc/middleware/team-permission.ts:3` | tenancy is application code; RLS is dead weight — ADAPT, never KEEP |
| REST auth imports Redis-backed caches | `midday:apps/api/src/rest/middleware/auth.ts@e5f45ed0d:4-5` | bearer dispatch kept, caches move behind `packages/cache` (B05) |
| 50 of 106 `pgPolicy()` declarations are name-only stubs; the helper `private.get_teams_for_authenticated_user()` exists only in midday's hosted project | `midday:packages/db/src/schema.ts@e5f45ed0d:514,580,632` | Nech authors a fresh base (ADR 0003) with `private.space_ids_for_user()` |
| midday bank tasks read `bank_connections.access_token` under the service role and pass full rows to child tasks | `midday:packages/jobs/src/tasks/bank/sync/connection.ts@e5f45ed0d:40,86`, `sync/account.ts:199` | the service key must never reach Trigger (ADR 0005 D3); tokens decrypt only in the Fly API |
| shocking-energy sets the RLS context in one statement, every value a bound parameter, inside a transaction, and hands the transaction down as `ctx.db` | `shocking-energy:apps/api/src/trpc/middleware/rls.ts:43-57`, `rls-context.ts` | the mechanism of `spaceProcedure` |
| cadae's ladder: `publicProcedure`, `privateProcedure`, `asService`, `rowScoped`, `hotelProcedure` | `cadae:apps/api/src/trpc/init.ts:285,308,324,851,983` | ported; `orgProcedure`/`hotelProcedure` collapse into `spaceProcedure` because a Space is the only tenant |
| cadae's superadmin door: `runOnPlatformDoor`, `auditedWrite`, commit refused without the tee | `cadae:apps/api/src/services/platform/audit.ts:157,376`; cadae ADR 0012 D3 | ported minus act-as (D34) |
| "The missing grant is the control" | cadae ADR 0007 | holds only while no runtime holds `service_role` or the owner `postgres` URL (CI's `migrate` only) |
| A Supabase passkey sign-in issues `aal1`: `IsAAL2Claim()` counts only TOTP, phone, `mfa/webauthn` and recovery codes; the WebAuthn MFA factor is off by default, `@experimental` in supabase-js and a separately billed add-on with no published price | [R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md) findings 2–4 | AAL2 for §D6's rung and the credential views comes from TOTP; passkeys stay a flagged first factor (D13, B34) |

Decision sentences: D20 "every door runs in a tx with `set_config(request.jwt.claims)`; service-role only in jobs + audited superadmin door; pgTAP per table"; D34 "`private.platform_admin` + `superAdminProcedure` audited door + `(admin)` route group, AAL2, no act-as"; D38 "merchant review exposed as doors (scope `merchants.admin`, `superAdminProcedure('governance')`, `platform_audit` tee)"; D49 "`private.user_kyc` … no `authenticated` grant, GDPR export/delete cascade".

## Decisions

### D1 — Every door runs inside an RLS transaction

Implements D20. `spaceProcedure` opens a transaction on the `nech_api` connection, executes one statement that sets `request.jwt.claims`, `request.jwt.claim.sub` and `SET LOCAL ROLE authenticated` from the resolved principal (shocking-energy's `rlsContextStatement`), sets `statement_timeout = 25s`, and passes the transaction as `ctx.db`. tRPC, REST `/v1`, MCP and the CLI all reach one procedure, so the four doors share one tenancy check: the policy `space_id IN (SELECT private.space_ids_for_user())` with `(select auth.uid())` initPlan caching and a leading `space_id` index on every Space table. A principal is a Supabase JWT (`eyJ…`), an OAuth token (`nech_at_…`) or an API key (`nech_pat_…`, ADR 0011 D4); the claims statement carries the principal's user id in every case, so a token never sees more than its owner.

### D2 — The ladder has seven rungs, each with one connection mode and one refusal

Implements D20 and D34. Ported from `cadae:apps/api/src/trpc/init.ts`, not from midday's init.

| Rung | Connection | Admits | May touch | Refuses with |
|---|---|---|---|---|
| `publicProcedure` | none, or `nech_api` read of non-tenant data | anyone | `/.well-known/*`, `/health*`, OAuth metadata | — |
| `privateProcedure` | `nech_api`, no transaction yet | a resolved principal with scopes | nothing tenant-scoped | `401` |
| `spaceProcedure` | RLS transaction (§D1) | the principal's own Space | every `public` Space table through RLS | `403`, byte-identical |
| `rowScoped(load)` | loader via `asService` reads the row's `space_id`; then the RLS transaction for that Space | id-addressed doors (`/v1/transactions/{id}`) | the row's Space only | `403`, byte-identical for missing vs foreign row |
| `privilegedProcedure` | `nech_api` service transaction (RLS off), `app.audit_actor_id` GUC | a Space-scoped caller for a named reason: mint an API key, store a provider credential, read KYC for Salt Edge customer creation | `private.*` rows of the caller's own Space; every write audited | commit refused without an audit row |
| `internalProcedure` | `x-internal-key`; service transaction | Trigger → API calls from `apps/jobs` carrying ids only | decrypts provider tokens in-process, never returns them | `401` |
| `superAdminProcedure(capability)` | service transaction + `app.audit_actor_id`; AAL2 required | a `private.platform_admin` row holding the bit | globals and any Space, each write through `auditedWrite` | `403 CAPABILITY_REQUIRED`; commit refused without the tee |

A raw `privateProcedure` on an id-addressed path, or a `spaceProcedure` that accepts a `spaceId` input, is a review finding: the Space is derived from the principal or the row, never from input.

### D3 — The `private` schema holds every secret and is reachable only through the service rungs

Implements D20, D49 and ADR 0005's secrets table. `private` is excluded from PostgREST (`[api] schemas` in `packages/supabase/supabase/config.toml`); no table grant to `anon` or `authenticated`; schema `USAGE` and function `EXECUTE` granted to `authenticated` only so policies can call helpers.

| Table | Holds | Written by |
|---|---|---|
| `private.platform_admin(user_id, capabilities ⊂ {governance, support}, granted_at, granted_by)` | who may use the superadmin door | seed locally; `tooling/auth/mint-user.ts` on hosted (B04/S2); `superadmin.admins.*` (B31) |
| `private.platform_audit` | the employee behind every superadmin write; no FK, outlives the user | `auditedWrite` tee |
| `private.user_kyc` | §D5 | `privilegedProcedure` from the bank-connect identity step |
| `private.api_keys(hash, prefix nech_pat_, scopes[], disabled_tools[], last_used_at, revoked_at)` | API keys (ADR 0011 D4) | `privilegedProcedure` |
| `private.oauth_clients / oauth_codes / oauth_tokens` (`resource` on codes and tokens) | OAuth 2.1 AS state; `resource` present from B02 (ADR 0011 D3) | `privilegedProcedure` |
| `private.provider_credentials(connection_id, access_token_enc, …)` | AES-256-GCM provider tokens (`NECH_ENCRYPTION_KEY`) | `internalProcedure` / `privilegedProcedure` |
| `private.saltedge_customers(space_id, customer_id)` | Salt Edge Partner customer id per Space | `privilegedProcedure` |
| `private.platform_settings(key, value jsonb, updated_by, updated_at)` | keyed, non-secret platform facts: the Salt Edge Test-clock dates and the ≤ 100 Test Connection counter (ADR 0008 D3) | `superAdminProcedure`; table B02, rows from B16 |

Credential views in the dashboard sit behind restrictive aal2 policies; decryption happens only inside the Fly API; the declarative diff does not emit schema-level grants, so each `private` migration appends them by hand (`new-table-with-grants` skill).

### D4 — Five Postgres roles, two of them runtime roles

Implements ADR 0005's per-runtime secrets and D20's "service-role only in jobs + audited door" — tightened: jobs get their own role, not the service key.

| Role | Runtime | Reaches | Never |
|---|---|---|---|
| `authenticated` | dashboard `supabase-js` with the user JWT; inside `spaceProcedure` via `SET LOCAL ROLE` | `public` through RLS; Storage signed URLs; Realtime broadcast under the `realtime.messages` policy (`NN_realtime.sql`) | `private.*`; a Postgres URL (none exists on Vercel — `env-inventory` gate) |
| `nech_api` | Fly API only | `SET ROLE authenticated`; service transactions on the `privileged`, `internal` and `superAdmin` rungs | Vercel, Trigger, CI |
| `nech_jobs` | Trigger (`apps/jobs`) | `public` Space tables with RLS bypass; `private.*` only through SECURITY DEFINER functions enumerated in `NN_roles.sql` | `SUPABASE_SECRET_KEY`, `NECH_ENCRYPTION_KEY`, a provider token (jobs pass `connection_id` to `internalProcedure`) |
| `postgres` (owner) | CI `migrate` job only — the owner `postgres` URL `SUPABASE_DB_URL` (`supabase db push`, read-back, `ALTER ROLE … PASSWORD`; `docs/DEPLOYMENT.md` §5.4) | everything | any runtime environment; a laptop |
| `service_role` | owner-run `tooling/auth/mint-user.ts` only (Supabase Admin API, B04/S2) | everything | any runtime environment; CI |

### D5 — KYC is collected lazily into `private.user_kyc` and leaves with the Space

Implements D49 and D25. `private.user_kyc(user_id, full_name, date_of_birth, citizenship_code, type_of_account, eula_accepted_at, collected_at)` is written by the onboarding step "bank-connect identity", shown only when the chosen Provider is `saltedge` and only on the first Connection; Salt Edge `POST /customers` reads it through `privilegedProcedure`. The GDPR export includes it; Space deletion cascades to it, to `DELETE /customers/{id}` and to Plaid `/item/remove`. No door returns it after collection; the settings page shows "identity on file (collected <date>)" and a re-collect action.

### D6 — Platform Admin authority is a `private.platform_admin` row; every global write goes through `superAdminProcedure`; no act-as

Implements D34 and D18. `superAdminProcedure(capability)` branches off `privateProcedure`, requires `private.is_platform_admin()`, `private.has_platform_capability(capability)` and AAL2, opens a service transaction with `app.audit_actor_id = <user>`, and refuses to commit unless each write passed `auditedWrite()` — which tees `private.platform_audit` (the human) and, for Space-facing consequences, a Space `activities` audit-band row with `actor_kind = 'platform'`, `actor_id NULL`, shown as "Nech". Globals — `merchants*`, `institutions`, `securities*`, `fx_rates`, `currencies`, global `categories` — are readable by `authenticated` under RLS and writable only through this door or `nech_jobs` system jobs on the tables ADR 0005 D3 names (`platform.sync_institutions` → `institutions`, `fx.daily` → `fx_rates`, the price fetch → `security_prices`); `merchants.sync_logo` writes Merchant logos through `internalProcedure`, never as `nech_jobs` (ADR 0005 D3, D7). The dashboard's `(admin)` route group (`apps/dashboard/src/app/[locale]/(admin)/admin/{merchants,submissions,audit}`) is fail-closed server-side and never bounces a Platform Admin to onboarding. There is no act-as: a Platform Admin reads another Space never, and the owner is the only Platform Admin in V1 (D18).

### D7 — Merchant review is a set of doors behind `merchants.admin`

Implements D38. `merchants_review_queue`, `merchants_approve`, `merchants_reject` (and `merchant_submissions` moderation) are registry doors mounted on `superAdminProcedure('governance')` with the §D6 tee and a notice to the submitter; they ship on tRPC, REST, MCP and CLI like any door, filtered by the scope `merchants.admin`. That scope is **non-grantable to third parties**: `expandScopes('all')` never yields it; an OAuth client cannot request it; it may be minted onto an API key only by a principal who is a Platform Admin, and the key is refused at resolve the moment the row is gone. The `(admin)` pages call the same doors.

### D8 — pgTAP per table and a five-persona review prove it

Implements D20 "pgTAP per table". `packages/supabase/supabase/tests/*.sql` asserts, for every Space table: another user's JWT sees zero rows and cannot insert; `authenticated` cannot select from `private.*`; `nech_jobs` cannot select from `private.*` except through the enumerated SECURITY DEFINER functions; `authenticated` cannot write a global. `tooling/persona-review` (skill) runs the same doors as owner / other user / scoped token / Platform Admin / `nech_jobs`.

## Consequences

- Easier: one tenancy check for four doors; a persona test is a table; "who did this" is one audit row; a leaked `nech_jobs` URL exposes no secret.
- Harder: every `private` migration hand-appends grants; a job that needs a token calls the API; every Platform Admin feature imports the door and names a capability.
- Forbidden: a Postgres URL on Vercel; `service_role` on Fly or Trigger; `OR is_platform_admin()` in a write policy; a `users` flag for admin authority; a `spaceId` input; a global write outside §D6; act-as; an employee name on a user-visible row.
- Migrations: B02 (`NN_roles.sql`, `NN_private.sql` with the eight tables of §D3, `NN_realtime.sql`, helpers `space_ids_for_user`, `is_platform_admin`, `has_platform_capability`, `record_platform_operation`); B16 (`user_kyc` reads); B18 (merchant doors).
- Tests: pgTAP suite (B02) — `private_no_authenticated_grant`, `jobs_role_no_private`, `space_isolation_<table>`, `globals_write_refused`; `apps/api/src/trpc/ladder.test.ts` — byte-identical 403 (missing vs foreign row, JWT vs PAT), commit refused without audit row (`privileged`) and without tee (`superAdmin`), `CAPABILITY_REQUIRED`; `tooling/env-inventory.test.ts` — Vercel carries no `DATABASE_*`/`SUPABASE_SECRET_KEY`, Trigger carries no `NECH_ENCRYPTION_KEY`; `merchants.admin` absent from `expandScopes('all')` and from every third-party OAuth grant.

## Alternatives considered

- **Keep midday's service-role client + `withTeamPermission`.** Rejected: RLS never exercised; a bug in one query is a cross-tenant leak; Redis dependency Nech does not run.
- **Service role on Trigger with IDs-only payloads.** Rejected: the role, not the payload, is the exposure; `nech_jobs` costs one migration.
- **`OR is_platform_admin()` in write policies.** Rejected (cadae ADR 0012): un-audited, and a token minted by the admin would inherit it.
- **Portal-only merchant review.** Rejected (D38): the owner curates from Claude and the CLI; the door is audited either way.
- **Act-as for support.** Rejected: single-user product; a privacy liability with no customer to support in V1.

## Open questions

- R8 — settled by [R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md): passkeys as MFA are not GA on Supabase and have no published timeline, and a passkey sign-in yields only `aal1`. D13 stands: passkeys are a flagged first factor (B34; supabase-js ≥ 2.105; RP ID `nech.ai`, set once and never changed, because changing it breaks every enrolled passkey), and AAL2 for the superadmin rung and the credential views comes from TOTP. B34 re-checks WebAuthn MFA's status and add-on price at kickoff.
- G10 (#161) / R15 — Trigger residency: [R15](https://github.com/nech-ai/nech/blob/research/trigger-dev-residency/docs/research/trigger-dev-residency.md) finds that Trigger Cloud keeps payloads, outputs and logs in AWS us-east-1 whatever the compute region, and recommends accepting it with `eu-central-1` compute and IDs-only payloads. If the owner rules for full residency, `nech_jobs` moves with the tasks to whatever runtime G10 picks (R15 names a Fly worker group as cheaper and better suited than self-hosted Trigger); the role design does not change.
- G13 (#176) — KYC minimisation: research reports that Salt Edge Partner needs only a verified email at customer creation. Adopting that would shrink §D5's `private.user_kyc` fields and amend D49, which is the owner's call; until G13 rules, §D5 stands as written.
- The SECURITY DEFINER set for `nech_jobs` is enumerated beside the role and may only grow by a migration that names the calling task; v0 (B02) grants none, and the first, if a task needs one, lands with B17 (default: none — jobs reach credentials through `internalProcedure` with a `connection_id`).
