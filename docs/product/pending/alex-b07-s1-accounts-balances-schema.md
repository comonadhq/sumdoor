# Pending register rows — `alex/b07-s1-accounts-balances-schema`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B07 | in progress (S1) — [#498](https://github.com/comonadhq/sumdoor/pull/498) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-147 | **B07/S1 first-use schema shapes pass `schema:drift`, `schema:derive` and `db:types` at 0 differences; non-money column defaults and `authenticated` DML grants are fixed.** Open question 21 measured: 2-column same-Space FKs (`(space_id, wallet_id)`, `(space_id, account_id)`), 3-column Account-currency FKs (`(space_id, account_id, currency)`), and a `private` table (`private.account_identifiers`) declared inside band `10–17` (`10_accounts.sql`, re-rendering `packages/db/src/schema/private.ts`) all pass `schema:derive`, `db:types` (`supabase@2.117.0`), and both `schema:drift` checks at 0 differences with no `tooling/stack` change. Under Open question 16: `wallets.name` and `accounts.name` are `text not null` checked by `name ~ '\S'`; `accounts.enabled boolean not null default true`, `accounts.manual boolean not null default false`, `opened_at`/`sync_from_date`/`history_complete_from` are nullable `date` with no SQL default, `provider_account_id`/`persistent_account_id`/`mask`/`cost_basis_method`/`valuations.note` are nullable `text`, `wallets.institution_id` and `accounts.connection_id`/`wallet_id` are nullable `uuid`, and `private.account_identifiers` stores nullable `bytea` (`iban_enc`, `sort_code_enc`, at least one non-null) with `key_version integer not null check (key_version > 0)`. Under Open question 58, `authenticated`, `sumdoor_service` and `sumdoor_jobs` each hold `SELECT, INSERT, UPDATE, DELETE` on `wallets`, `accounts`, `account_balances_daily` and `valuations` (none is Provider-fed; `transactions` in S2 withholds `authenticated` DELETE), while `private.account_identifiers` grants DML solely to `sumdoor_service` with restrictive `private.is_aal2()`. | 2026-11-26 | session B07/S1 | `packages/supabase/supabase/schemas/10_accounts.sql`; `packages/supabase/supabase/schemas/11_balances.sql`; `docs/product/blocks/B07.md` | B07/S1 |
