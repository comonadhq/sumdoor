# B05/S4 MCP Guard and Stateless Handler Contract

## Criteria

- `[criterion:MCP-stateless]` (`packages/mcp/stateless.test.ts`): Every `/mcp` request builds a fresh `McpServer` instance from the factory with no shared state between principals.
- `[criterion:MCP-conformance]` (`packages/mcp/conformance.test.ts`): The same stateless handler on Bun serves both MCP `2026-07-28` (`server/discover` + `tools/list`) and `2025-11-25` (`initialize` + `tools/list`), refuses a modern POST without `Mcp-Method` with HTTP 400, and enforces `Host`/`Origin` allowlists.
- `[criterion:MCP-boundaries]` (`tooling/mcp-boundaries.test.ts`): Only `packages/mcp` imports `@modelcontextprotocol/server`, only allowlisted MCP packages appear in manifests, and every MCP dependency pins an exact semver version.
- `[criterion:MCP-annotations]` (`apps/api/src/mcp/annotations.test.ts`): Every MCP tool descriptor's hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`) and `confirm` flag agree with its procedure `.meta`.
- `[criterion:MCP-snapshot]` (`apps/api/src/mcp/tools.snapshot.test.ts`): `apps/api/src/mcp/tools.snapshot.json` matches the live doors registry.
- `[criterion:MCP-filter]` (`apps/api/src/mcp/filter.test.ts`): `tools/list` filters by principal scopes and `disabled_tools`; calling any scope-hidden, disabled, or unknown tool returns HTTP 403 (`SCOPE_REQUIRED` or `FORBIDDEN`), never 404; `server/discover` embeds date, locale, timezone, and base currency; `MCP Tool Called` telemetry omits tool arguments; invalid input returns `{ isError: true }` with the REST `BAD_REQUEST` error body.
- `[criterion:MCP-confirm]` (`apps/api/src/mcp/confirm.test.ts`): A destructive tool without a valid HKDF-signed confirm token performs nothing and returns `confirmationRequired` with a 10-minute token bound to procedure, principal, and canonical input; replay executes.
- `[criterion:MCP-limits]` (`apps/api/src/mcp/limits.test.ts`): `truncateListResponse` keeps oversized list outputs within 25,000 characters with `meta` truncation fields, `sanitizeOutput` strips undeclared fields even on parse failure, and `resolveNameOrId` resolves Space UUIDs and case-insensitive names.
