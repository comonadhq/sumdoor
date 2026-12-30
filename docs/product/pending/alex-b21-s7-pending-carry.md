# Pending register rows · `alex/b21-s7-pending-carry`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S7) · [#777](https://github.com/comonadhq/sumdoor/pull/777) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-270 | **Keep each Split with a parent that has the exact sum.** A changed amount leaves the Splits on the hidden pending row. The posted row gets `splits_stale` and waits for review. Carry the edits and links once. Keep locked FX values together. For the same ID, apply locks before the sum check. I1 and I5 pass. T40 stores held changes with the page position in W5. | 2026-12-30 | session B21/S7 | `apps/api/src/services/ledger/pending.ts`, ADR 0014 §D4, [#777](https://github.com/comonadhq/sumdoor/pull/777) | B21/S7 |
