# Pending register rows — `alex/b09-s2-filters-search-chips`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B09 | in progress (S2) — [#619](https://github.com/comonadhq/sumdoor/pull/619) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-228 | **URL parameters of `transactions.ts` (S2), `filter_chip` and `list_action` place props, `shortcuts.tsx`, and `transactions_search` / `tags_list` Doors.** `TRANSACTIONS_PARAMS` adds `q` (string -> trimmed search text up to 200 chars, routed to `transactions.search` when non-empty and `transactions.list` otherwise), `flowType` (`FLOW_TYPES` array -> `flowType`), and `synthetic` (strict `"true" \| "false"` boolean parser -> `synthetic`; invalid text leaves the query). `isFiltered(query, searchText)` counts non-empty `searchText` as an active filter. `TRANSACTION_PLACES` opens `filter_chip` (`after: "account" \| "currency" \| "flow_type" \| "kind" \| "status" \| "tag" \| "synthetic" \| "import_batch" \| "period"`, props `{ query: TransactionsQuery, searchText: string }`) and `list_action` (`after: "filters"`, props `{ query: TransactionsQuery, searchText: string }`). `search-filter.tsx` renders one removable chip per active filter, reuses B10's `FlowTypeChip`, and renders a whole-sentence Import batch chip from `?importBatch=<id>` with no picker. `shortcuts.tsx` exports `TRANSACTIONS_SHORTCUTS`, `stepPeriod` (stepping from the month of the newest loaded row when the URL holds no period), `isShortcutBlocked` (guarding inputs, listboxes and dialogs), `useTransactionsShortcuts`, and `TableShortcutsFooter`. `transactions.search` (`GET /v1/transactions/search`, MCP `transactions_search`, CLI `sumdoor tx search`, scope `transactions.read`) mounts B07/S5's FTS + trigram search with the same `Read<{ items, nextCursor }>` `partial` coverage (`history_shallow`) and ECB attribution as `transactions.list`. `tags.list` (`GET /v1/tags`, MCP `tags_list`, CLI `sumdoor tags list`, scope `transactions.read`) returns `Read<{ id, name }[]>` (`ready` or `empty`). Open question 30 measurement ran on lane `a` (Oct 2026, 24 rows, 100 calls after 10 warmup). `listTransactions` on a `sumdoor_api` connection under `SET LOCAL ROLE authenticated` took 1.72 ms p50 and 3.16 ms p95. Door `transactions_list` (`GET /v1/transactions` with `pat-read`) took 7.62 ms p50 and 11.40 ms p95. Added time is +5.90 ms p50 and +8.23 ms p95. | 2026-12-27 | session B09/S2 | `apps/dashboard/src/lib/search-params/transactions.ts`; `apps/dashboard/src/components/transactions/{registry.ts,search-filter.tsx,shortcuts.tsx}`; `apps/api/src/services/ledger/{transactions.ts,tags.ts}`; `apps/api/src/trpc/routers/{transactions.ts,tags.ts}` | B09/S2; B09/S3–S9; B15/S4; B24; B28/S8 |
