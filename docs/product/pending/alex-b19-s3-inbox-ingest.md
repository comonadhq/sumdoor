# Pending register rows for `alex/b19-s3-inbox-ingest`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S3) — [#704](https://github.com/comonadhq/sumdoor/pull/704) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-371 | **Use the SHA-256 digest of checked bytes within each Space for the first path.** Only verified mail can add provenance. Use the [documented host](https://resend.com/docs/api-reference/emails/list-received-email-attachments) `cdn.resend.app` over HTTPS pending R5. Allow three redirects, one refresh on 403 and 60 seconds per receive. Bound each response at 10 MiB. Keep PDFs and drop other files below 100,000 bytes. Use plain text for mail without files. Read 50 rows per page by default and at most 200. | 2026-12-29 | session B19/S3 | `docs/product/blocks/B19.md`, `docs/DEPLOYMENT.md` §5 | B19/S3 |
