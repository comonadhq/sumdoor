# Pending register rows for `alex/b11-s5-import-proof`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B11 | merged — [#686](https://github.com/comonadhq/sumdoor/pull/686) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-263 | **M1 import and undo.** The User imports two files into the same EUR Account. The `fake` provider maps `book.csv`. The N26 preset maps `statement.csv`. The `importBatch` chip shows only the three valid statement rows. After Undo, the book purchase stays visible. B11 checks the retention clause and the CSV at `file_path`. B31/S8 tests the sweep. | 2026-12-28 | session B11/S5 | `apps/dashboard/e2e/import.spec.ts` and `docs/PRIVACY.md` §3 | B11/S5 |
