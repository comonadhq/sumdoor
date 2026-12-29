# Pending register rows for `alex/b19-s4b-extraction-cascade`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S4b) · [#707](https://github.com/comonadhq/sumdoor/pull/707) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-373 | **Keep valid fields through extraction.** Split 80 points among critical fields and 20 among details. Weight each valid field by its confidence percentage. Give full credit when the answer omits confidence. Round the score down. Below 70 use the smart model. Keep the first value on a tie. Retry only gaps with the smart model. Keep the eight second call bound. Repair only exact results. Require 100% per field on the two reviewed synthetic invoices. Read earlier invoices in pages of 100 by ID. | 2026-12-29 | session B19/S4b | `docs/product/blocks/B19.md`, `packages/documents/goldens/cascade-profile.json` | B19/S4b |
