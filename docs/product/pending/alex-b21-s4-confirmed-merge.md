# Pending register rows · `alex/b21-s4-confirmed-merge`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S4) · [#743](https://github.com/comonadhq/sumdoor/pull/743) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-267 | **Confirm the same merge that the User saw.** Lock the rows in ID order and check the plan again. Move the original Attachment under DS-378. Keep the losing values and the previous links in the decision. Undo requires both Scopes and unchanged versions. Inbox checks both IDs after commit. | 2026-12-29 | session B21/S4 | `apps/api/src/services/ledger/duplicate-merge.ts`, ADR 0014 §D7, [#743](https://github.com/comonadhq/sumdoor/pull/743) | B21/S4 |
