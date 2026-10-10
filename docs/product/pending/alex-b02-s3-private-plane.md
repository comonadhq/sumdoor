# Pending register rows — `alex/b02-s3-private-plane`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B02 | in progress (S3) — [#241](https://github.com/nech-ai/nech/pull/241) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-80 | **Two S3 readings below the contracts: an OAuth grant counts while it can be renewed, and TRUNCATE on `storage.objects` is refused by a trigger.** (1) `private.space_has_active_client` counts an `oauth_tokens` row while it is unrevoked and `greatest(expires_at, refresh_expires_at) > now()`. An access token lives about an hour and the client renews it while its refresh token lasts, so the onboarding `ai_client` step (DZ-77) stays done between renewals; an API key counts while it is unrevoked and unexpired. The B02 contract row says so. (2) Supabase's own grants on `storage.*` stay. On the local stack `anon` and `authenticated` hold every table privilege on `storage.objects` and `storage.buckets`, TRUNCATE, TRIGGER and REFERENCES among them; `supabase_storage_admin`, which owns those tables, granted them, so a `revoke` by `postgres` changes nothing (measured: `has_table_privilege` stays true). TRUNCATE ignores RLS, so a session acting as either role could empty every Space's Vault in one statement; the `objects_no_truncate` trigger, through `private.storage_no_truncate()`, refuses it on `storage.objects` with `42501` whichever role runs it — `storage.test.sql` holds that for `anon`, `authenticated`, `service_role` and the owner `postgres`, the roles that hold TRUNCATE there and that a session can act as. `storage.objects` is the only `storage` table `anon` or `authenticated` could empty: a TRUNCATE of `storage.buckets` or `storage.buckets_analytics` is refused by the foreign keys onto it (`0A000`), with CASCADE by the missing privilege on a referencing table (`42501`), and they hold no TRUNCATE on any other `storage` table. | 2026-10-09 | session B02/S3 | `schemas/07_private_credentials.sql`; `schemas/06_private_platform.sql`; `20261009110000_storage.sql`; `credentials.test.sql`; `storage.test.sql`; `blocks/B02.md` | B02/S3 |
