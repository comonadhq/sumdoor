# Pending register rows — `alex/b08-s5-i7-insert-needs-review`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B08 | merged — [#606](https://github.com/comonadhq/sumdoor/pull/606) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-222 | **The one insert of Transactions is `insertTransactions(db, spaceId, rows)`, with 1,000 rows for each statement.** The pinned driver, postgres 3.4.9, refuses a statement with 65,534 bind parameters. A row binds at most 47, so 1,000 rows bind at most 47,000. A test lands 1,002 rows with each column stated. The statements run in one savepoint, so a caller that catches the error keeps no row of that call. A call with no row writes nothing and returns no id. **The type states the contract.** A row that leaves out its amount, its fingerprint or its FX snapshot does not compile. A null amount compiles only with `needs_review`, a null fingerprint and the four values absent. `TransactionFxSnapshotValues` has the same definition that B12/S2 (#574) adds to the same file, and the second of the two PRs to land keeps one copy. | 2026-12-25 | session B08/S5 | `packages/db/src/queries/transactions.ts` | B08/S5; B09/S5; B11/S3; B13/S3b; B17/S3 |
| DS-223 | **A constraint trigger refuses a Split under a null amount at commit.** `private.transactions_unknown_amount_guard()` runs on `transactions` and `transaction_splits` (`23514`). It locks the Transaction before it reads the amount. So two transactions at once cannot store the pair under `READ COMMITTED`, the level of each transaction of the repository. While both are open, the guard of B07/S3 stops one of them first, with `40P01`. A Split and its amount can still come in one transaction, in each order. **In the query layer**, `replaceTransactionSplits` refuses such a parent with `amount_not_available`, and an empty set of Splits passes. `updateTransactions` takes only a null fingerprint while the amount is null, and asks for a fingerprint when it gets an amount and a description. An amount filter leaves the row out. DS-90 (4): `schema:derive` and check 2 of `schema:drift` carry `alter … drop not null` in a later schema file with 0 differences and no change to `tooling/stack`. | 2026-12-25 | session B08/S5 | `packages/supabase/supabase/schemas/13_transactions_needs_review.sql`; `packages/db/src/queries/{splits,transactions}.ts` | B08/S5; B09/S4; B13/S3b |
| DS-224 | **`@sumdoor/ledger/balances-fixtures` exports `BALANCE_ROLL_FIXTURES`, with one Account under `asset` and one under `liability`.** Each fixture has `opening`, `closing`, `flows`, `balances` and `dayBeforeHistory`. The same `balances` hold forward from `opening` and backwards from `closing`, and only the source of a day differs. One flow is on the day before the history, and that day has no balance. The importer names the currency. `packages/db` takes `@sumdoor/ledger` as a dev dependency, for its test only. | 2026-12-25 | session B08/S5 | `packages/ledger/src/balances-fixtures.ts`; `packages/db/package.json` | B08/S5; B23/S1 |
