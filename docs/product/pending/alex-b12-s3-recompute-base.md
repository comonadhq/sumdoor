# Pending register rows — `alex/b12-s3-recompute-base`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B12 | in progress (S3) — [#583](https://github.com/comonadhq/sumdoor/pull/583) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-51 | **A recompute run with no progress for 30 minutes reads as `failed`.** It closes B12 Open question 40. Trigger.dev calls no failure hook after a crash or a stop at the maximum duration, and an API process that stops ends no inline run. A `running` row can thus stay after its task. `28_base_currency_run_progress.sql` adds `progressed_at`, which each chunk writes. `baseCurrencyRun` reads an old run as `failed`, and the first transaction of the next run ends it. A run that reads as `failed` cannot go on: each chunk and the last transaction first lock the run, and the lock and the write of progress refuse a stale run. The progress adds only the rows whose snapshot changed, so a second attempt of a child counts no row twice. The task runs once, and its failure hook and its cancel hook write `failed` too. | 2026-12-25 | session B12/S3 | `packages/supabase/supabase/schemas/28_base_currency_run_progress.sql`; `packages/db/src/queries/base_currency_runs.ts` | B12/S3, T37, B09/S7 |
| DS-52 | **Each writer of a snapshot holds the Space row until its commit.** The service of B12/S2 now reads the Base currency under a `FOR SHARE` lock. The last transaction of a recompute takes `FOR NO KEY UPDATE`, so it waits for each open writer, and a later writer reads the new currency. Without the lock, a row can stay in the earlier currency after the switch. **Rule for a caller:** a transaction that changes an amount or a date calls `holdBaseCurrency` before it locks the row. In the other order, PostgreSQL can find a deadlock and stop one of the two. This applies to B09, B13/S3b, B17 and B21. | 2026-12-25 | session B12/S3 | `apps/api/src/services/ledger/fx.ts`; `packages/db/src/queries/space_base_currency.ts` | B12/S3 |
| DS-53 | **An aggregate in the Base currency that counts no row is `not_available`.** `snapshotCountsIn` is the one predicate, and `baseCurrencyRead` wraps the result. The read is `partial` with `missing_rate` when it leaves a row out. When it leaves out every row, a figure of 0 would be false. The `detail` is a fixed English sentence of the API, because an answer of a Door has no translation (ADR 0023). | 2026-12-25 | session B12/S3 | `apps/api/src/services/fx/read-contracts.ts`; `packages/db/src/queries/base_currency_snapshots.ts` | B12/S3, B15, B22, B23 |
| DS-54 | **A derived schema file has a header of two lines.** The comment gate admits two lines, and `schema:derive` wrote four, so the gate refused each new derived file. A file with an array column keeps its longer note. The generator is a file of the Spine, so this is a crossing. | 2026-12-25 | session B12/S3 | `tooling/stack/derive-schema.ts` | B12/S3 |
