# Pending register rows for `alex/b18-s8-merchants-page`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S8) — [#691](https://github.com/comonadhq/sumdoor/pull/691) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-368 | **Keep a receipt with conflicting Merchant matches unresolved.** A receipt does not identify a bank Provider. Enrichment applies the CSV and manual rules to the description in the caller’s Space. If both point to different Merchants, B19 gets no guess. Otherwise it gets the strongest match with the approved name, ID, source and confidence. Private names and aliases stay out of the guess. | 2026-12-28 | session B18/S8 | `apps/api/src/services/enrichment/read-contracts.ts` | B18/S8 |
