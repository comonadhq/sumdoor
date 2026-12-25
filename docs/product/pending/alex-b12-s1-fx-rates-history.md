# Pending register rows — `alex/b12-s1-fx-rates-history`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B12 | in progress (S1) — [#563](https://github.com/comonadhq/sumdoor/pull/563) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-41 | **`fx.daily` owns its transactions.** It registers `transactionMode: 'explicit'`, and it closes B12 Open question 45 for S1. The backfill commits the history of each currency on its own, and the daily load commits all rows of one date on their own. In one ambient transaction the error that names a failed currency rolled back each stored currency, on Trigger and inline. The change is one line in the Spine's section of `packages/jobs/src/tasks.ts` and one body in the Spine's section of `inline-bodies.ts`. A run whose step fails still does the other steps, and it throws `FxDailyError` at the end with each failed code or step. | 2026-12-24 | session B12/S1 | `apps/api/src/services/fx/jobs/daily.ts`; ADR 0005 §D1 | B12/S1 |
| DS-42 | **The daily load asks Frankfurter for the smallest window that each currency needs.** A run reads the latest publication first. It then asks for the range from the earliest stored publication date of the currencies in it. A stored currency that the latest publication leaves out, such as `RUB` since 2022-03-01, gets one request for that series alone. Only a series that has come back widens the range. A carried day needs the full list of publications of its range, so the range request names no currency. | 2026-12-24 | session B12/S1 | `apps/api/src/services/fx/jobs/daily.ts` | B12/S1 |
| DS-43 | **The history comes from `eurofxref-hist.zip` only, and the generator owns one block of `seed/lanes/c.sql`.** On 2026-12-24 the address `eurofxref-hist.csv` answered an old file that ends in 2010, and the ZIP file was current. The reader checks the CRC-32 of the file and refuses a malformed line, a repeated date and a rate that `numeric(20,10)` cannot hold. `bun tooling/seed-fx-rates.ts` replaces the block `$fx_rates$` and its `Source:` line, so B13/S2b adds its rows after that block. | 2026-12-24 | session B12/S1 | `apps/api/src/services/fx/ecb-history.ts`; `tooling/seed-fx-rates.ts` | B12/S1; B13/S2b |
