# 0006 — A capability is one annotated tRPC procedure; the doors registry is the only OpenAPI generator and exposes it on tRPC, REST `/v1`, MCP and the `nech` CLI under one scope vocabulary, one error body and one confirm rule; the portal-only list is the only exemption and `parity:doors` fails every other gap

- **Status:** Proposed · lands B05 (CLI generator B25; doors behind `merchants.admin` B18)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D21 (doors = one annotated-tRPC registry, parity extended with the CLI door), D38 (merchant review as doors behind `merchants.admin`), D56 (a connector-ready surface: scopes, 401 challenge, error body), D57 (`@nech/cli`, bin `nech`), D10 / D32 (agent surface MCP + REST + CLI; the Assistant acts only through doors); I13 (audit + confirm on every door); binding corrections "Registry is the only OpenAPI generator" and "CLI command generator from OpenAPI operationIds is new tooling (budget 4 sessions in B25)"; DZ-21, DZ-38, DZ-57
- **Amended:** 2026-10-08 by DZ-68/DZ-70/DZ-72 — Context evidence restated as Nech's requirements; D1, D5, D8 and D9 describe only what Nech builds; D4's identity-step row becomes the Salt Edge EULA-acceptance step (DZ-68); D2 states the rate-limit keys
- **Builds on:** 0004 (the Space comes from the principal), 0009 D2 (the ladder every door runs on), 0009 D7 (`merchants.admin` non-grantable)
- **Context:** Agentic (owner) · Access (scopes, principals) — every context's doors

## Context

**What:** what a capability is in code, which artefacts are generated from it, how the four doors share one scope vocabulary, one error body and one confirmation rule, what may legitimately stay in the dashboard, and the gate that proves the rest. **Why:** Nech is agent-native — the owner runs it from Claude Code, Claude.ai, ChatGPT and a terminal as much as from the dashboard — and one capability exposed through four hand-written surfaces drifts within a wave, while a surface that reaches the database directly (an MCP tool calling a query function, a REST route on an admin client) bypasses the tenancy ladder entirely. **How:** one annotated-tRPC registry is the single source, nothing else generates a door, the CLI is a fourth generated door, and a parity script makes a missing door a red build rather than a review comment. The MCP transport, OAuth server and connector contract are ADR 0011; the ladder each door runs on is ADR 0009.

Requirements this ADR answers:

| Requirement | Why | Answered in |
|---|---|---|
| One capability has one source; its four doors are generated from it | four hand-written surfaces (tRPC routers, REST routes with their own schema files, hand-registered MCP tools, a CLI with one folder per group) are one change in four places with nothing proving they agree | §D1 |
| No door reaches the database except through a procedure on the ladder | an MCP tool that calls a query function, or a REST route on an admin client, runs outside RLS | §D1, ADR 0009 D1 |
| OpenAPI 3.1 is an output of the registry, rendered by Scalar | a second generator is a second truth | §D2 |
| Scopes are Nech's per-context vocabulary with aliases by explicit table | a naming rule (`endsWith('.read')`) silently grows an old token when a scope is added | §D5 |
| Bearer prefixes name the product and the credential kind: `nech_at_` (OAuth), `nech_pat_` (API key) | the prefix is how one middleware dispatches, and how a leaked token is recognised by secret scanners | §D5 |
| The CLI keeps one global contract: `--json`, `--agent`, `--yes`, `--dry-run`, typed exit codes | agents script the CLI; a flag or exit code that moves breaks them | §D8 |
| A destructive call is two calls on every door, the first answering the effect and a token | I13 binds every door, not one | §D6 |
| One error body `{ error, code, reason?, requiredScope?, requestId }` on every door | an agent handles one shape; `requestId` traces a failure across doors | §D7 |
| A gate fails a capability missing from any door; exemptions live on one list with a reason | a missing door found in review is found late | §D4, §D9 |

