# Pending register rows · `alex/b20-s1-recurring-detector`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S1) · [#767](https://github.com/comonadhq/sumdoor/pull/767) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-329 | Compare each payment with the last amount in each cluster. Choose the nearest amount within 25%. The oldest cluster wins a tie. A strict majority of gaps sets the cadence. Semi-monthly payments need at least three dates. Choose two distinct days of the month. Clamp each day to the last day of a short month. Allow each payment to move one day either way. More than half of all gaps must span 11 to 17 days and fit the same pair. At least one such gap must differ from 14 days. Exact fortnights stay biweekly. | 2026-12-30 | session B20/S1 | `packages/recurring/src/detect.ts` and `packages/recurring/src/cadence.ts` | B20/S1 |
