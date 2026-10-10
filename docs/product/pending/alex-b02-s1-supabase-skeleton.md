# Pending register rows — `alex/b02-s1-supabase-skeleton`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B02 | in progress (S1) — [#239](https://github.com/nech-ai/nech/pull/239) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-69 | **`nech_api` may become `authenticated` but never inherits it.** `grant authenticated to nech_api with inherit false, set true`: a door must `SET LOCAL ROLE authenticated` to act for a User, and a door that forgets runs with `nech_api`'s own grants rather than silently as one. | 2026-10-09 | session B02/S1 | `<ts>_roles_grants.sql`; ADR 0009 §D4 | B02/S1 |
| DS-70 | **No table, sequence or function the owner creates in `public` is granted to `anon` or `authenticated` by default.** The roles migration revokes Supabase's default privileges for `anon` and `authenticated` on tables, sequences and functions the owner creates in `public`, so every table states its grants explicitly and a forgotten grant answers `42501` instead of leaking. `supabase_admin`'s default privileges, which the owner cannot alter, still grant both roles the tables, sequences and functions it creates in `public`, such as those of an extension installed there. `service_role`, owner-run tooling only (ADR 0009 §D4), keeps Supabase's defaults in `public`; it holds nothing in `private` or `util`. In `private`, new tables default to DML for `nech_service` only (DS-72). | 2026-10-09 | session B02/S1 | `<ts>_roles_grants.sql`; `roles.test.sql` | B02/S1 |
| DS-71 | **The acting roles may use the `extensions` schema.** `nech_service` and `nech_jobs` get `USAGE` on `extensions` for the trigram operators and `pgcrypto` functions that the service rungs and the duplicate jobs call. | 2026-10-09 | session B02/S1 | `<ts>_roles_grants.sql` | B02/S1 |
| DS-72 | **The service rungs run as `nech_service`, and `nech_api` holds nothing of its own.** `nech_service` is a NOLOGIN, BYPASSRLS role with DML on every `private` table and whatever grants the service rungs need. `nech_api` is the Fly API's login only and holds `authenticated` and `nech_service` both with INHERIT FALSE, SET TRUE. `privilegedProcedure`, `internalProcedure` and `superAdminProcedure` run `SET LOCAL ROLE nech_service`, `spaceProcedure` runs `SET LOCAL ROLE authenticated`, and a door that forgets either has no privilege and fails `42501`. `nech_jobs` cannot reach `nech_service`. This amends ADR 0009 §D2–§D4, which said `nech_api` itself runs the RLS-off service transactions; as `NOBYPASSRLS` it would silently see no rows on a `FORCE RLS` table. **For the board to ratify as a DZ row.** | 2026-10-09 | session B02/S1 (owner-delegated) | `<ts>_roles_grants.sql`; `roles.test.sql`; ADR 0009 | B02/S1 |
| DS-73 | **Every function the owner `postgres` creates starts executable by no runtime role.** A global `alter default privileges for role postgres revoke execute on functions from public` replaces the per-schema revokes, which PostgreSQL ignores because the built-in PUBLIC grant is global. Each function states its own `EXECUTE` grant; `util` functions default to `authenticated`, `nech_service` and `nech_jobs`, never `anon`. `service_role` keeps Supabase's default `EXECUTE` in `public` (ADR 0009 §D4), and extension functions, owned by `supabase_admin`, keep PostgreSQL's grant to `PUBLIC`, which DS-71 relies on. | 2026-10-09 | session B02/S1 | `<ts>_roles_grants.sql`; `roles.test.sql` | B02/S1 |
