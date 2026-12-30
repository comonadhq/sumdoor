# Pending register rows · `alex/b20-s2-events-tolerances`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S2) · [#771](https://github.com/comonadhq/sumdoor/pull/771) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-330 | Check the previous amount before you learn from the new one. Start at 2% for fixed payments and 40% for variable payments. From payment three, round the population coefficient of variation up to a whole percent between 2 and 40. A Category with `amount_agnostic` keeps 40% and suppresses price alerts. Keep the 25% membership rule for all series. Skip months outside the plan before you count the extra half period. | 2026-12-30 | session B20/S2 | `packages/recurring/src/amounts.ts`, `packages/recurring/src/cadence.ts` and `packages/recurring/src/detect.ts` | B20/S2 |
