# Pending register rows for `alex/b18-s8-merchants-page`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S8) — [#691](https://github.com/comonadhq/sumdoor/pull/691) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-368 | **Prefer a Space alias for a receipt.** A receipt has no bank Provider, so Enrichment applies the resolver to each Provider. If any result uses a Space alias, compare only those results. Otherwise compare the global results. If the Merchant IDs differ, B19 gets no guess. For one Merchant, use the alias order before trigram, then confidence and alias ID. Return only the approved name, ID, source and confidence. | 2026-12-28 | session B18/S8 | `apps/api/src/services/enrichment/read-contracts.ts` | B18/S8 |
