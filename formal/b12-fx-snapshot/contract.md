# B12/S2 contract: the FX snapshot of a Transaction

- `[criterion:B12-S2-RATE-OR-NONE]` A snapshot holds the converted amount, the Base currency, the rate and the date of that rate. Its rate has the date of the Effective date of the row. Where the rate, the Base currency or the amount is missing, all four values are null, and never the amount at 1:1 (`NoSnapshotWithoutRate`, I10).
- `[criterion:B12-S2-STALE-READ]` The retry reads the ids of the blocked rows with no lock. It then locks each row and reads its inputs again before it writes (`SnapshotMatchesRow`). A row that another writer completed stays as that writer left it.
- `[criterion:B12-S2-LOCKED-SNAPSHOT]` A row that posts takes its snapshot again at its new Effective date. While the User holds a lock on one of the four columns, all four stay as they were (`LockKeepsSnapshot`, I5).
- `[criterion:B12-S2-HIDDEN-ROWS]` The retry takes a removed, a merged and a superseded row as it takes a visible row (Open question 13, `DS-170` (2)). A Space whose only blocked row is hidden also gets its child. The write changes only the four columns, and a lock on one of them keeps all four (I5).
- `[criterion:B12-S2-SPACE-ISOLATION]` The retry runs one child for each Space. A child that fails stops no other child, and the run ends with an error that names each failed Space.
- `[criterion:B12-S2-UNCONVERTIBLE-ROW]` A row whose amount in the Base currency is out of range keeps four nulls. It stops no other row of its Space. The run for that Space writes each other row, then fails and names the id of each such row.
- `[criterion:B12-S2-RETRY-TRIGGER]` `fx.daily` starts the retry once after it commits at least one rate, also when the run fails at the end. The payload holds the latest date that the run wrote. A run that wrote no rate starts no retry.
- `[criterion:B12-S2-JOB-EVENTS]` Each row that the retry fills leaves one audit Activity `transaction_updated` after its commit, as `system` through the `job` Door. A second run leaves none.
- `[criterion:B12-S2-EMISSION-ENTRY]` Each context can import `services/emission.ts`. That file can load only the `events.ts` of a context.
