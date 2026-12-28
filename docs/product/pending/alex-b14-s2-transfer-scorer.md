# Pending register rows for `alex/b14-s2-transfer-scorer`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S2) — [#690](https://github.com/comonadhq/sumdoor/pull/690) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-235 | **Transfer scores and real fees.** Keep P8 weights and floors (DS-320). Represent each score as a decimal string with four places for `numeric(5,4)`. Store only true signals from DS-234. A pair must be the unique best match for both legs and each linked fee to link automatically. A shared fee with equal scores leaves both pairs open. A claim on any of those rows by an existing pair prevents a new link. | 2026-12-28 | session B14/S2 | `packages/ledger/src/transfers.ts` | B14/S2 |
