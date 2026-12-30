# Pending register rows for `alex/b23-s2-net-worth-history`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B23 | in progress (S2) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-386 | Keep the current balance separate from the dated close. Show each gap from `date` to `through`, inclusive. Count each affected Account once per cause in the range. Group by the confirmed Wrapper and liquidity. A missing Wrapper gives the Account kind and no liquidity. Use the previous Base currency until the switch commits. Only `accounts.read` reveals Account names and ids. | 2026-12-30 | session B23/S2 | `apps/api/src/services/insights/net-worth.ts` · [#785](https://github.com/comonadhq/sumdoor/pull/785) | B23/S2 |
