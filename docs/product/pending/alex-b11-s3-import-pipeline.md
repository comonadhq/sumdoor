# Pending register rows for `alex/b11-s3-import-pipeline`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B11 | in progress (S3) — [#676](https://github.com/comonadhq/sumdoor/pull/676) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-258 | **CSV imports.** The API accepts up to 5 MiB of decoded bytes. Four times the largest T10 copy is 1,072,180 bytes. Each `imports.readFile` call takes `batchId`, `offset` and `length` up to 1 MiB. It returns `file` in base64 and `nextOffset` or null. The largest copy used one call for 268,045 bytes. The load took 1,656 ms for 1,932 rows with no skips or errors. Peak process memory was 258,912 KiB. Eight simultaneous inline loads held 40 MiB of file buffers. Ten jobs with separate connections held 50 MiB in total. The job suite peaked at 385,496 KiB. Each task gets one attempt and 300 seconds. The job stamps `import_batches.started_at` on the first start. Production reads allow 30 more seconds for clock skew and task teardown. At 330 seconds, reads show a batch still at `running` as `failed` without a write. An inline run keeps its state. The API uses 503 `SERVICE_UNAVAILABLE` with `mapping_unavailable` for a required model that cannot answer, `jobs_unavailable` for lost dispatch and `storage_unavailable` for Storage errors. A lost dispatch leaves the batch pending. The API uses 409 `CONFLICT` with `file_removed`, `file_already_imported` or `import_not_pending`. A missing batch and a lost file both give `file_removed` on the private Door. The public Doors hide absent and foreign batches with 403. The API uses 400 `BAD_REQUEST` for `ambiguous_columns`, `signage_required`, `currency_unknown`, `invalid_mapping`, `duplicate_headers`, `empty_file` or `unreadable_file`. Size and target errors name `file` or `targets`. Each target pairs `currency` with `accountId` or null. The preview returns `ready` with `status`, `row_count`, `invalid_row_count`, `rows`, `invalid`, `duplicateCount`, `omitted`, `mapping`, `source`, `signage`, `signageNeedsChoice` and `choices` in `data`. A batch without a clear sign uses `outflow_negative` until the caller chooses. The caller must supply the sign again at confirmation. | 2026-12-28 | session B11/S3 | `apps/api/src/services/ledger/import-contract.ts`, `apps/api/src/services/ledger/import.ts` and `apps/api/src/services/ledger/jobs/import-csv.ts` | B11/S3 |
