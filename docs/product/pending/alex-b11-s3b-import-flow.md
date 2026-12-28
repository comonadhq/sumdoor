# Pending register rows for `alex/b11-s3b-import-flow`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B11 | in progress (S3b) — [#681](https://github.com/comonadhq/sumdoor/pull/681) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-259 | **CSV import screen.** On `/import`, `step` takes `file` (the default), `mapping`, `targets` or `preview`. The `mapping` UUID selects the file and mapping in browser memory for that Space. A reload before upload needs a new file pick. Only a pick requests a suggestion. Edits supply the mapping for validation. B08 returns `createdAccount` from `sheet=account-create`. The target step offers only Accounts in the same currency and preselects a sole match. The `batch` key holds one ID or a comma-separated list. It opens the preview even without `step`. The `view` key selects a pending batch by ID. Currency tabs keep one preview table visible at a time. The Dialog confirms the pending batches together. The screen reads each result separately and offers the same-origin path in `next` after completion. Private Space updates prompt a fresh preview. While a load is active, a fallback doubles its read interval up to 15 seconds and stops at 26 reads. The synthetic files use these headings. `statement.csv` uses `Date;Payee;Account number;Transaction type;Payment reference;Amount (EUR);Amount (Foreign Currency);Type Foreign Currency;Exchange Rate`. `travel.csv` uses `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance`. `ambiguous.csv` uses `Calendar stamp,Line memo,Movement,Unit`. | 2026-12-28 | session B11/S3b | `apps/dashboard/src/lib/search-params/import.ts`, `apps/dashboard/src/components/import/` and `apps/dashboard/e2e/import.spec.ts` | B11/S3b |