Decision sentences: D21 "Doors = one annotated-tRPC registry (`.meta({rest,mcp,scope})` → REST `/v1` + OpenAPI + scope-filtered MCP; `tooling/parity/doors.ts` extended with CLI door) + … chat-over-MCP in-process"; D38 "Superadmin merchant review exposed as doors (scope `merchants.admin`, `superAdminProcedure('governance')`, platform_audit tee) — curate from Claude/CLI"; D57 "CLI = npm `@nech/cli` (bin `nech`, `bunx @nech/cli`), compiled binaries later"; binding corrections "Registry is the **only OpenAPI generator** (no … `OpenAPIHono createRoute` routers, no `apps/api/src/schemas` zod-openapi)" and "CLI command generator from OpenAPI operationIds is **new tooling**".

## Decisions

### D1 — One annotated procedure is the capability; the registry is the only generator

Implements D21 and the binding correction. A capability is one tRPC procedure in `apps/api/src/trpc/routers/<ctx>.ts` — thin: zod input → `apps/api/src/services/<ctx>` → return — on a rung of ADR 0009 D2's ladder, annotated in `apps/api/src/api/meta.ts`'s shape:

```ts
type RpcMeta = {
  rest?: { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string; summary: string; binary?: boolean };
  mcp?: { tool: string; title: string; description: string;
          readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; confirm?: boolean };
  scope: Scope;
};
```

`apps/api/src/api/registry.ts` walks the app router once at boot and throws on: `rest` or `mcp` without `scope`, or with a scope `packages/permissions` does not know; a procedure of type `subscription`; `mcp` without `rest` (every tool has a REST twin, so an agent without MCP reaches the same capability); `destructiveHint: true` without `confirm: true` (§D6); a duplicate method + path; a tool name that is not §D3's derivation. `apps/api/src/api/translate.ts` turns each descriptor into the REST route and OpenAPI operation (§D2), the MCP descriptor (§D3, ADR 0011 D1) and — through the OpenAPI document — the CLI command (§D8). Nothing else generates any of them: `apps/api` has no `OpenAPIHono` / `createRoute`, no hand-written REST router serving Space data, no zod-openapi schema files and no hand-registered MCP tool; its only plain Hono routes are the protocol routes `oauth`, `well-known`, `mcp` (transport), `files`, `webhooks/*` and `health*`, which B05 builds beside the registry. Plain `zod` v4 is the only schema flavour; a request never reaches a service except through a procedure, so the ladder, the RLS transaction and the audit hook run identically on every door.

### D2 — REST `/v1` and OpenAPI 3.1 are rendered from the descriptors; Scalar serves the reference at `/`

Implements D21.

| Concern | Rule |
|---|---|
| Mount | `apps/api/src/rest/router.ts` mounts `/v1<path>` per descriptor; each route resolves the principal (§D5), checks the scope, builds the procedure input (`translate.ts`: path params; flat query strings with repeated keys for arrays and JSON strings for objects, each shape with a round-trip test; JSON body) and calls the procedure through a server-side caller |
| Document | OpenAPI 3.1 at `/openapi.json` from `apps/api/src/rest/openapi.ts`; `operationId` = the tRPC path (`transactions.list`), unique by construction; `servers[0].url` = `NECH_API_URL`; bearer security scheme for `eyJ…`, `nech_at_…`, `nech_pat_…`; `x-nech-scope` per operation; §D7's error responses on every operation; Scalar renders it at `/` |
| Paths | resource-shaped: `GET /v1/transactions`, `GET /v1/transactions/{id}`, `POST /v1/transactions/{id}/split`; a static verb under a collection is registered before `{id}`, so `/v1/transactions/export` never resolves as an id (`rest-path-shadowing.test.ts`) |
| Stability | `/v1` changes only additively; a breaking change is a new path or a new version prefix, never an edit of a published operation |
| Snapshot | `apps/api/src/__snapshots__/openapi.json` committed; a door change without a snapshot change fails `check` |
| Rate limit | `apps/api/src/api/rate-limit.ts`, one-minute fixed windows in memory per Fly machine, two layers in order: an **address** layer keyed on the client IP alone (refuses a flood before any credential is verified), then a **caller** layer keyed on the caller's own credential — sha256 of an opaque `nech_at_` / `nech_pat_` token, or the **verified** `sub` of a JWT, never a prefix of the `Authorization` header (every JWT of one algorithm shares its first characters) — with an unverifiable bearer in one `unverified` bucket per address; Upstash only beyond one machine (D46) |
| Binary deviation | `rest.binary: true` streams the file a procedure's short-lived signed URL names (`documents.download`); tRPC, MCP and the CLI receive the URL; recorded as `binary_deviation` (§D4) |

