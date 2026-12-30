# Pending register rows · `alex/b20-s1-recurring-detector`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S1) · [#767](https://github.com/comonadhq/sumdoor/pull/767) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-329 | Compare each payment with the last amount in each cluster. Choose the nearest amount within 25%. The oldest cluster wins a tie. A strict majority of gaps sets the cadence. Two monthly slots require gaps within 14 ± 3 days and a repeated calendar date. Exact fortnights stay biweekly. | 2026-12-30 | session B20/S1 | `packages/recurring/src/detect.ts` and `packages/recurring/src/cadence.ts` | B20/S1 |
