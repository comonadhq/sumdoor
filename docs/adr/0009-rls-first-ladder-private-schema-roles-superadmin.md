# 0009 — Every door runs inside an RLS transaction on a seven-rung procedure ladder; credentials and Provider customer records live in `private` behind the missing grant, and nothing is stored without a stated purpose; `nech_api` and `nech_jobs` are the only runtime roles; Platform Admin writes go through one audited door, and merchant review rides it as doors behind `merchants.admin`

- **Status:** Proposed · lands B02 (ladder and doors B05; Salt Edge EULA step B16; merchant review doors B18)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D20 (RLS-first), D34 (superadmin plane), D38 (merchant review as doors), D49 as amended by D68 (data minimisation: the Salt Edge Partner customer is a verified email and an EULA timestamp in `private`), D18 (owner-only superadmin); DZ-68
- **Amended:** 2026-10-08 by DZ-68 — §D3 drops the identity record and adds `eula_accepted_at` to `private.saltedge_customers`; §D5 becomes the data-minimisation rule, enforced on every `public` and `private` column by `purpose.test.sql`; the G13 (#176) open question is closed; 2026-10-08 by DZ-72 — Context, §D1, §D2 and Alternatives restated on Nech's own terms, no other decision changed
- **Builds on:** 0004 (tenancy = `spaces`), 0005 (jobs model, roles, per-runtime secrets), 0006 (doors registry)
- **Context:** Access · Platform · Agentic (every door of every context passes through this ladder)

## Context

**What:** where tenancy is enforced, which Postgres role each runtime holds, where the crown jewels (Provider tokens, API keys, OAuth tokens, Salt Edge customer ids) live, what Nech stores about a User at all, and how Nech's one Platform Admin writes global data. **Why:** tenancy enforced in application code over a service-role client leaves every RLS policy unexercised, so one query bug is a cross-Space leak; a job runtime that holds the service key carries that reach into a third-party cloud (ADR 0005); a field kept without a purpose is a liability with no benefit; and the owner must curate the merchant directory from Claude and the CLI without a second application. **How:** set the RLS context in one bound-parameter statement inside the transaction every door runs in, on a procedure ladder whose rungs each have one connection mode and one refusal; keep the `private` schema with no `authenticated` grant; split the API and jobs onto two Postgres roles that never hold the service key; store only fields with a documented purpose; and give Platform Admin writes one audited door with no act-as.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| Postgres skips every RLS policy for a role with `BYPASSRLS` (Supabase's `service_role`) and for a table's owner unless the table is `FORCE ROW LEVEL SECURITY` | PostgreSQL documentation (row security policies); Supabase documentation (API keys and roles) | tenancy holds only when a door runs as `authenticated` (§D1); every Space table is `FORCE` RLS; the service rungs are the only RLS-off paths (§D2) |
| A Supabase JWT carries user-editable claims (`user_metadata`, `email`); `set_config(name, value, true)` is transaction-local, and `set_config('role', …, true)` is `SET LOCAL ROLE` | PostgreSQL documentation (`set_config`); Supabase documentation (JWT claims) | §D1's context is one statement with every value a bound parameter, never spliced into SQL text, inside the door's transaction |
| Trigger Cloud stores payloads, outputs, tags, metadata and logs in AWS us-east-1 whatever the compute region | [R15](https://github.com/nech-ai/nech/blob/research/trigger-dev-residency/docs/research/trigger-dev-residency.md) findings 1–8 | the service key and Provider tokens never reach Trigger (ADR 0005 D3, D7); jobs run as `nech_jobs` (§D4) |
| A Salt Edge Partner `POST /customers` requires only a verified email; the identity fields it accepts (full name, date of birth, citizenship and the like) are optional | [R2](https://github.com/nech-ai/nech/blob/research/saltedge-unknowns/docs/research/saltedge-unknowns.md) finding 9 | §D5: Nech holds the verified email and an EULA timestamp, nothing more (DZ-68) |
| "The missing grant is the control" | D20; `AGENTS.md` §6 | holds only while no runtime holds `service_role` or the owner `postgres` URL (CI's `migrate` only) |
| A Supabase passkey sign-in issues `aal1`: `IsAAL2Claim()` counts only TOTP, phone, `mfa/webauthn` and recovery codes; the WebAuthn MFA factor is off by default, `@experimental` in supabase-js and a separately billed add-on with no published price | [R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md) findings 2–4 | AAL2 for §D6's rung and the credential views comes from TOTP; passkeys stay a flagged first factor (D13, B34) |

Decision sentences: D20 "every door runs in a tx with `set_config(request.jwt.claims)`; service-role only in jobs + audited superadmin door; pgTAP per table"; D34 "`private.platform_admin` + `superAdminProcedure` audited door + `(admin)` route group, AAL2, no act-as"; D38 "merchant review exposed as doors (scope `merchants.admin`, `superAdminProcedure('governance')`, `platform_audit` tee)"; D68 (amends D49) "Store nothing without a reason. For the Salt Edge Partner path Nech holds only what Salt Edge requires: the User's verified email (already in Supabase Auth) and the Salt Edge EULA acceptance timestamp … every stored field has a documented purpose; a field without one is not collected".

## Decisions

### D1 — Every door runs inside an RLS transaction

Implements D20. `spaceProcedure` opens a transaction on the `nech_api` connection, executes one statement — `select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('role', $3, true), set_config('statement_timeout', '25s', true)` (`rlsContextStatement` in `apps/api/src/trpc/middleware/rls-context.ts`) — with every value a bound parameter, because the claims carry user-editable fields; the role bound is always `authenticated`. The statement timeout is set here because the connection logs in as `nech_api` and switches role per transaction, so the role's own timeout never applies. The transaction is passed down as `ctx.db`. tRPC, REST `/v1`, MCP and the CLI all reach one procedure, so the four doors share one tenancy check: the policy `space_id IN (SELECT private.space_ids_for_user())` with `(select auth.uid())` initPlan caching and a leading `space_id` index on every Space table. A principal is a Supabase JWT (`eyJ…`), an OAuth token (`nech_at_…`) or an API key (`nech_pat_…`, ADR 0011 D4); the claims statement carries the principal's user id in every case, so a token never sees more than its owner.

### D2 — The ladder has seven rungs, each with one connection mode and one refusal

Implements D20 and D34. Every rung is a procedure builder in `apps/api/src/trpc/init.ts`; a door picks exactly one.

| Rung | Connection | Admits | May touch | Refuses with |
|---|---|---|---|---|
| `publicProcedure` | none, or `nech_api` read of non-tenant data | anyone | `/.well-known/*`, `/health*`, OAuth metadata | — |
| `privateProcedure` | `nech_api`, no transaction yet | a resolved principal with scopes | nothing tenant-scoped | `401` |
| `spaceProcedure` | RLS transaction (§D1) | the principal's own Space | every `public` Space table through RLS | `403`, byte-identical |
| `rowScoped(load)` | loader via `asService` reads the row's `space_id`; then the RLS transaction for that Space | id-addressed doors (`/v1/transactions/{id}`) | the row's Space only | `403`, byte-identical for missing vs foreign row |
| `privilegedProcedure` | `nech_api` service transaction (RLS off), `app.audit_actor_id` GUC | a Space-scoped caller for a named reason: mint an API key, store a provider credential, create the Salt Edge Partner customer and record EULA acceptance | `private.*` rows of the caller's own Space; every write audited | commit refused without an audit row |
| `internalProcedure` | `x-internal-key`; service transaction | Trigger → API calls from `apps/jobs` carrying ids only | decrypts provider tokens in-process, never returns them | `401` |
| `superAdminProcedure(capability)` | service transaction + `app.audit_actor_id`; AAL2 required | a `private.platform_admin` row holding the bit | globals and any Space, each write through `auditedWrite` | `403 CAPABILITY_REQUIRED`; commit refused without the tee |

A raw `privateProcedure` on an id-addressed path, or a `spaceProcedure` that accepts a `spaceId` input, is a review finding: the Space is derived from the principal or the row, never from input.

### D3 — The `private` schema holds every secret and is reachable only through the service rungs

Implements D20, D49 as amended by D68, and ADR 0005's secrets table. `private` is excluded from PostgREST (`[api] schemas` in `packages/supabase/supabase/config.toml`); no table grant to `anon` or `authenticated`; schema `USAGE` and function `EXECUTE` granted to `authenticated` only so policies can call helpers.

| Table | Holds | Written by |
|---|---|---|
| `private.platform_admin(user_id, capabilities ⊂ {governance, support}, granted_at, granted_by)` | who may use the superadmin door | seed locally; `tooling/auth/mint-user.ts` on hosted (B04/S2); `superadmin.admins.*` (B31) |
| `private.platform_audit` | the employee behind every superadmin write; no FK, outlives the user | `auditedWrite` tee |
| `private.api_keys(hash, prefix nech_pat_, scopes[], disabled_tools[], last_used_at, revoked_at)` | API keys (ADR 0011 D4) | `privilegedProcedure` |
| `private.oauth_clients / oauth_codes / oauth_tokens` (`resource` on codes and tokens) | OAuth 2.1 AS state; `resource` present from B02 (ADR 0011 D3) | `privilegedProcedure` |
| `private.provider_credentials(connection_id, access_token_enc, …)` | AES-256-GCM provider tokens (`NECH_ENCRYPTION_KEY`) | `internalProcedure` / `privilegedProcedure` |
| `private.saltedge_customers(space_id, customer_id, eula_accepted_at, created_at …)` | the Salt Edge Partner customer id per Space and when the User accepted Salt Edge's EULA (§D5) | `privilegedProcedure` from the EULA step on the first Salt Edge Connection (B16) |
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

### D5 — Every stored field has a documented purpose; the Salt Edge Partner customer is a verified email and an EULA timestamp

Implements D49 as amended by D68, and D25. Every stored field has a documented purpose; a field without one is not collected. A column states its purpose as a non-empty `comment on column … is '<purpose>'`, its text from the owning brief's contract row, on every table in the `public` and `private` schemas; pgTAP `purpose.test.sql` (B02) fails on any column whose comment is missing or empty. For the Salt Edge Partner path Nech holds only what Salt Edge requires: the User's verified email, already in Supabase Auth, and the moment the User accepted Salt Edge's EULA. The onboarding step shown on the first Connection whose Provider is `saltedge` is an EULA acceptance and nothing else — no identity form; no full name, date of birth, citizenship or account type is asked for, stored or sent. On acceptance, `privilegedProcedure` calls Salt Edge `POST /customers` with the verified email only — and only once the email is verified — and writes one `private.saltedge_customers` row holding `customer_id` and `eula_accepted_at`. The GDPR export includes the row; Space deletion cascades to it, to `DELETE /customers/{id}` and to Plaid `/item/remove`. A field Salt Edge or a regulator later requires returns only through a new decision and an ADR that names its purpose; G9 (privacy and retention) inherits the rule.

### D6 — Platform Admin authority is a `private.platform_admin` row; every global write goes through `superAdminProcedure`; no act-as

Implements D34 and D18. `superAdminProcedure(capability)` branches off `privateProcedure`, requires `private.is_platform_admin()`, `private.has_platform_capability(capability)` and AAL2, opens a service transaction with `app.audit_actor_id = <user>` — the Platform Admin row, AAL2 and the capability are checked inside that same transaction, so no gap opens between check and write — and refuses to commit unless each write passed `auditedWrite()`: before commit the door asks Postgres whether the transaction wrote anything (`txid_current_if_assigned()` is non-null) and rolls back when it wrote and no `auditedWrite()` ran; a `superAdminProcedure` query runs `set transaction read only` and writes no trail. `auditedWrite()` tees `private.platform_audit` (the human) and, for Space-facing consequences, a Space `activities` audit-band row with `actor_kind = 'platform'`, `actor_id NULL`, shown as "Nech". Globals — `merchants*`, `institutions`, `securities*`, `fx_rates`, `currencies`, global `categories` — are readable by `authenticated` under RLS and writable only through this door or `nech_jobs` system jobs on the tables ADR 0005 D3 names (`platform.sync_institutions` → `institutions`, `fx.daily` → `fx_rates`, the price fetch → `security_prices`); `merchants.sync_logo` writes Merchant logos through `internalProcedure`, never as `nech_jobs` (ADR 0005 D3, D7). The dashboard's `(admin)` route group (`apps/dashboard/src/app/[locale]/(admin)/admin/{merchants,submissions,audit}`) is fail-closed server-side and never bounces a Platform Admin to onboarding. There is no act-as: a Platform Admin reads another Space never, and the owner is the only Platform Admin in V1 (D18).

### D7 — Merchant review is a set of doors behind `merchants.admin`

Implements D38. `merchants_review_queue`, `merchants_approve`, `merchants_reject` (and `merchant_submissions` moderation) are registry doors mounted on `superAdminProcedure('governance')` with the §D6 tee and a notice to the submitter; they ship on tRPC, REST, MCP and CLI like any door, filtered by the scope `merchants.admin`. That scope is **non-grantable to third parties**: `expandScopes('all')` never yields it; an OAuth client cannot request it; it may be minted onto an API key only by a principal who is a Platform Admin, and the key is refused at resolve the moment the row is gone. The `(admin)` pages call the same doors.

### D8 — pgTAP per table and a five-persona review prove it

Implements D20 "pgTAP per table". `packages/supabase/supabase/tests/*.sql` asserts, for every Space table: another user's JWT sees zero rows and cannot insert; `authenticated` cannot select from `private.*`; `nech_jobs` cannot select from `private.*` except through the enumerated SECURITY DEFINER functions; `authenticated` cannot write a global. `tooling/persona-review` (skill) runs the same doors as owner / other user / scoped token / Platform Admin / `nech_jobs`.

## Consequences

- Easier: one tenancy check for four doors; a persona test is a table; "who did this" is one audit row; a leaked `nech_jobs` URL exposes no secret.
- Harder: every `private` migration hand-appends grants; a job that needs a token calls the API; every Platform Admin feature imports the door and names a capability.
- Forbidden: a Postgres URL on Vercel; `service_role` on Fly or Trigger; `OR is_platform_admin()` in a write policy; a `users` flag for admin authority; a `spaceId` input; a global write outside §D6; act-as; an employee name on a user-visible row.
- Migrations: B02 (`NN_roles.sql`, `NN_private.sql` with every table of §D3, `private.saltedge_customers.eula_accepted_at` included, `NN_realtime.sql`, helpers `space_ids_for_user`, `is_platform_admin`, `has_platform_capability`, `record_platform_operation`); B16 (the EULA step's write to `saltedge_customers`); B18 (merchant doors).
- Tests: pgTAP suite (B02) — `private_no_authenticated_grant`, `jobs_role_no_private`, `space_isolation_<table>`, `globals_write_refused`, `purpose.test.sql` (a non-empty purpose comment on every column of every `public` and `private` table, §D5); `apps/api/src/trpc/ladder.test.ts` — byte-identical 403 (missing vs foreign row, JWT vs PAT), commit refused without audit row (`privileged`) and without tee (`superAdmin`), `CAPABILITY_REQUIRED`; `tooling/env-inventory.test.ts` — Vercel carries no `DATABASE_*`/`SUPABASE_SECRET_KEY`, Trigger carries no `NECH_ENCRYPTION_KEY`; `merchants.admin` absent from `expandScopes('all')` and from every third-party OAuth grant.

## Alternatives considered

- **Tenancy in application code over a service-role client, with a per-tenant permission middleware cached in Redis.** Rejected: RLS never exercised; a bug in one query is a cross-tenant leak; a Redis dependency Nech does not run (D46).
- **Service role on Trigger with IDs-only payloads.** Rejected: the role, not the payload, is the exposure; `nech_jobs` costs one migration.
- **`OR is_platform_admin()` in write policies.** Rejected: un-audited, and a token minted by the admin would inherit it.
- **Collect the optional identity fields Salt Edge's Partner customer accepts.** Rejected (DZ-68): Salt Edge requires only a verified email, and a field without a purpose is not collected.
- **Portal-only merchant review.** Rejected (D38): the owner curates from Claude and the CLI; the door is audited either way.
- **Act-as for support.** Rejected: single-user product; a privacy liability with no customer to support in V1.

## Open questions

- R8 — settled by [R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md): passkeys as MFA are not GA on Supabase and have no published timeline, and a passkey sign-in yields only `aal1`. D13 stands: passkeys are a flagged first factor (B34; supabase-js ≥ 2.105; RP ID `nech.ai`, set once and never changed, because changing it breaks every enrolled passkey), and AAL2 for the superadmin rung and the credential views comes from TOTP. B34 re-checks WebAuthn MFA's status and add-on price at kickoff.
- The SECURITY DEFINER set for `nech_jobs` is enumerated beside the role and may only grow by a migration that names the calling task; v0 (B02) grants none, and the first, if a task needs one, lands with B17 (default: none — jobs reach credentials through `internalProcedure` with a `connection_id`).
