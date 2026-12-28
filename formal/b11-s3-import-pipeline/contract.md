# CSV import

B11/S3 uses ADR 0010 D4 for the checks below.

- `[criterion:B11-TARGET]` Validate the file, mapping, currency and Account before writing. Give each batch its own private object. On rollback, try to remove only successful uploads. A cleanup failure logs the count and preserves the original error. Keep file contents out of telemetry. Accept up to 5 MiB on each Door. Reject decoded NUL characters. Keep preset defaults when the columns match. Limit preview rows before batch ids on MCP.
- `[criterion:B11-ORDER]` Only confirmation schedules work. Only the service and job roles can write the start. Commit it before the first range request. Reject Storage redirects and request uncompressed ranges. Read every range outside the load transaction. Decode the file once and pause the parser between chunks.
- `[criterion:B11-LOAD]` Commit valid rows, counts, invalid line numbers and reasons together. Use balance evidence once a mapping settles the sign. Keep explicit sign choices. Record events for the commit and dispatch enrichment afterwards. If the batch posted any rows, request a balance refresh even if enrichment fails. A rollback leaves no rows. Keep terminal states when failure callbacks arrive late. After 330 seconds a production read reports a running task as failed. This read leaves the stored state intact.
- `[criterion:B11-ONCE]` For a given Account and file hash, check again under the lock before the load. At most one batch can complete while its rows stand. When an attempt finds a completed batch with posted rows, request the refresh with the same key. Leave the batch, Transactions and import Activities unchanged.

Two batches share one Account and file hash. Each needs two ranges. The model treats the load as one transaction and represents its rows and event registrations by the batch id. The negative control removes the second check for a completed batch. It lets both loads commit.
