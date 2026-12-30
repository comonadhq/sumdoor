# Pending register rows · `alex/b21-s10-replay-reconciliation`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | merged · [#792](https://github.com/comonadhq/sumdoor/pull/792) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-273 | **Both refusals follow the survivor.** A merge, supersession or relink carries dismissed Duplicate candidates and rejected Transfer pairs. Replay keeps both predecessors hidden. Import undo keeps canonical and linked rows. Restore skips hidden rows. Agreement marks only covered posted Transactions and preserves the first mark. | 2026-12-30 | session B21/S10 | ADR 0014 §D2 and §D5 to §D7, ADR 0015 §D4 to §D6, [#792](https://github.com/comonadhq/sumdoor/pull/792) | B21/S10 |
