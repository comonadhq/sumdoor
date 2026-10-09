# Pending register rows — `alex/b02-s3-private-plane`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B02 | in progress (S3) — [#241](https://github.com/nech-ai/nech/pull/241) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-80 | **Two S3 readings below the contracts: an OAuth grant counts while it can be renewed, and TRUNCATE on `storage.objects` is refused by a trigger.** (1) `private.space_has_active_client` counts an `oauth_tokens` row while it is unrevoked and `greatest(expires_at, refresh_expires_at) > now()`. An access token lives about an hour and the client renews it while its refresh token lasts, so the onboarding `ai_client` step (DZ-77) stays done between renewals; an API key counts while it is unrevoked and unexpired. The B02 contract row says so. (2) Supabase's own grants on `storage.*` stay: TRUNCATE, TRIGGER and REFERENCES to `anon` and `authenticated`, which `postgres` cannot revoke because `supabase_storage_admin` owns those tables and granted them (a `revoke` is a no-op). TRUNCATE ignores RLS, so any User could empty every Space's Vault in one statement; the `objects_no_truncate` trigger, through `private.storage_no_truncate()`, refuses it on `storage.objects` with `42501` for every role. `storage.objects` is the only `storage` table those roles can empty: a TRUNCATE of `storage.buckets` or `buckets_analytics` is refused by the foreign keys onto it, and with CASCADE by the missing privilege on the referencing tables. | 2026-10-09 | session B02/S3 | `schemas/07_private_credentials.sql`; `schemas/06_private_platform.sql`; `20261009110000_storage.sql`; `credentials.test.sql`; `storage.test.sql`; `blocks/B02.md` | B02/S3 |
