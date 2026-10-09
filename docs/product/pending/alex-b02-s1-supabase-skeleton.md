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
| DS-70 | **No table, sequence or function in `public` is granted by default.** The roles migration revokes Supabase's default privileges for `anon` and `authenticated` (and `EXECUTE` from `public`) on objects the owner creates in `public`, so every table states its grants explicitly and a forgotten grant answers `42501` instead of leaking. In `private`, new tables default to DML for `nech_api` only. | 2026-10-09 | session B02/S1 | `<ts>_roles_grants.sql`; `roles.test.sql` | B02/S1 |
| DS-71 | **Both runtime roles may use the `extensions` schema.** `nech_api` and `nech_jobs` get `USAGE` on `extensions` for the trigram operators and `pgcrypto` functions that the service rungs and the duplicate jobs call. | 2026-10-09 | session B02/S1 | `<ts>_roles_grants.sql` | B02/S1 |
