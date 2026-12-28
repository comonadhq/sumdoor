# Pending register rows for `alex/b18-s4-logos-and-uploads`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S4) — [#678](https://github.com/comonadhq/sumdoor/pull/678) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-364 | **Share the header reader and keep the size rules with each caller.** Ledger and Enrichment use the same checks for dimensions, JPEG scans and EXIF orientation. Fly rejects logos above 1 MiB or 2048 px per side before decode. It uses the SHA-256 digest of the final WebP as the version. | 2026-12-28 | session B18/S4 | `apps/api/src/utils/image-file.ts` and `apps/api/src/services/enrichment/logo-upload.ts` | B18/S4 |
