# Pending register rows for `alex/b18-s2-merchants-resolution`

Stack lane: `c`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-362 | **Keep ambiguous Merchants unresolved.** Use the confidence values and pattern bounds in the B18 contract. Require a trigram score of at least 0.60 and a lead of at least 0.05 over the next distinct Merchant. Give each Merchant only its best score. | 2026-12-28 | session B18/S2 | `packages/merchants/src/resolve.ts` | B18/S2 |
