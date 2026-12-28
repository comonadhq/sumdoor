# Pending register rows for `alex/b09-s5-splits-attachments-create`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B09 | in progress (S5) [#651](https://github.com/comonadhq/sumdoor/pull/651) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-231 | **Manual Transactions, Splits and Attachments.** The Add transaction button on `/transactions` opens `?sheet=transaction-create`. The form lists manual Accounts. Each Transaction can have up to 200 Splits. A save replaces all Splits and clears `splits_stale`. A Flow type override applies to every Split. The browser signs each upload and download with the User's JWT. The API accepts PDF, JPEG, PNG and WebP up to 10 MiB (10,485,760 bytes). Each image side can have at most 8,192 pixels. The whole image can have at most 32,000,000 pixels. The API strips image metadata and retains PDF metadata until B19/S3. A Confirm token permits removal. | 2026-12-27 | session B09/S5 | `apps/api/src/services/ledger/attachment-file.ts`, `apps/dashboard/src/components/sheets/registry.ts` | B09/S5, B09/S7, B18/S5, B19/S3, B28/S8 |
