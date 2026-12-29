# Pending register rows for `alex/b14-s6-transfers-similar-ui`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S6) [#708](https://github.com/comonadhq/sumdoor/pull/708) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-239 | **Transfer review and similar Transactions use the existing services.** Ledger owns pair changes and ranks visible matches in the same Space. Enrichment reads those matches through `similarTransactions` in `services/ledger/read-contracts.ts`. The Transfer filter tests for a pair ID. The sheet distinguishes an unavailable estimate from a cost of 0. Enrichment previews only the selected IDs before the User confirms a Rule. Two B09 changes support the sheet and table. In `transactions-table-config.ts`, the status column has space for the Transfer chip. In `transactions.spec.ts`, the upload test uses `receiptPdf()` because the file must contain a valid PDF page. B21 extends the review view. B18/S5 owns aliases for a Space. | 2026-12-29 | session B14/S6 | `docs/product/blocks/B14.md` | B14/S6 |
