# R6 — @hono/mcp timeline for MCP SDK v2 / spec 2026-07-28

**What:** When `@hono/mcp` will move to MCP TypeScript SDK v2 (spec 2026-07-28), and whether SDK v2's own fetch-native transport runs on Bun without it.
**Why:** D37 puts MCP on SDK v1 through `@hono/mcp` and schedules a v2 switch (B33) after a spike (B25). Both depend on this answer.
**How:** I checked the npm registry metadata, the honojs/middleware and modelcontextprotocol/typescript-sdk repositories (commits, issues, PRs, CI, release notes), the published tarballs, the SDK v2 docs and the spec changelog. I also ran a local Bun smoke test. All sources were read on 2026-10-08.

## Answer

**`@hono/mcp`: there is no timeline, and Nech should not wait for one.** The latest release, 0.3.2, peer-depends on `@modelcontextprotocol/sdk ^1.29.0` (v1). Nothing on `main`, in any issue or PR, or from any maintainer mentions v2 or 2026-07-28. The SDK's v1.x line will never implement 2026-07-28. So `@hono/mcp` can only support the new spec through a rewrite onto the new packages, and nobody has started or announced one.

**Fetch-native transport on Bun: yes, and it is the documented default.** SDK v2 (`@modelcontextprotocol/server` 2.3.1, stable since 2026-07-27) has `createMcpHandler(factory)`, which returns `{ fetch }`, a web-standard `(Request) => Promise<Response>`. The docs name Bun as a target where `export default handler` is the whole mount. The SDK's CI runs a Bun 1.x smoke test, but only against the lower-level `WebStandardStreamableHTTPServerTransport`; the `createMcpHandler` dual-era tests run on Node only. So Bun support for `createMcpHandler` rests on the local reproduction, which the verifier re-ran. I checked it locally on Bun 1.4.2, with and without Hono: it serves 2026-07-28 (`server/discover`, `Mcp-Method`/`Mcp-Name`, no sessions) and 2025-11-25 clients from one stateless endpoint. Inside Hono you pass it `c.req.raw`. The official `@modelcontextprotocol/hono` adapter is optional: it adds body parsing and Host/Origin guards, and plain `new Hono()` also works.

**What it decides:** B33's "SDK v2 switch" is unblocked and no longer depends on Hono, so drop `@hono/mcp` from the plan. **Recommendation for the owner:** amend D37 so B05 builds the `packages/mcp` seam on SDK v2 from W0. The default `legacy: 'stateless'` keeps 2025-era Claude and ChatGPT connectors working (D56). B25's "MCP v2 spike" then becomes a conformance leg that runs on Bun, because upstream CI does not cover `createMcpHandler` there, and B33 shrinks to CIMD, RFC 8707 audience, MCP Apps and webhooks. If D37 stays on v1, B33 must land before v1's support floor of **≥ 2027-01-27**.

## Findings