### D3 — MCP tools are the same descriptors, filtered by scope

Implements D21 with ADR 0011. A tool's name is the tRPC path in snake case — router and procedure joined by `_`, camel humps split (`merchants.reviewQueue` → `merchants_review_queue`) — and the registry rejects a `.meta.mcp.tool` that differs. The `description` is written for a model: what the tool does, when to prefer it, units (amounts are `amountMinor` + `currency`, never floats) and what a destructive call will ask for. The JSON descriptor is ADR 0011 D1's; `tools/list` is filtered by scope and `disabled_tools` (ADR 0011 D4); the inventory `apps/api/src/mcp/tools.snapshot.json` is committed. No MCP-only tool exists; resources, prompts, MCP Apps and the in-app Assistant read through the same procedures (ADR 0011 D7).

### D4 — The portal-only list is the only exemption, and every row carries a reason

Implements D21's "or recorded portal-only". `packages/permissions/src/portal-only.ts` (re-exported by `apps/api/src/api/portal-only.ts`) holds `PORTAL_ONLY: { procedure, kind: 'portal_only' | 'binary_deviation', reason, lands }[]`; `bun run permissions:verify` fails a row with no reason. A `portal_only` row forbids a descriptor; a `binary_deviation` row is on every door with a different payload. Rows at charting:

| Procedure family | Reason it stays in the dashboard | Lands |
|---|---|---|
| `developer.*` — API keys and OAuth clients: list, mint, revoke | a credential must not mint credentials; a new secret is shown once, in a browser session | B05 |
| `oauth.*` (protocol routes, recorded so the report names them) | consent is the human's act in a browser by definition | B05 |
| Connection callbacks — the Provider redirect legs of a link session | the Provider returns to a browser; the agent door is `connections_initiate`, which answers the connect URL | B13 · B16 |
| Salt Edge EULA acceptance — the step on the first Salt Edge Connection | the User accepts Salt Edge's End User Licence themselves, in a browser; Nech stores only `eula_accepted_at` on `private.saltedge_customers` and collects no identity data beyond the User's email (D49 as amended by DZ-68, ADR 0009) | B16 |
| `preferences.*` — table columns, theme, dismissed hints | presentation state of the dashboard, meaningless to an agent | B06 |
| `superadmin.admins.*` — Platform Admin grants | AAL2 browser session (D34); merchant review is **not** here — it ships as doors behind `merchants.admin` (D38, ADR 0009 D7) | B31 |

`internalProcedure` doors used by jobs (ADR 0005 D7) carry no `.meta` and sit on the list with the reason "jobs → API only". Routes that are not procedures — `/oauth/*`, `/.well-known/*`, `/webhook/*`, `/health*`, the `/mcp` transport — are outside the registry and outside parity. A new row lands in the PR that needs it, naming its block.

### D5 — One scope vocabulary and three bearer forms

Implements D21 and D38. `packages/permissions/src/scopes.ts` holds `{profile, accounts, connections, transactions, transfers, merchants, categories, rules, recurring, budgets, debts, investments, trips, inbox, documents, reports, insights, webhooks}.{read,write}` and `merchants.admin`. A `.meta` names exactly one scope: queries take `.read`, mutations `.write` (or `merchants.admin`). The aliases `read` and `all` expand through an explicit table typed `Record<Scope, { read: boolean; all: boolean }>` — no naming rule, so a scope added later never joins an old token silently. `merchants.admin` is in neither alias, cannot be requested by an OAuth client, and may be minted onto an API key only by a Platform Admin (ADR 0009 D7). The list is append-only; a block adds its scopes in the PR that adds their first door.

