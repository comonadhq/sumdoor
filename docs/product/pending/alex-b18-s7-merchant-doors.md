# Pending register rows for `alex/b18-s7-merchant-doors`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S7) — [#688](https://github.com/comonadhq/sumdoor/pull/688) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-367 | **Use the same Merchant queries for MCP resources and tools.** The template needs access to `merchants_get`. The list also needs `merchants_search` and gives only public names and URIs. A direct read uses the caller's Space. For a full week, the twentieth most recent submission sets the next free place. | 2026-12-28 | session B18/S7 | `apps/api/src/mcp/server.ts` and `packages/merchants/src/governance.ts` | B18/S7 |
