# Pending register rows for `alex/b23-s1-net-worth-decomposition`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B23 | in progress (S1) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-385 | Compare signed Daily balances in one Base currency. Subtract rounded positions after each change in rates, flows, market value and adjustments. I7 holds for every split of DS-224 in both directions. The asset gains 450 minor units. Debt falls from 42,500 to 24,000 owed. Net worth rises by 18,950. Missing rates and gaps in history block the comparison. Only `ledger.snapshot_balances` writes Daily balances. | 2026-12-30 | session B23/S1 | `packages/ledger/src/net-worth.test.ts` · [#784](https://github.com/comonadhq/sumdoor/pull/784) | B23/S1 |
