# B08/S5 contract: the null amount, the one insert and the I7 fixtures

## Domain boundaries

- **Context:** Ledger (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B08-S5-NULL-AMOUNT]`: a Transaction has a null amount only while its status is `needs_review` (`UnknownIsHeld`). No Split stands under it, also when two transactions at `READ COMMITTED` run at the same time (`NoSplitOfAnUnknownAmount`). While both are open, the guard of B07/S3 stops one of them with `40P01`. So `B08-S5-HELD-RACE` proves the stored result only, and the model holds the lock of the new guard. The CHECK and the constraint trigger of `13_transactions_needs_review.sql` hold this for every role, and `transactions_needs_review.test.sql` proves it. The query layer gives null and never 0. `fingerprint()` gives null, so an update of such a row takes no fingerprint.
  - `[criterion:B08-S5-INSERT]`: `insertTransactions` lands each row of one call or none (`BatchLandsWhole`). It returns the ids in the order given. Each row states its amount, its fingerprint and its FX snapshot, and the type refuses a row that leaves one out. The model omits the roles and the order of the ids, and the named tests hold them.
  - `[criterion:B08-S5-POSTED]`: `transaction.posted` has one registration, in lane A's section, and the registry refuses a second one (`PostedIsRegisteredOnce`).
  - `[criterion:B08-S5-I7]`: the roll, the task and the Daily-balance queries give the balances of `@sumdoor/ledger/balances-fixtures`, forward and backwards, for an asset and a liability Account (I7). The day before the history has no balance, and never 0. The model holds no amount, and the named cases hold the figures.