Bearer dispatch by prefix in `apps/api/src/rest/middleware/auth.ts` (opaque tokens are looked up by their sha256, cached behind `packages/cache`): `eyJ…` Supabase JWT → the User's full set, plus `merchants.admin` only for a Platform Admin; `nech_at_…` OAuth token → the consented scopes; `nech_pat_…` API key → its `scopes[]`, minus the tools in its `disabled_tools[]`. `apps/api/src/api/resolve-principal.ts` returns one principal shape to all four doors, so the scope check is one function.

### D6 — A destructive door takes a confirm token on every door

Implements I13. `destructiveHint: true` requires `confirm: true` (§D1). The token is minted and checked by one procedure middleware, `apps/api/src/api/confirm.ts`, so the rule is identical on all four doors: a call without a valid token performs nothing and answers the effect sentence — "Deletes 3 Transactions from Amex GBP; their Splits and Tag links go with them" — and a token = HMAC-SHA256 over (procedure, principal id, canonical input hash, expiry + 10 min) under a key derived from `NECH_ENCRYPTION_KEY` (HKDF, info `nech/confirm`). Stateless, so any Fly machine verifies it (ADR 0011 D2), and `docs/DEPLOYMENT.md` §5 gains no secret.

| Door | First call | Replay |
|---|---|---|
| tRPC (dashboard) | `PRECONDITION_FAILED`, `code: CONFIRM_REQUIRED`, `reason` = effect, token | the confirm dialog shows `reason`; Confirm replays with `confirmToken` |
| REST `/v1` | `412` with §D7's body and header `Nech-Confirm-Token` | the same request with header `Nech-Confirm-Token` |
| MCP | a `confirmationRequired` result naming the effect and the token (ADR 0011 D5) | the same arguments plus `confirmToken` |
| CLI | prints the effect; prompts unless `--yes`; `--dry-run` stops here | replays automatically |

The destructive set at the catalogue is ADR 0011 D5's (`transactions_delete`, `duplicates_merge`, `imports_undo`, `connections_disconnect`, `categories_delete`, `rules_delete`, `inbox_delete`, `webhooks_delete`); a later door joins by its annotation. Every mutation, destructive or not, emits ≥ 1 audit-band Activity after commit carrying `actor_kind` and `door` (I13) from the same middleware layer.

### D7 — One error body on every door

Every refusal on every door is `{ error: string, code: string, reason?: string, requiredScope?: Scope, requestId: string }`.

| Condition | tRPC code | HTTP | `code` | Extra fields |
|---|---|---|---|---|
| no, unknown, revoked or expired bearer | `UNAUTHORIZED` | 401 + `WWW-Authenticate: Bearer resource_metadata="…", scope="…"` (ADR 0011 D3) | `UNAUTHORIZED` | — |
| principal lacks the door's scope | `FORBIDDEN` | 403 | `SCOPE_REQUIRED` | `requiredScope` |
| row missing or in another Space (`rowScoped`) | `FORBIDDEN` | 403, byte-identical for both (ADR 0009 D2) | `FORBIDDEN` | none |
| Platform Admin capability or AAL2 missing | `FORBIDDEN` | 403 | `CAPABILITY_REQUIRED` | — |
| input fails zod | `BAD_REQUEST` | 400 | `BAD_REQUEST` | `reason` = first issue path + message |
| state conflict (stale `expectedUpdatedAt`, uniqueness) | `CONFLICT` | 409 | `CONFLICT` | `reason` |
| confirm token absent, expired or bound to other input (§D6) | `PRECONDITION_FAILED` | 412 | `CONFIRM_REQUIRED` | `reason` = effect |
| rate limited | `TOO_MANY_REQUESTS` | 429 + `Retry-After` | `RATE_LIMITED` | — |
| unknown route or operation | — | 404 | `NOT_FOUND` | — |
| anything unmapped | `INTERNAL_SERVER_ERROR` | 500 | `INTERNAL` | generic `error`; the raw error goes to logs and Sentry only |

