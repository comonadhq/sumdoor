# Pending register rows · `alex/b21-s3-duplicate-candidates`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S3) · [#740](https://github.com/comonadhq/sumdoor/pull/740) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-266 | **Use one rule for statement overlaps (DZ-104).** Compare each line with the existing Ledger in the target Account. Use booked dates up to three days apart. Preview writes nothing. After the load commits, check current rows again. Keep one decision per ordered pair. An Import sends no review notice. | 2026-12-29 | session B21/S3 | `apps/api/src/services/ledger/duplicates.ts`, ADR 0014 §D3, [#740](https://github.com/comonadhq/sumdoor/pull/740) | B21/S3 |
