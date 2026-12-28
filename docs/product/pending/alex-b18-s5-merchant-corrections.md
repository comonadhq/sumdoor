# Pending register rows for `alex/b18-s5-merchant-corrections`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S5) — [#680](https://github.com/comonadhq/sumdoor/pull/680) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-365 | **Keep the correction together for Undo.** Ledger restores the affected Transaction values and locks in the same transaction as the Space alias. For ten open submissions, try again in one day or after a decision. The weekly quota and the rejection pause use the actual dates. | 2026-12-28 | session B18/S5 | `apps/api/src/services/enrichment/events.ts` and `apps/api/src/services/enrichment/submissions.ts` | B18/S5 |