`requestId` is the `x-request-id` the API assigns, or accepts from the caller, and echoes as a header; it is on every log line, Sentry event and PostHog `API Request` / `MCP Tool Called` / `CLI Command` event, so one id traces a failure across doors. MCP returns the same object as the tool error (ADR 0011 D5); a hidden tool answers 403 with `requiredScope`, never 404 (ADR 0011 D4). The CLI prints `error` and `reason`, turns `BAD_REQUEST` issues into flag hints, and exits `0` success · `1` error · `2` usage · `3` 401/403 · `4` confirmation declined.

### D8 — The CLI is the fourth door, generated from operationIds

Implements D57 and the binding correction (generator budgeted 4 Sessions in B25). `packages/cli` publishes `@nech/cli` with bin `nech`, runnable as `bunx @nech/cli`; compiled binaries come later. B05 writes its shell — argument parsing, output modes, config, auth and the typed `CliError` whose `exitCode` is §D7's table — and B25 adds the generated commands.

| Concern | Rule |
|---|---|
| Global flags | `--json` (default when piped) · `--table` · `--agent` (JSON, no prompts, no spinners) · `--yes` · `--dry-run` · `--profile <name>` · `--stdin` — the CLI's stable global contract |
| Auth | `nech auth login`: a loopback HTTP server on `127.0.0.1` at an OS-chosen port; a public client registered by DCR at `/oauth/register` with `redirect_uris: ["http://127.0.0.1:<port>/callback"]` (RFC 8252 loopback); the browser opened on the authorise URL with `client_id`, `redirect_uri`, a random `state` (16 bytes) and a PKCE S256 `code_challenge`; the callback refuses a `state` mismatch and HTML-escapes anything it echoes; the code is exchanged with the `code_verifier` (ADR 0011 D3). `nech auth token --token-stdin` (API key); refresh rotation; `nech auth whoami`; config `~/.config/nech/config.json`, mode 0600 |
| Commands | `tooling/cli/generate.ts` (B25) reads the committed OpenAPI snapshot at build time and emits one command per `operationId`: noun from the router segment through an alias table (`transactions` → `tx`), verb from the procedure (`list`, `get`, `update-bulk`), flags from the input schema (arrays repeatable, objects as JSON), table columns from the response schema |
| W0 stub | B05 hand-writes `nech auth *` and `nech profile get` in the generator's shape, so B25 swaps the source, not the UX |
| Inventory | `packages/cli/src/__snapshots__/commands.json`, the table `parity:doors` reads as the CLI door |
| Telemetry | PostHog `CLI Command` with the command as a property (D62) |
| Groups at V1 | `auth`, `accounts`, `connections`, `tx`, `transfers`, `merchants`, `rules`, `recurring`, `budgets`, `debts`, `investments`, `trips`, `inbox`, `reports`, `insights`, `export` (final §5) |

### D9 — `parity:doors` fails every capability missing from any of the four doors

Implements D21. `tooling/parity/doors.ts` walks the registry, `PORTAL_ONLY` and the CLI command inventory, writes `tooling/parity/report.md`, and runs as `bun run parity:doors` and as a `docs:check` leg.

| Verdict | Fatal | Meaning |
|---|---|---|
| `all doors` | no | tRPC + REST + MCP + CLI |
| `recorded` | no | a `portal_only` row with its reason, or a `binary_deviation` on every door |
| `rest only` | **yes** | a REST descriptor without an MCP tool |
| `no cli` | **yes** | REST + MCP without a generated CLI command |
| `forbidden door` | **yes** | a `portal_only` row that is also mounted |
| `gap` | **yes** | a procedure on tRPC alone with no row |

The same leg checks I13's static half (every `destructiveHint` carries `confirm`; every mutation is built on a rung carrying the audit middleware); `apps/api/src/__tests__/i13-doors-emit-audit.test.ts` proves the runtime half on a fixture router.

## Consequences

