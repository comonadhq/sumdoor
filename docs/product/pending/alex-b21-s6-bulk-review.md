# Pending register rows · `alex/b21-s6-bulk-review`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S6) · [#774](https://github.com/comonadhq/sumdoor/pull/774) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-269 | **Check all selected pairs before the first write.** Lock the Transactions in ID order. Each pair needs its current version. Bind the Confirm token to the principal, the full input and each merge effect. Keep one audit ID per pair. Undo restores one merge at a time. | 2026-12-30 | session B21/S6 | `apps/api/src/services/ledger/duplicate-merge.ts`, ADR 0014 §D7, [#774](https://github.com/comonadhq/sumdoor/pull/774) | B21/S6 |
