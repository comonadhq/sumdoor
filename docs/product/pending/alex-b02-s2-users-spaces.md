# Pending register rows — `alex/b02-s2-users-spaces`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B02 | in progress (S2) — [#240](https://github.com/nech-ai/nech/pull/240) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-74 | **Only a service transaction writes the Inbox slug; a User's UPDATE grant on `spaces` is what a door sets.** `authenticated` may update `spaces.name`, `base_currency`, `home_country` and `settings` only — never `inbox_slug` or `inbox_slug_rotated_at` (a User who chose the slug could take one another Space has just rotated away from and receive that Space's mail), `flags`, `last_active_at` (the principal resolver writes it, ADR 0022 D5) or `plan` (DZ-79). `nech_jobs` may update those four columns plus `flags` and `last_active_at`, and never gets the slug or `plan`. `nech_service` holds every writable column, so B19's `inbox_rotate_address` rotates the slug on a service rung, drawing it from `util.generate_inbox()`. | 2026-10-09 | session B02/S2 | `schemas/04_spaces.sql`; `<ts>_users_spaces.sql`; `personas.test.sql` | B02/S2 |
| DS-75 | **PostgREST exposes no table schema.** `[api] schemas = ["graphql_public"]` in `config.toml`. The dashboard reaches data only through the doors and uses supabase-js for Auth, signed URLs and Realtime (AGENTS.md §6), so a User's JWT cannot write the columns a door needs (`base_currency`, `onboarded_at`, `terms_*`) past that door's checks over `/rest/v1`. pg_graphql stays uninstalled, because it would reflect `public` over `graphql_public`. The hosted project's Data API exposed schemas match this, with pg_graphql off; B04 sets and probes them. | 2026-10-09 | session B02/S2 | `config.toml`; `tooling/supabase-data-api.test.ts`; `personas.test.sql`; ADR 0009 D8 (Amended block) | B02/S2 (hosted: B04) |
| DS-76 | **`users.email` follows the Supabase Auth email.** `private.sync_user_email()`, an `after update of email` trigger on `auth.users`, copies a confirmed email change to `users.email`, so Nech's service emails never go to an old address. It is SECURITY DEFINER and executable by no runtime role, like the sign-up trigger. | 2026-10-09 | session B02/S2 | `schemas/04_spaces.sql`; `<ts>_users_spaces.sql`; `spaces.test.sql`; `domain/model.md` | B02/S2 |
| DS-77 | **`currencies` holds every ISO 4217 code with a numeric minor unit, fund codes included, plus `XXX` at exponent 2.** That is 166 rows from the 2026-09-17 list. The fund codes (`CLF` 4, `UYW` 4, …) are kept because the rule is "has a minor unit". `XXX`'s exponent is 2, the CLDR default `Intl` renders, because ISO gives it none and the column is not null. `symbol` stays null for ISO codes, which `Intl` renders per locale (ADR 0012 D5). | 2026-10-09 | session B02/S2 | `<ts>_currencies_data.sql` | B02/S2 |
| DS-78 | **Schema invariants below the doors.** `spaces.base_currency <> 'XXX'` (ADR 0012 D2); `spaces.inbox_slug` is not null and checked `^[0-9a-hjkmnp-tv-z]{10}$`; the sign-up trigger redraws a colliding slug twice, then raises `23505`; `util.slugify` returns null, never `''`; `util.generate_inbox` draws from `gen_random_bytes` with an unbiased mod 32. | 2026-10-09 | session B02/S2 | `04_spaces.sql`; `08_functions.sql` | B02/S2 |
| DS-79 | **The S2 tables carry their retention clauses now.** `currencies` and `countries` end `retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}`; `users` and `spaces` end `retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}` (ADR 0022 D1's shape). S3's `retention.test.sql` checks every table from the first file on. | 2026-10-09 | session B02/S2 | table comments; `docs/PRIVACY.md` §3 | B02/S2 |
