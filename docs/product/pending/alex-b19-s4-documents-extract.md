# Pending register rows for `alex/b19-s4-documents-extract`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S4) · [#706](https://github.com/comonadhq/sumdoor/pull/706) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-372 | **Allow eight seconds per fast call.** On `unavailable` for a PDF, retry once with the text layer. Read at most 20 pages within two seconds. Send at most 100,000 characters from the text layer or a plain text original. Keep the original on failure. Require 100% per field on the six reviewed synthetic cases, including missing values. Measure live model accuracy separately. | 2026-12-29 | session B19/S4 | `docs/product/blocks/B19.md`, `packages/documents/goldens/profile.json` | B19/S4 |