1. **`@hono/mcp` is still on v1.** Latest is 0.3.2 (published 2026-08-18). Its peer dependencies are `@modelcontextprotocol/sdk ^1.29.0`, `hono *`, `zod`, `hono-rate-limiter` ([npm registry](https://registry.npmjs.org/@hono/mcp), 2026-10-08). `main` declares the same ([package.json](https://github.com/honojs/middleware/blob/main/packages/mcp/package.json), 2026-10-08).
2. **There is no v2 work upstream.** The last functional commit to `packages/mcp` was 2026-08-18, an SSE `onclose` fix ([commits](https://github.com/honojs/middleware/commits/main/packages/mcp), 2026-10-08). Searching the honojs org for `modelcontextprotocol/server`, `2026-07-28` and "mcp v2" returns nothing relevant. The open MCP items are all v1-era:
   - a fix changing status 404 → 400 for an unsupported protocol version ([#2163](https://github.com/honojs/middleware/issues/2163); @yusukebe passed it to the package maintainer on 2026-10-01; [PR #2165](https://github.com/honojs/middleware/pull/2165) is open with a patch changeset);
   - a stale feature PR, "Added MCP Proxy" ([#1661](https://github.com/honojs/middleware/pull/1661), opened 2025-12-25, last updated 2026-01-20).

   I found no maintainer statement on v2 either way.
3. **Supporting v2 would mean a rewrite, not a version bump.** The 0.3.2 dist imports from v1-only paths (`@modelcontextprotocol/sdk/types.js`, `…/server/auth/errors.js`, `…/shared/auth.js`) and implements the `initialize`/`Mcp-Session-Id` model (read from the [npm tarball](https://registry.npmjs.org/@hono/mcp/-/mcp-0.3.2.tgz), 2026-10-08). SDK v2 splits into separate packages and needs a codemod for import paths ([upgrade guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2), 2026-10-08). Midday imports only `StreamableHTTPTransport` from `@hono/mcp` (`apps/api/src/rest/routers/mcp.ts`).
4. **v1.x will never get 2026-07-28.** The v1.x README says support for 2026-07-28 "is not planned for v1.x", and v1.x gets fixes "for at least six months after the v2 release (2026-07-27)" ([v1.x README](https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/README.md), 2026-10-08). v1 is now at 1.32.1 (2026-10-05).
5. **SDK v2 is stable and implements the 2026-07-28 spec.** server, client and core 2.0.0 shipped 2026-07-27. They are now at 2.3.1 (2026-10-05), and `@modelcontextprotocol/hono` is at 2.0.2 (2026-10-02) ([npm](https://registry.npmjs.org/@modelcontextprotocol/server), 2026-10-08). The server README says it implements 2026-07-28 ([README](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/server/README.md), 2026-10-08). The 2.0.0 notes describe three changes: aligning the wire format with the final spec, moving `serverInfo` into `_meta`, and stripping optional whitespace from `MCP-Protocol-Version`/`Mcp-Method`/`Mcp-Name` "across Fetch runtimes" ([server@2.0.0](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/%40modelcontextprotocol%2Fserver%402.0.0), 2026-10-08).
6. **What the spec changes.** 2026-07-28 drops sessions and `initialize` (SEP-2567/2575). It requires `server/discover`, requires `Mcp-Method`/`Mcp-Name` on POST (SEP-2243), and deprecates DCR in favour of CIMD ([changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog), 2026-10-08).
7. **The fetch-native entry.** `createMcpHandler(factory)` returns `{ fetch, close, notify, bus }` and builds a fresh server for each request. The factory receives `era`, `authInfo` and `requestInfo`. The docs say: "On a web-standard runtime — Cloudflare Workers, Deno, Bun — `export default handler` is the entire mount" ([Serve over HTTP](https://ts.sdk.modelcontextprotocol.io/v2/serving/http); [web-standard](https://ts.sdk.modelcontextprotocol.io/v2/serving/web-standard), 2026-10-08).
8. **Hono without `@hono/mcp`.** `createMcpHonoApp()` is `new Hono()` plus JSON body parsing and Host/Origin guards. The route calls `handler.fetch(c.req.raw, { parsedBody, authInfo })`, with "no Node adapter" ([Serve with Hono](https://ts.sdk.modelcontextprotocol.io/v2/serving/hono), 2026-10-08). Its peer dependencies are `hono ^4.11.4` and `@modelcontextprotocol/server ^2.3.0`. The page does not say the adapter is optional. The verifier mounted `handler.fetch(c.req.raw)` in plain `new Hono()` on Bun 1.4.2, and both eras worked. Without the adapter, nothing checks Host or Origin (see caveats).
9. **Bun is in the SDK's CI, but only as a smoke test.** The `test-runtimes` job runs a matrix of `bun 1.x` and `deno v2.x` ([main.yml](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/.github/workflows/main.yml), 2026-10-08). On Bun, `test:integration:bun` runs only `bun.test.ts`, a single tool-call test. That test uses `WebStandardStreamableHTTPServerTransport` with a default client, not `createMcpHandler` and not a client pinned to 2026-07-28. `createMcpHandler.test.ts` covers both eras and both legacy postures, but it runs on Node via `toNodeHandler` ([bun.test.ts](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/test/integration/test/server/bun.test.ts); [test/integration/package.json](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/test/integration/package.json), 2026-10-08).
10. **Local reproduction** (first-hand, 2026-10-08). Setup: Bun 1.4.2, server/client 2.3.1, hono adapter 2.0.2, hono 4.12.14. Results:
    - A client pinned to `2026-07-28` landed on era `modern`. The wire showed `server/discover` and then `tools/list`/`tools/call`, carrying `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method` and `Mcp-Name: profile_get`, with no session header.
    - A default client landed on era `legacy` (2025-11-25), served by the same factory.
    - A raw POST without `Mcp-Method` got a 400 with JSON-RPC `-32020` (header mismatch).
    - A bare `Bun.serve({ fetch: handler.fetch })` worked with no Hono at all.
    - `authInfo` reached the tool as `ctx.http.authInfo`.
11. **Legacy posture.** The default is `legacy: 'stateless'`, which serves 2025-era clients per request. Legacy GET/DELETE get a 405. `legacy: 'reject'` makes the endpoint modern-only ([legacy clients](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients), 2026-10-08).
12. **Auth on fetch hosts.** `requireBearerAuth` from `@modelcontextprotocol/server` works with `fetch(request)` handlers. Its `expectedResource` option (added in 2.3.0) checks the token's audience. `oauthMetadataResponse` serves RFC 9728/8414 documents. The v1 authorisation-server helpers are frozen in `server-legacy/auth` ([authorization](https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization); [v2.3.0 notes](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.3.0), 2026-10-08).
13. **Caveats.**
    - Minor releases change behaviour: 2.3.0 is "one server per request", and `connect()` rejects while already connected.
    - `createMcpHandler` does no Host/Origin validation by default ([#2844](https://github.com/modelcontextprotocol/typescript-sdk/issues/2844), open).
    - The Origin default is parked until spec discussion #3370 ([#2852](https://github.com/modelcontextprotocol/typescript-sdk/issues/2852), closed 2026-09-30).
    - The v2 packages are licensed **Apache-2.0**; v1 and `@hono/mcp` are MIT ([npm](https://registry.npmjs.org/@modelcontextprotocol/server/2.3.1), 2026-10-08).
14. **The current MCP Apps line requires v2.** `@modelcontextprotocol/ext-apps` 2.0.3 (2026-09-25) peer-depends on core and client `^2.0.0`, plus server `^2.0.0` as an optional peer ([npm](https://registry.npmjs.org/@modelcontextprotocol/ext-apps), 2026-10-08). The last v1-compatible release is 1.7.5 (2026-07-23, peer `@modelcontextprotocol/sdk ^1.29.0`). No 1.x release has followed it. Midday uses ext-apps `^1.3.2` on v1.

## Implications for Nech

- **D37 (owner decision):** reword to "MCP = SDK v2 `createMcpHandler` behind the `packages/mcp` seam, mounted in Hono via `c.req.raw`; `@hono/mcp` not used". Remove the "explicit V1 block to migrate". If D37 is kept as it is, add a programme risk: B33 must land before 2027-01-27.
- **ADR 0011:** keep the SDK-agnostic descriptors, so a descriptor becomes `registerTool` inside the per-request factory. Record that 2025-era clients are served with `legacy: 'stateless'`, and that Host and Origin are checked in front of the handler: `createMcpHonoApp({ host: '0.0.0.0', allowedHosts: ['api.nech.ai'] })` or `hostHeaderValidationResponse`. Add an Apache-2.0 entry to `NOTICE.md`.
- **B01:** remove `@hono/mcp` from the forked `apps/api`. Run `npx @modelcontextprotocol/codemod@latest v1-to-v2` on the ported midday MCP code.
- **B05:**
  - Pin exact versions (`@modelcontextprotocol/server@2.3.1`), because minor releases change behaviour.
  - Keep the factory cheap and build pools at module scope, which fits Fly's pool of 8.
  - Nech's own OAuth AS verifies the token in Hono middleware and passes `authInfo` to the handler.
  - Choose `responseMode` (`'json'` drops mid-call notifications). This interacts with midday's note that the notification outbox has to open before the tool runs.
- **B25:** replace the "MCP v2 spike" with a conformance leg in the D56 connector contract test. Run it on Bun, because upstream CI only smoke-tests Bun with the lower-level transport. Run the handshake in both eras (a client pinned to 2026-07-28 and a legacy client), plus the raw-header 400 check. The `r6-spike/spike.ts` shape is reusable.
- **B33:** remove "SDK v2 switch" from scope. Keep:
  - CIMD
  - RFC 8707 via `requireBearerAuth({ expectedResource })`
  - MCP Apps on ext-apps 2.x
  - the decision on `legacy: 'reject'`
- **Tickets:** close R6 under #124. No watch ticket on honojs/middleware is needed unless D37 stays on v1.

## Unresolved

- **Owner:** adopt v2 from W0 (amend D37) or stay on v1 until B33?
- **Connector support:** whether Claude.ai and ChatGPT connectors already speak 2026-07-28 is not established here. `legacy: 'stateless'` makes it non-blocking, but confirming it needs a live connector handshake with account access (D56).
- **Hono's intent:** no public statement from the Hono maintainers on `@hono/mcp` v2. Only asking upstream would settle it.
- **v1 end of life:** no date is published beyond "at least six months".
- **Production path:** SSE and keep-alive behaviour through the Fly `lhr` proxy is untested; the reproduction was local only.
- **MCP Apps port:** I have not checked how much ext-apps 2.x's API differs from midday's v1 MCP Apps code.

## Sources

- https://registry.npmjs.org/@hono/mcp (2026-10-08)
- https://github.com/honojs/middleware/blob/main/packages/mcp/package.json (2026-10-08)
- https://github.com/honojs/middleware/commits/main/packages/mcp (2026-10-08)
- https://github.com/honojs/middleware/issues/2163 · https://github.com/honojs/middleware/pull/2165 · https://github.com/honojs/middleware/pull/1661 (2026-10-08)
- https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/README.md (2026-10-08)
- https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/server/README.md (2026-10-08)
- https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/%40modelcontextprotocol%2Fserver%402.0.0 (2026-10-08)
- https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.3.0 · https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.3.1 (2026-10-08)
- https://registry.npmjs.org/@modelcontextprotocol/server · https://registry.npmjs.org/@modelcontextprotocol/hono · https://registry.npmjs.org/@modelcontextprotocol/ext-apps (2026-10-08)
- https://ts.sdk.modelcontextprotocol.io/v2/serving/http · /serving/hono · /serving/web-standard · /serving/legacy-clients · /serving/authorization · /protocol-versions · /migration/upgrade-to-v2 (2026-10-08)
- https://github.com/modelcontextprotocol/typescript-sdk/blob/main/.github/workflows/main.yml · https://github.com/modelcontextprotocol/typescript-sdk/blob/main/test/integration/test/server/bun.test.ts · https://github.com/modelcontextprotocol/typescript-sdk/blob/main/test/integration/package.json (2026-10-08)
- https://github.com/modelcontextprotocol/typescript-sdk/issues/2844 · https://github.com/modelcontextprotocol/typescript-sdk/issues/2852 (2026-10-08)
- https://modelcontextprotocol.io/specification/2026-07-28/changelog (2026-10-08)
- Local reproduction: `scratchpad/r6-spike/{spike.ts,bare.ts}` (Bun 1.4.2, 2026-10-08)

## Verification

**Date:** 2026-10-08. An adversarial pass re-opened each primary source: the npm registry JSON, GitHub through `gh api`, the SDK docs, and the spec changelog. It also re-ran `r6-spike/spike.ts` and `bare.ts` on Bun 1.4.2 and added a plain-Hono check (`r6-spike/verify-plain-hono.ts`).

**Result:** 11 verified, 2 corrected, 0 refuted.

| # | Claim | Verdict | Evidence / note |
|---|---|---|---|
| 1 | `@hono/mcp` 0.3.2 (2026-08-18) peer-depends on `@modelcontextprotocol/sdk ^1.29.0`; `main` is the same | Verified | Registry `time["0.3.2"]` = 2026-08-18T07:23Z. `main` package.json is 0.3.2 with the same peer. |
| 2 | No v2 / 2026-07-28 work in honojs/middleware; the only open MCP items are #2163/#2165 | **Corrected** | No v2 work was found: org-wide searches for `@modelcontextprotocol/server`, `createMcpHandler`, "mcp v2" and `2026-07-28` returned nothing relevant. The last functional `packages/mcp` commit was #2075 (2026-08-18). But PR **#1661** ("Added MCP Proxy", 2025-12-25, stale) is also open. It is v1-era, so the conclusion stands. |
| 3 | v1.x will not implement 2026-07-28 and gets fixes for at least six months after 2026-07-27 | Verified | Quoted from the v1.x README. That makes the support floor 2027-01-27. |
| 4 | SDK v2 is stable (2.0.0 on 2026-07-27, now 2.3.1) and implements 2026-07-28 | Verified | Registry shows 2.0.0 at 2026-07-27T23:55Z and 2.3.1 at 2026-10-05. The server README says "the stable release line, implementing the 2026-07-28 MCP spec". |
| 5 | `createMcpHandler` is a web-standard fetch handler, built per request; on Bun `export default handler` is the whole mount | Verified | The docs say it returns `{ fetch, close, notify, bus }`, that "a fresh instance serves every request", and include the Bun quote. |
| 6 | Hono uses `handler.fetch(c.req.raw, …)` with no Node adapter; `@modelcontextprotocol/hono` adds only body parsing and Host/Origin guards | Verified | The docs say so but do not call the adapter optional. The verifier showed it is optional: in plain `new Hono()`, both eras worked. |
| 7 | SDK CI runs Bun 1.x and Deno 2.x integration tests | **Corrected** | The matrix exists. On Bun, though, it runs only `bun.test.ts`, one test using `WebStandardStreamableHTTPServerTransport` and a default client. `createMcpHandler` and the 2026-07-28 path are not tested on Bun upstream; they are tested on Node only. |
| 8 | Local Bun 1.4.2 reproduction: modern via `server/discover` with `Mcp-Method`/`Mcp-Name` and no session; legacy 2025-11-25 from the same factory; missing `Mcp-Method` gives 400 / −32020; bare `Bun.serve` works | Verified | Re-ran first-hand with identical results. The wire log showed `server/discover` → `tools/list` → `tools/call` (`Mcp-Name: profile_get`), no session id, and the legacy era at `pv=2025-11-25`. The raw POST got 400 with −32020. `bare.ts` reached era `modern`. |
| 9 | Spec 2026-07-28 removes sessions and `initialize`, requires `server/discover` and `Mcp-Method`/`Mcp-Name` (SEP-2243), and deprecates DCR in favour of CIMD | Verified | The changelog lists sessions (SEP-2567), `initialize` and `server/discover` (SEP-2575) as major changes, the headers (SEP-2243) as minor change 4, and DCR (PR #2858) as deprecated item 4. |
| 10 | The default is `legacy: 'stateless'`; `'reject'` makes the endpoint modern-only | Verified | Quoted from the legacy-clients page. Legacy GET/DELETE get 405. |
| 11 | Fetch-native `requireBearerAuth` with `expectedResource` (2.3.0) and `oauthMetadataResponse`; v1 AS helpers frozen in `server-legacy/auth` | Verified | Authorization docs and the v2.3.0 release notes ("New options… `expectedResource` on `requireBearerAuth`"). |
| 12 | ext-apps 2.0.3 peer-depends on SDK v2, so the current MCP Apps line needs v2 | Verified (clarified) | Core and client `^2.0.0` are required peers; server is an optional peer. ext-apps 1.7.5 (2026-07-23) still supports v1, but the 1.x line has had no further releases. |
| 13 | v2 packages are Apache-2.0; v1 `sdk` and `@hono/mcp` are MIT | Verified | Registry `license` fields. `@modelcontextprotocol/hono` is also Apache-2.0. ext-apps is MIT. |

**What changed in this file:**
- **Finding 2:** added open PR #1661.
- **Finding 9 and the Answer:** narrowed the "Bun is covered by CI" wording. Upstream covers Bun only with a smoke test of the lower-level transport, so B25's conformance leg must run on Bun.
- **Finding 8 and the Answer:** recorded the plain-Hono check that shows the adapter is optional.
- **Finding 14:** narrowed the heading to the current line, and noted the optional server peer and the frozen 1.x line.
- **Answer and recommendation:** otherwise unchanged.
