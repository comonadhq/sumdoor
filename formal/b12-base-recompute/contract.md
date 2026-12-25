# B12/S3 contract: the switch of the Base currency

- `[criterion:B12-S3-OWN-DATE]` A completed run gives each unlocked Transaction of the Space its snapshot in the new Base currency, at the rate of its own Effective date. A row with no rate for that date gets four nulls, and never the amount at 1:1 (I10). A second run to the same currency gives the same values.
- `[criterion:B12-S3-HIDDEN-ROWS]` The run converts a removed, a merged and a superseded row as it converts a visible row.
- `[criterion:B12-S3-LOCKED-ROWS]` A lock of the User on one of the four snapshot columns keeps all four (`LockKeepsSnapshot`, I5). The output names each such row, and `rowsLocked` counts it.
- `[criterion:B12-S3-ROW-LOCK]` A child locks a row, reads its inputs and keeps the lock until its commit. After the run, the snapshot matches the committed amount and date of the row (`SnapshotMatchesRow`).
- `[criterion:B12-S3-SPACE-LOCK]` Each writer of a snapshot holds the Space row until its commit. The last transaction waits for each open writer. A later writer reads the new Base currency. No unlocked row stays in the earlier currency (`RowsFollowSwitch`).
  - Limit: a writer that changes an amount or a date must call `holdBaseCurrency` before it locks the row. In the other order, PostgreSQL can find a deadlock and stop one of the two transactions.
- `[criterion:B12-S3-RETRY-BESIDE]` A retry of blocked rows and a recompute can use the same rows. Both end, and each row has the snapshot in the new Base currency.
- `[criterion:B12-S3-START-RULE]` A run starts only when no other run of the Space is open and `from` is the Base currency of the Space. Otherwise the run writes its own row as `failed` and nothing else.
- `[criterion:B12-S3-FAILED-RUN]` `spaces.base_currency` changes only in the last transaction of a completed run (`SwitchOnlyAtEnd`). A run that stops ends as `failed`, and a repair run takes each unlocked row back.
- `[criterion:B12-S3-FAILURE-HOOK]` The failure hook of the task ends an open run as `failed`, and it changes no run that ended.
  - Limit: Trigger.dev calls no failure hook after a crash or a stop at the maximum duration. The row then stays `running`. After 30 minutes with no progress, each reader reads the run as `failed`, and the next start ends it.
- `[criterion:B12-S3-ONE-ACTIVITY]` A completed run leaves one notify Activity for the owner. A redelivery leaves none, and a row leaves none (ADR 0019 D3).
  - Limit: a job writes its Activity in a second transaction, after the commit of the switch (T27, ADR 0006 D6). When that transaction fails, the switch stays and the User gets no notice. #578 tracks an Activity that survives this failure.
- `[criterion:B12-S3-RUN-DATA]` A run that fails gives Trigger.dev no SQL and no value of a row (ADR 0005 D2).
- `[criterion:B12-S3-RUN-READ]` `baseCurrencyRun` gives the open run of a Space, else its latest run when that run failed, else null. Another User gets no run and no count.
- `[criterion:B12-S3-AGGREGATE]` An aggregate in the Base currency counts only the rows in that currency. When it leaves a row out, it is `partial` with `missing_rate`, and never adds two currencies.
- `[criterion:B12-S3-ONE-WRITER]` Outside Access, one query writes `spaces.base_currency`, and only `ledger.recompute_base` calls it (ADR 0003 D4).
- `[criterion:B12-S3-15K-ROWS]` One run converts a Space of 15,000 Transactions whole.
