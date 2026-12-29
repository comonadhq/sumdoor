# Pending register rows for `alex/b14-s4-refunds-flow-type`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S4) — [#698](https://github.com/comonadhq/sumdoor/pull/698) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-237 | **Refunds use one purchase rule.** Lane A derives Kind from 180 days of Merchant history. For a match within 90 days it selects the latest eligible purchase, then the lowest ID. A null Merchant cannot match. A refund without a match reduces spend in its Category in proportion to the amounts. Any excess goes to Refunds. Ledger reads Enrichment's `categoriesByIds`. B18 calls `writeMerchantPatches` after Merchant assignment and on `category.updated`. Lane B uses the rule on `ledger.import_csv`, Import undo and restore. Lane C reuses the purchase snapshot on retry and derives it in the target Base currency on a switch. B15 reads the FX difference in `reportRows`. B22 reads `budgetRows`. Both derive `refundOfId` on read. | 2026-12-29 | session B14/S4 | `apps/api/src/services/ledger/refunds.ts` | B14/S4 |
