# Pending register rows for `alex/b11-s4-import-undo`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B11 | in progress (S4) — [#683](https://github.com/comonadhq/sumdoor/pull/683) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-261 | **Import history and undo.** `imports.list` returns `empty` or `ready` with an array in descending order of creation time, then ID. Each batch has `id`, `account` (`id`, `name`, `currency`), `status`, `row_count`, `invalid_row_count`, `undone_at` and `created_at`. The dates use UTC and millisecond precision. The list applies DS-258 to a late run. `imports.undo` checks the state before it requests confirmation. It returns `id`, `undone_at`, `softDeletedIds` and `keptForReview` with each ID and its first reason under ADR 0014 D6. The inverse requires the same batch, ID list and time. Neither operation changes the start of Account history. | 2026-12-28 | session B11/S4 | `apps/api/src/services/ledger/import-contract.ts` and `docs/product/domain/events.md` §2.4 | B11/S4 |
