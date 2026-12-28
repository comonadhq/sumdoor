# Pending register rows for `alex/b14-s3-transfer-detection`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S3) — [#693](https://github.com/comonadhq/sumdoor/pull/693) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-236 | **Transfer links and spread rebuilds.** Lane A uses Enrichment's `systemCategoryBySlug` for Cash and Access's `baseCurrency` for spreads. T43 routes `transaction.posted` and `base_currency.recomputed` to `ledger.detect_transfers` in both runtimes. A mirror change schedules one balance child after commit. Lane B adds `transfer_id` after `splits` and before `merged_into_id` in Import undo, the Door result and the dashboard. Lane C extends `ledger.retry_snapshots` to cover missing and stale spreads and outflows on or after the rate date. The shared task registry, Activity consumers and test fixtures use these routes. B15 reads `reportRows`. B22 reads `budgetRows` and `balanceOn`. | 2026-12-28 | session B14/S3 | `apps/api/src/services/ledger/transfers.ts` | B14/S3 |
