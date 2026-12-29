# Pending register rows for `alex/b15-s4-flow-navigation`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B15 | in progress (S4) [#722](https://github.com/comonadhq/sumdoor/pull/722) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-325 | **A drill key identifies a link in one Space, period and basis.** The server finds the source Transactions again on each drill. The graph requires `reports.read`. The sheet also requires `transactions.read`. Both layouts use the same key. Under DS-97 (1), B15/S4 extends the shared `proxy.ts` rewrite for `/flow`. The server renders the report without `sheet` and `id`. The chart refreshes the focused report before it opens the sheet. The browser keeps both keys for the drill. DS-228 covers the Category chip in Transactions. | 2026-12-29 | session B15/S4 | [#722](https://github.com/comonadhq/sumdoor/pull/722) | B15/S4 |
