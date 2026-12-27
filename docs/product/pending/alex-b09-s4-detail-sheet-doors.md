# Pending register rows for `alex/b09-s4-detail-sheet-doors`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B09 | in progress (S4) [#648](https://github.com/comonadhq/sumdoor/pull/648) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-230 | **Transaction sheet sections and field locks.** A `sheet_section` component takes `{ readonly transaction: TransactionDetail }`. Its `after` names `amount`, `category`, `flow_type`, `tags` or `notes`. The sheet renders sections in registry order after that field. S4 reuses the 19 names in `LOCKABLE_TRANSACTION_COLUMNS` (DS-229). The sheet and row show only `category_id`, `flow_type_override` and `notes` from `locked_fields`. The derived `flow_type` and Tags add no lock. | 2026-12-27 | session B09/S4 | `apps/dashboard/src/components/transactions/registry.ts`, `apps/dashboard/src/components/transactions/cells.tsx`, `packages/db/src/queries/transactions.ts` | B09/S4, B09/S5, B14/S6, B18/S5, B19/S6, B28/S8 |
