# Pending register rows for `alex/b19-s8-pipeline-privacy`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | merged · [#721](https://github.com/comonadhq/sumdoor/pull/721) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-378 | **Keep the Attachment on the surviving Transaction.** On supersession or merge, Ledger moves the link in the same transaction. The Attachment ID, Inbox item ID and original file stay the same. Unmatch uses the current link. Undo refuses the old confirmation. The synthetic test covers both arrival orders. Live delivery still needs T5 and R5. | 2026-12-29 | session B19/S8 | `docs/product/blocks/B19.md`, `apps/api/src/services/ledger/transfers.ts`, `apps/api/src/services/inbox/decisions.ts`, `apps/api/src/services/inbox/__tests__/pipeline.test.ts`, `apps/api/src/services/inbox/__tests__/match.test.ts` | B19/S8 |
