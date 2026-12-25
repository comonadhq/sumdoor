# Pending register rows — `alex/s0-567-revoke-db-temporary`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-310 | **No runtime role holds `TEMPORARY` on the database.** PostgreSQL grants `TEMPORARY` to `PUBLIC` by default, and it looks for a type name without a schema in `pg_temp` first, also when `search_path` is empty. A caller could make `pg_temp.uuid` or `pg_temp.jsonb`, and its `CHECK` ran as `postgres` in `private.owns_space`, `private.space_ids_for_user` and `private.search_transaction_ids`. The migration revokes `TEMPORARY` from `PUBLIC`, `anon`, `authenticated`, `sumdoor_api`, `sumdoor_service` and `sumdoor_jobs`, and it stops with an error that names each of these roles that still holds the privilege. Only the owner `postgres` and the roles that Supabase grants by name keep it. `schema:drift` does not compare database privileges: `database_temporary.test.sql` holds the result, and the layout test holds the schema file equal to the migration. A test that needs a temporary table connects as the owner. In pgTAP, `set_eq`, `bag_eq` and `set_has` make temporary tables as the current role, so a test uses `results_eq` with an order after `set local role`. | 2026-12-25 | session S0 (#567) | `packages/supabase/supabase/schemas/93_database_privileges.sql`; `packages/supabase/supabase/tests/database_temporary.test.sql`; ADR 0009 D4 | S0 (#567) |
