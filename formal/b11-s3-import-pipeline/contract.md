# CSV import

B11/S3 uses ADR 0010 D4 for the checks below.

- `[criterion:B11-TARGET]` Validate the file, mapping, currency and Account before writing. Give each batch its own private object. Remove uploads on rollback. Keep file contents out of telemetry. Allow the owner to read a preview on each Door.
- `[criterion:B11-ORDER]` Only confirmation schedules work. Commit the start before the first range request. Read every range outside the load transaction. Decode the file once and pause the parser between chunks.
- `[criterion:B11-LOAD]` Commit valid rows, counts, invalid line numbers and reasons together. Record the events for that commit. A rollback leaves no rows. Keep terminal states when failure callbacks arrive late.
- `[criterion:B11-ONCE]` For a given Account and file hash, check again under the lock before the load. At most one batch can complete while its rows stand.

Two batches share one Account and file hash. Each needs two ranges. The model treats the load as one transaction and represents its rows and event registrations by the batch id. The negative control removes the second check for a completed batch. It lets both loads commit.
