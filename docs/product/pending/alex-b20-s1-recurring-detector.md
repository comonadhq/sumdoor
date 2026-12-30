# Pending register rows · `alex/b20-s1-recurring-detector`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S1) · [#767](https://github.com/comonadhq/sumdoor/pull/767) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-329 | Compare each payment with the last amount in each cluster. Choose the nearest amount within 25%. The oldest cluster wins a tie. A strict majority of gaps sets the cadence. Semi-monthly payments need at least three dates and two distinct days of the month. Clamp each day to the end of a short month and allow a shift of one day either way. For each 14-day grid `r` from 0 to 13, a date fits if `(day - r) mod 14` is 13, 0 or 1. For each pair and each grid, count gaps of 11 to 17 days that fit at both ends. The best monthly pair must fit more than half of all gaps and more gaps than the best single grid. A tie stays biweekly. | 2026-12-30 | session B20/S1 | `packages/recurring/src/detect.ts` and `packages/recurring/src/cadence.ts` | B20/S1 |
