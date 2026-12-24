# Pending register rows — `alex/b07-s8-invariants-ledger-seed`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B07 | merged — [#545](https://github.com/comonadhq/sumdoor/pull/545) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-201 | **The columns a User's edit can lock are one typed list, `LOCKABLE_TRANSACTION_COLUMNS`.** It closes B07 Open question 15. The list holds the 19 columns that `updateTransactions` can change: `booked_date`, `authorized_date`, `amount_minor`, `base_amount_minor`, `base_currency`, `fx_rate`, `fx_rate_date`, `status`, `kind`, `flow_type`, `flow_type_override`, `category_id`, `raw_description`, `display_name`, `counterparty_name`, `reconciled_at`, `removed_at`, `splits_stale` and `notes`. A User's edit adds each edited column to `locked_fields`, and `undo.columns.before` keeps the earlier list. When one of the four snapshot columns is locked, a change that is not the User's own leaves all four. B14, B17, B18 and B21 read the list. | 2026-12-01 | sessions B07/S6 and B07/S7; recorded by B07/S8 | `packages/db/src/queries/transactions.ts` | B07/S6, B07/S7 |
| DS-202 | **Search matches whole words, then falls back to word similarity at 0.6.** It closes B07 Open questions 20 and 39. The full-text predicate has no prefix match. The fallback is `raw_description operator(extensions.%>) query` with `word_similarity` of at least 0.6. An omitted letter passes at 0.63 and more, and a swap of two adjacent letters does not pass. The page limit is 50 by default, and a limit outside 1 to 200 is refused. As `authenticated` over 50,000 rows a search reads the whole table and takes more than a second (#520, for B09). | 2026-12-01 | session B07/S5; recorded by B07/S8 | `packages/db/src/queries/transactions.ts`; `docs/product/blocks/B07.md`, Session log S5 | B07/S5 |
| DS-203 | **Ledger emits six audit-band events.** It closes B07 Open question 60. They are `account.created`, `account.updated`, `wallet.created`, `wallet.updated`, `tag.created` and `transaction.updated`. A created event is keyed on its row id and has a null `undo`. An updated event is keyed on its row id and the correlation id, and its `undo` holds the earlier value of each changed column. `transaction.updated` has a null `undo` when S6 holds no inverse, such as a deleted Attachment. B08 and B09 emit these events and add none for the same change. | 2026-12-01 | session B07/S7; recorded by B07/S8 | `docs/product/domain/events.md` §2.4; `apps/api/src/services/ledger/events.ts` | B07/S7 |
| DS-204 | **The ledger seed has fixed id ranges, and each service directory has one line beside the import rule.** The rows of `seed/lanes/a.sql` have the id prefixes `00000000-0000-4000-8001` for Wallets, `8002` for Accounts, `8003` for Transactions, `8004` for Splits and `8005` for Tags. `ledger_seed.test.sql` finds a seeded row by its prefix, so a row that another fragment adds takes another prefix. `SERVICE_DIRECTORY_CONTEXTS` in `tooling/boundaries.test.ts` gives each directory of `apps/api/src/services` its context, and `services/jobs` is outside. An import that crosses a directory with no line is a breach, so the Session that creates the directory adds the line. The rule reads files that are not tests. `write-contracts.ts` stays refused until T34 (#305). | 2026-12-24 | session B07/S8 | `packages/supabase/supabase/seed/lanes/a.sql`; `tooling/boundaries.test.ts` | B07/S8 |
