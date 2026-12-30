# Pending register rows for `alex/b25-s7-mcp-resources-prompts`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B25 | in progress (S1, S2 and S7) · [#772](https://github.com/comonadhq/sumdoor/pull/772) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-382 | Each MCP resource and prompt declares its reads once. All must be visible to the caller. A disabled read or a missing Scope stops the batch before dispatch. The refusal names the required Scope. A missing Door leaves the resource or prompt out of discovery. | 2026-12-30 | session B25/S7 | ADR 0011 D7 and `packages/mcp/src/resources.ts` | B25/S7 |
