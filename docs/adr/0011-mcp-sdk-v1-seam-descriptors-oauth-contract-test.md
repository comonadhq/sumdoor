# 0011 — MCP is served by SDK v1 through `@hono/mcp` behind `packages/mcp`, stateless per request, from SDK-agnostic descriptors the doors registry emits; OAuth is DCR now and CIMD + RFC 8707 audience in W5; a CI contract test proves the Claude and ChatGPT connector handshakes

- **Status:** Proposed · lands B05 (contract test and ChatGPT B25; SDK v2, CIMD and MCP Apps B33; assistant in-process B24)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D37 (SDK v1 via `@hono/mcp` behind a seam), D56 (connector targets and contract test), D21 (doors registry → scope-filtered MCP), D10/D32 (agent surface; assistant over the same doors)
- **Builds on:** 0006 (doors registry = sole OpenAPI generator, 4-door parity), 0009 (ladder; `private.api_keys`, `private.oauth_*`)
- **Context:** Agentic

## Context

**What:** which MCP SDK and transport Nech runs today, what the tool catalogue is generated from, how a connector authenticates, and how the spec's 2026-07-28 revision is absorbed without a rewrite. **Why:** the fork's MCP is pinned to SDK v1's session model and its OAuth server is DCR-only, the spec has since gone stateless and deprecated DCR, the hosted connectors (Claude.ai, ChatGPT) still negotiate the older revision, and the owner's daily use starts with `claude mcp add nech` in W0. **How:** emit tools as plain JSON from the registry so two servers can read them, wrap the v1 server in a package that owns the transport, ship DCR with the exact 401 challenge the connectors need, and prove every handshake in CI.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| midday mounts `StreamableHTTPTransport` from `@hono/mcp ^0.2.4` and `McpServer` from `@modelcontextprotocol/sdk ^1.28.0` | `midday:apps/api/src/rest/routers/mcp.ts@e5f45ed0d:9,82,91`, `mcp/server.ts:1,87-88`, `apps/api/package.json:24,52` | v1 session model; `@hono/mcp` 0.3.2 still peer-pins SDK ^1.29 (R6) |
| midday's OAuth AS advertises `registration_endpoint` and serves `/oauth/register`; no `client_id_metadata_document` handling in either donor | `midday:apps/api/src/rest/routers/well-known.ts@e5f45ed0d:35`, `oauth.ts:58-72`; cadae DCR env-gated | CIMD is new work, budgeted in B33 |
| midday chat selects tools with OpenAI embeddings | `midday:apps/api/src/chat/tools.ts@e5f45ed0d:48`, `assistant-runtime.ts:51` | removed (D36); the assistant rides the same descriptors in-process (B24) |
| cadae registry `.meta({rest, mcp, scope})`; `destructiveHint`/`idempotentHint` have no safe default; `confirm` gate opt-in | `cadae:apps/api/src/api/{meta,registry,translate}.ts`, `mcp/server.ts:121-129`; cadae ADR 0021 D6 | ported as the single tool source (ADR 0006) |
| shocking-energy `guardToolRegistration`, error translation, name-or-id resolvers | `shocking-energy:apps/api/src/mcp/{server,types}.ts` | ported into `packages/mcp` |
| MCP spec 2026-07-28: stateless servers, `server/discover`, CIMD preferred, DCR deprecated; TS SDK v2 | research digest; R6 | v1 now, v2 switch in B33 |
| `@hono/mcp` 0.3.2 (2026-08-18) peer-depends on SDK `^1.29.0`; nothing upstream plans a v2 port, and one would be a rewrite; SDK v1.x will never implement 2026-07-28 and is guaranteed fixes only until at least 2027-01-27 | [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md) findings 1–4 | while D37 stands, B33 lands before 2027-01-27 — §D8; amending D37 is G12 (#175) |
| SDK v2 (`@modelcontextprotocol/server` 2.3.1) `createMcpHandler(factory)` returns a web-standard `fetch`; mounted as `handler.fetch(c.req.raw)` in plain Hono on Bun 1.4.2 it served a 2026-07-28 client and a 2025-11-25 client from one stateless handler (`legacy: 'stateless'`); upstream CI exercises it on Node only; it does no Host/Origin check by default; the v2 packages are Apache-2.0 | R6 findings 7–13 | B33/S1's transport exists today and needs no `@hono/mcp` — §D8 |
| Anthropic BM25 tool search is GA on Haiku, Sonnet and Opus 5.5, takes up to 10,000 deferred tools at no extra charge, and searches names, descriptions and argument descriptions; `@ai-sdk/anthropic` exposes `anthropic.tools.toolSearchBm25_20251119()` and per-tool `providerOptions.anthropic.deferLoading`; no Vercel document covers it through the AI Gateway | [R16](https://github.com/nech-ai/nech/blob/research/anthropic-tool-search/docs/research/anthropic-tool-search.md) findings 1–9 | §D7; B24/S1 spikes the Gateway path |
| Claude.ai connector needs `WWW-Authenticate: Bearer resource_metadata=…` on 401 and redirect `claude.ai/api/mcp/auth_callback`; ChatGPT needs `chatgpt.com/connector_platform_oauth_redirect`, `chatgpt.com/connector/oauth/*` | research digest; D56 | redirect allowlist + contract test |

Decision sentences: D37 "MCP = SDK v1 via `@hono/mcp` behind `packages/mcp` seam (stateless server); explicit block to migrate to SDK v2 / spec 2026-07-28"; D56 "Claude Code + Claude.ai connector at W0 (DCR + 401 `resource_metadata`), ChatGPT connector at W3, Cursor/IDEs opportunistic; CI contract test covers Claude + ChatGPT handshakes".

## Decisions

### D1 — The registry emits SDK-agnostic descriptors; `packages/mcp` is the only importer of an MCP SDK

Implements D37 and D21. Each door's `.meta({ mcp })` becomes one JSON descriptor `{ name, title, description, inputSchema (JSON Schema 2020-12 from zod), annotations: { readOnlyHint, destructiveHint, idempotentHint }, confirm, scope, operationId }` written to `apps/api/src/mcp/descriptors.generated.json` and snapshotted in `tooling/parity`. `packages/mcp` exposes `createServer(descriptors, resolve)` and owns the transport; `apps/api`, `apps/jobs`, the CLI and the assistant never import `@modelcontextprotocol/sdk` directly. A v2 server reads the same file (B33).

### D2 — The server is stateless per request

Implements D37. Every `POST /mcp` builds a fresh `McpServer` over a fresh `StreamableHTTPTransport`, registers the scope-filtered descriptors for the principal, serves, and discards. No `Mcp-Session-Id` store, no in-memory session map, no sticky routing — a Fly machine may suspend between requests and more than one may serve. State a client needs (confirm tokens, §D5) is signed and round-tripped.

### D3 — OAuth 2.1 is DCR now, CIMD + RFC 8707 audience in W5

Implements D56. B05 ships the AS adapted from midday: PKCE S256, DCR at `/oauth/register`, RFC 9207 `iss`, refresh rotation, redirect allowlist (`claude.ai/api/mcp/auth_callback`, `chatgpt.com/connector_platform_oauth_redirect`, `chatgpt.com/connector/oauth/*`, port-agnostic loopback for the CLI), and the 401 challenge `WWW-Authenticate: Bearer resource_metadata="https://api.nech.ai/.well-known/oauth-protected-resource", scope="…"`; `Origin` validated. `private.oauth_tokens.resource` exists from B02 so audience can be enforced without a migration; B33 adds `client_id_metadata_document` (SSRF-safe fetch, cached, redirect URIs from the document) and refuses a token whose `resource` is not `https://api.nech.ai`. DCR stays until both connectors prefer CIMD.

### D4 — Tools are filtered by scope; keys carry `disabled_tools`; connectors default to read-only

Implements D21 and ADR 0009 D7. Bearer dispatch by prefix: `eyJ…` JWT (all scopes of the user), `nech_at_…` OAuth token (consented scopes), `nech_pat_…` API key (`private.api_keys.scopes[]`). Scopes are `{profile, accounts, connections, transactions, transfers, merchants, categories, rules, recurring, budgets, debts, investments, trips, inbox, documents, reports, insights, webhooks}.{read,write}` plus presets `read` and `all`; `merchants.admin` is non-grantable (ADR 0009 D7). `tools/list` returns only descriptors whose scope the principal holds and whose name is not in the key's `disabled_tools[]`; the OAuth consent page pre-selects `read`. A call to a hidden tool is `403 { error, code, requiredScope }`, never a 404 that reveals the catalogue.

### D5 — Guard, confirm tokens, resolvers and limits wrap every tool

Implements D21 and I13. `packages/mcp` wraps each handler with `guardToolRegistration`: refuses disabled tools, translates `TRPCError` to MCP errors with the REST body shape `{ error, code, reason?, requiredScope?, requestId }`, emits `MCP Tool Called` (PostHog, fixed name, tool as property). A tool with `destructiveHint: true` (`transactions_delete`, `duplicates_merge`, `imports_undo`, `connections_disconnect`, `categories_delete`, `rules_delete`, `inbox_delete`, `webhooks_delete`) answers a first call with a signed, 10-minute `confirmToken` describing the effect and performs only when the token is replayed. Name-or-id resolvers accept an Account or Merchant by name; list tools apply `truncateListResponse` and `sanitize`; `instructions` embed today's date, the user's locale, timezone and base currency so the model never guesses a currency.

### D6 — A CI contract test performs the Claude and ChatGPT handshakes

Implements D56. `tooling/contract/mcp-handshake.test.ts` (B25; Claude half in B05) runs against the staging API after deploy and on `check.yml` against a local stack: protected-resource discovery → AS metadata → DCR → PKCE authorisation with a seeded consent → token → `initialize` → `tools/list` for both connector profiles (their exact redirect URIs, header sets and scope strings), plus the CLI loopback profile. A failing profile blocks `production.yml`. Targets by wave: Claude Code and Claude.ai at W0 (B05), ChatGPT at W3 (B25), Cursor and other IDEs opportunistic (no profile until one is requested).

### D7 — Resources, prompts, MCP Apps and the assistant all consume the same catalogue

Implements D10, D32 and the synthesis catalogue. Resources `nech://profile`, `nech://categories`, `nech://accounts/{id}`, `nech://transactions/{id}`, `nech://merchants/{id}`, `nech://recurring/{id}`, `nech://debts/{id}`, `nech://reports/{type}`; prompts `monthly_review`, `where_did_my_money_go`, `subscription_audit`, `debt_payoff_plan`, `trip_recap`, `duplicate_cleanup`, `reconcile_statement`, `net_worth_check`, `tax_year_pack` (B25). MCP Apps `ui://nech/{sankey,calendar,trip-map,payoff-plan,receipt-preview}` via `packages/mcp-apps` (B33). The in-app Assistant (B24) runs a `ToolLoopAgent` over the same server through `InMemoryTransport` with Anthropic's BM25 tool search for selection: every door is deferred (`deferLoading`) except a small always-loaded set B24 chooses, so a descriptor's `description` is written keyword-rich, since search reads names, descriptions and argument descriptions ([R16](https://github.com/nech-ai/nech/blob/research/anthropic-tool-search/docs/research/anthropic-tool-search.md)). If the AI Gateway does not pass tool search through (B24/S1), the fallback is a custom search tool that returns `tool_reference` blocks from a local index of these descriptors — no second tool list, no embeddings vendor.

### D8 — SDK v2 is a scheduled switch behind the seam, not a rewrite

Implements D37. B25 runs the spec 2026-07-28 spike (SDK v2 fetch-native transport on Bun, `server/discover`); B33 swaps `packages/mcp`'s server implementation, keeps §D1's descriptors and §D6's contract test unchanged, and keeps the v1 server selectable by env until both connectors speak the new revision. [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md) has answered the spike's transport question: SDK v2's `createMcpHandler(factory).fetch` serves both eras in plain Hono on Bun without `@hono/mcp`, which has no v2 plan. SDK v1.x never implements 2026-07-28 and its fixes are guaranteed only until at least 2027-01-27, so while D37 stands B33 must land before that date.

## Consequences

- Easier: adding a door adds a tool, a REST route, a CLI command and an OpenAPI operation from one `.meta`; the assistant and Claude.ai see the same tools; swapping SDKs touches one package.
- Harder: every destructive door must declare `destructiveHint` and `confirm`; descriptor and tool-inventory snapshots change on every door PR and are reviewed.
- Forbidden: importing the MCP SDK outside `packages/mcp`; a session store; a tool registered by hand; a hidden tool answering 404; `merchants.admin` on a third-party grant; a date-suffixed model id in the assistant (`model-ids.test.ts`).
- Migrations: B02 — `private.oauth_tokens.resource`; B05 — none further.
- Tests: `tooling/parity/doors.test.ts` (every door has tRPC + REST + MCP + CLI or a portal-only entry; descriptor snapshot); `apps/api/src/mcp/filter.test.ts` (scope filter, `disabled_tools`, 403 body); `confirm.test.ts` (destructive tool without token performs nothing); `challenge.test.ts` (401 header byte-exact); `tooling/contract/mcp-handshake.test.ts` (§D6); `packages/mcp/stateless.test.ts` (two requests, two servers, no shared state).

## Alternatives considered

- **Wrap SDK v2 directly now.** Rejected: `@hono/mcp` pins v1, Claude.ai and ChatGPT negotiate 2025-11-25 today, and midday's tested transport is v1; R6 tracks the timeline. Reopened as G12 (#175): [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md) finds `@hono/mcp` has no v2 plan and v2's default `legacy: 'stateless'` serves 2025-11-25 clients from the same handler, so the first two reasons no longer hold; the owner decides.
- **CIMD at W0.** Rejected: neither donor implements it, both connectors fall back to DCR, and SSRF-safe document fetching is a B33-sized item.
- **Stateful sessions with sticky Fly routing.** Rejected: suspend/resume and multi-machine scale-out break it; the spec removes sessions.
- **Tools from midday's `OpenAPIHono createRoute` routers.** Rejected (ADR 0006): two generators, two zod flavours.
- **OpenAI or Gemini embeddings for tool selection.** Rejected (D36): a second vendor for a catalogue of ~150 tools that Anthropic-native tool search covers.

## Open questions

- G12 (#175) ← R6 — amend D37 to build on SDK v2 from W0? [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md): `@hono/mcp` 0.3.2 has no SDK v2 plan; v1 fixes are guaranteed only until at least 2027-01-27; SDK v2 2.3.1's `createMcpHandler(factory).fetch` works in plain Hono on Bun, and its default `legacy: 'stateless'` keeps 2025-era connectors working. Adopting it would drop `@hono/mcp`, add a Host/Origin check in front of the handler (the SDK does none by default), pin exact versions (minor releases change behaviour) and add an Apache-2.0 row to `NOTICE.md`. Default until the owner rules: D37 as written — v1 now, the switch in B33, landed before 2027-01-27.
- R16 — answered by [R16](https://github.com/nech-ai/nech/blob/research/anthropic-tool-search/docs/research/anthropic-tool-search.md): tool search is GA and the AI SDK provider supports it; only the AI Gateway path is unproven, so B24/S1 opens with a spike pinned to `gateway.only: ['anthropic', 'claudeaws']`; fallback per §D7 (D36 holds). Residency note for the owner: the Gateway routes `anthropic` and `claudeaws` globally, and EU pins exist only on `bedrock` and `vertexAnthropic`, the routes most likely to reject tool search.
- ChatGPT connector OAuth specifics (client authentication method, scope separator) are pinned by the B25 profile, not here.
