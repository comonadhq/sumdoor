# Pending register rows for `alex/b18-s3-enrichment-job`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S3) — [#673](https://github.com/comonadhq/sumdoor/pull/673) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-363 | **Keep the Space ID out of Trigger run data.** The consumer takes a Space ID and one source ID. Send the source ID and a digest of both IDs to Trigger. Hash the dispatch key too. The worker checks the digest against the Space that owns the source before it reads candidates. | 2026-12-28 | session B18/S3 | `packages/jobs/src/trigger.ts` | B18/S3 |
