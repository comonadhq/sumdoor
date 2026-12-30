# Pending register rows · `alex/b20-s2-events-tolerances`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S2) · [#771](https://github.com/comonadhq/sumdoor/pull/771) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-330 | Check the previous amount before you learn from the new one. Start at 2% for fixed payments and 40% for variable payments. From payment three, round the population coefficient of variation up to a whole percent between 2 and 40. If any payment in the group has `amount_agnostic`, keep one series at 40% without price alerts. Its rule accepts 0 through the largest observed amount plus 25%, rounded down. For other payments and income, record a price change at exactly 25% and split above it. Advance one, three or twelve months before you skip months outside the plan. December and January are consecutive. A monthly pause or a plan with a two-month minimum gap can explain a three-month gap. For irregular plans, use the scheduled interval for both matching and misses. Allow four days through 45 days, seven through 120 and fourteen beyond 120. Keep the observed day across short months. For a payment within the window that crosses a month, keep the scheduled month. Count the extra half period from the due date. Use the length of the due month for monthly bills. For quarterly and annual bills, measure to the next regular date before you skip months. | 2026-12-30 | session B20/S2 | `packages/recurring/src/amounts.ts`, `packages/recurring/src/cadence.ts` and `packages/recurring/src/detect.ts` | B20/S2 |