- Easier: a door is one `.meta`, and its REST route, OpenAPI operation, MCP tool, CLI command and reference page follow; Claude Code, Claude.ai, ChatGPT, the terminal and the Assistant see the same capability under the same ladder; a reviewer reads one procedure; an agent receives one error shape and one confirmation protocol everywhere.
- Harder: every capability needs a scope, an MCP description written for a model and a REST path; the OpenAPI, tool and command snapshots change on every door PR; destructive doors cost a second round trip on every door, the dashboard included; the CLI generator is new code (B25, 4 Sessions).
- Forbidden: `OpenAPIHono`, `createRoute` or `@hono/zod-openapi` anywhere; a hand-registered MCP tool; a hand-written CLI business command after B25; a procedure that accepts `spaceId` as input; an MCP tool without a REST twin; a destructive door without `confirm`; any error body but §D7's; a bearer prefix other than `nech_at_` / `nech_pat_`; a `portal_only` row without a reason; alias membership by naming rule; `merchants.admin` in an alias or an OAuth grant.
- Migrations: none — `private.api_keys` and `private.oauth_*` are B02's (ADR 0009 D3).
- Tests that prove it: `apps/api/src/api/registry.test.ts` (unknown scope, type `subscription`, `mcp` without `rest`, destructive without `confirm`, duplicate route, tool-name derivation — each throws at boot); `apps/api/src/api/translate.test.ts` (query round-trip per input shape); `apps/api/src/rest/rest-path-shadowing.test.ts`; `apps/api/src/rest/error-shape.test.ts` (§D7 row by row, the 403 byte-identity); `openapi.snapshot.test.ts`; `apps/api/src/mcp/{annotations,tools.snapshot}.test.ts`; `apps/api/src/api/confirm.test.ts` (no token → no write on all four doors; token bound to principal and input; expiry); `packages/permissions/src/scopes.test.ts` (alias table total; `merchants.admin` in no alias; an OAuth request for it refused) and `permissions:verify`; `tooling/parity/doors.test.ts` (every verdict, including `no cli`); `packages/cli/src/__tests__/{exit-codes,dry-run,generate}.test.ts`; `i13-doors-emit-audit.test.ts`; the persona tests of ADR 0009 D8; `tooling/workspace-deps.test.ts` refusing `@hono/zod-openapi`.

## Alternatives considered

- **`OpenAPIHono` routers beside the registry.** Rejected (binding correction): two generators, two zod flavours, and a REST path that can run on an admin client.
- **OpenAPI-first, generating tRPC from the document.** Rejected: tRPC inference and the ladder are the dashboard's daily path; the document is an output, not an input.
- **A tRPC-to-OpenAPI library.** Rejected: no MCP or CLI story; one registry walk renders REST, MCP and the CLI inventory, each with a snapshot test.
- **Hand-registered MCP tools.** Rejected: a tool that calls a query directly skips the ladder, and a hand list drifts from REST.
- **A hand-written CLI per group.** Rejected: sixteen groups of verbs drift from REST within a wave.
- **CLI over tRPC.** Rejected: the CLI must work with an API key against `/v1`, the public contract; tRPC's wire format is not public.
- **Confirm on MCP only.** Rejected: I13 binds every destructive door, and a REST or CLI agent deletes by accident as easily as an MCP client.
- **Server-stored confirm tokens.** Rejected: machine-local state fails the moment a second Fly machine serves (ADR 0011 D2).
- **Three doors, CLI optional.** Rejected: D21 and D57 make the CLI a door.

## Open questions

Mirrored in the B05 and B25 briefs' open questions.

| Ticket | Question | Default | Decide by |
|---|---|---|---|
| — (B05 open question 4) | Rate-limit numbers for `/v1` and `/oauth/register` | 60/min per principal; 10/min per IP on DCR | B05/S2 |
| — (B05 open question 3) | Confirm-token lifetime and storage | answered here and in ADR 0011 D5: signed, stateless, 10 minutes | B05/S4 |
| — (B25) | `operationId` style: the dotted tRPC path or camelCase for third-party SDK generators | dotted path (`transactions.list`); generated SDKs map it | B25 |
| — (B25) | CLI noun aliases beyond `tx` | only `tx` | B25 |
| — (B25) | Confirm token on REST: header, or a body field that generated SDKs surface more readily | header `Nech-Confirm-Token` | B25 |
