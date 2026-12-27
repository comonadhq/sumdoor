# Pending register rows for `alex/b09-s7-export-task-doors`

Stack lane: `c`

## programme.md `5

| Block | Status |
|---|---|
| B09 | in progress (S7) · [#642](https://github.com/comonadhq/sumdoor/pull/642) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-58 | **The User asks for an export and reads its status on separate Doors.** `export.transactions` takes `transactions.write` and `plan: none`. It accepts 1 to 200 ids or a list filter with an optional `query`. It saves up to 50,000 distinct ids and returns `{ jobId }`. The default delimiter is `comma`. `job.status` takes `transactions.read` and `{ kind, id }` on `GET /v1/jobs/{id}?kind=export`. Each answer includes `kind` and `status`. An export adds `rowCount`, `expiresAt` and `signedUrl`. Only a completed export gets a link. Each link lasts up to 24 hours and expires within seven days of the request. An import adds `rowCount`. A recompute adds `from`, `to`, `rowsTotal` and `rowsRecomputed`. A stale recompute reads as `failed`. | 2026-12-27 | session B09/S7 | `apps/api/src/trpc/routers/export.ts` and `apps/api/src/trpc/routers/job.ts` | B09/S7, B09/S9, B11, B12, B31 |
| DS-59 | **Only the Fly API handles the files.** The key of `ledger.export` is `ledger.export:<exportId>:<kind>`. The task calls `export.build` with `{ exportId }` and gets `{ rowCount }`. The API calls the same procedure in process for an inline run. The task has one attempt and a maximum duration of 1,800 seconds. The failure and cancellation hooks mark an unfinished row as `failed`. A lost dispatch returns 503 and leaves the row `pending`. After 30 minutes from `created_at`, `job.status` reports an unfinished row as `failed` without a write. This also covers a crash before the hook runs. The rule needs no further migration. Only `export.build` disables the 10 second idle timeout. The client uses the signal of the run without a separate timeout. | 2026-12-27 | session B09/S7 | `apps/jobs/src/tasks/ledger/export.ts` and `apps/api/src/services/ledger/export-contract.ts` | B09/S7, B09/S9, B31/S1 |
| DS-60 | **A zip holds two files and the available Attachments.** The CSV header is `id,effective_date,booked_date,authorized_date,account_id,account_name,display_name,raw_description,counterparty_name,amount_minor,amount,currency,original_amount_minor,original_amount,original_currency,base_amount_minor,base_amount,base_currency,fx_rate,fx_rate_date,status,kind,flow_type,category,tags,notes,splits,attachments,manual,synthetic`. JSON uses the same fields. A missing file keeps its kind with `path: null`. On lane `c`, 5,000 Transactions with 20 small PDF files produced 546,301 bytes. HTTP took 1,128 ms, the connection took 1,088 ms and peak RSS was 196,856 KiB. With 50,000 Transactions and no Attachments the figures were 4,932,558 bytes, 7,696 ms, 7,638 ms and 236,448 KiB. The filter at that size committed in 2,625 ms. The inline Door returned HTTP 200 in 9,625 ms. Storage permits 50 MiB per zip. | 2026-12-27 | session B09/S7 | `apps/api/src/services/ledger/export.ts` and `docs/product/blocks/B09.md` | B09/S7, B31/S1 |
