# Pending register rows — `alex/s0-mcp-resolvers-lanes`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-405 | **Each lane registers its own MCP Account arguments.** `ACCOUNT_ARGUMENT_OF_TOOL` combines the maps for the Spine and lanes A, B and C (DS-97 (1)). A duplicate tool name stops registration. Lane A keeps its five `id` mappings. A name still requires `accounts.read`. A UUID still requires a visible Account in the caller's Space (DS-205). | 2026-12-29 | session S0 — mcp-resolvers-lanes | `docs/product/blocks/B19.md` §Order and ownership, `apps/api/src/mcp/resolvers.ts`, `apps/api/src/mcp/resolvers.test.ts` | S0 for B19/S6 (#446) |
