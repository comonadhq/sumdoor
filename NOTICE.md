# NOTICE.md — provenance of Nech

**What:** the record of where Nech's code comes from, the permission the fork rests on, and the rule every midday-derived file follows until that permission is recorded. **Why:** Nech is a fork of midday, whose licence is AGPL-3.0 with a non-commercial clause; the fork is lawful only because midday's creator gave the owner permission, and every session must know whether that permission is on file before it copies expression. **How:** read the status table, apply the provenance rule in §2 (fatal while Status reads `verbal`, a warning once it reads `written`), and keep §3 current whenever a dependency with its own terms is added. ADR 0001 records the permission; ADR 0002 pins the fork.

## 1. Status

| Fact | Value |
|---|---|
| Base | midday (`~/Projects/midday`), pinned at commit **`e5f45ed0d`** (ADR 0002); forked once, never re-synced |
| midday licence | AGPL-3.0 with midday's additional non-commercial terms — the pin's `LICENSE`, kept verbatim with midday's copyright line at `LICENSES/midday-AGPL-3.0.txt` (§3, ADR 0001 D3) |
| Permission from midday's creator | **Permission: verbal (T1 pending).** Wayfinder task T1 (owner, HITL) obtains it in writing; the date, the form and where the document is kept are written here when it lands. Scope sought: fork and adapt midday's expression as the base of Nech, a private commercial product on nech.ai. |
| Status | `verbal` — becomes `written` (with the date and where the document is kept) when T1 lands; `docs:check`'s `notice` leg accepts only these two values (ADR 0001 D3) |
| Recorded in | ADR 0001 (`docs/adr/0001-*.md`): the date, the form and the scope; `docs:check`'s `provenance` leg is fatal while Status reads `verbal` and relaxes to a warning when it reads `written` (ADR 0001 D2) — the only relax trigger |
| Nech's own licence | Private repository; no public licence is granted (D9). Open-source / self-host posture is a W5 decision (fog: G7) |
| Contracting entity | Comonad Limited (UK) — data controller; signs every provider and supplier agreement (D47) |

## 2. Provenance rule (ADR 0001 D2 and D6, copied verbatim)

Every midday-derived file's first line, by kind (ADR 0001 D2):

| File kind | First line |
|---|---|
| `.ts`, `.tsx`, `.js`, `.mjs` | `// Derived from midday <path> @e5f45ed0d — <what changed>` |
| `.sql` | `-- Derived from midday <path> @e5f45ed0d — <what changed>` |
| `.css` | `/* Derived from midday <path> @e5f45ed0d — <what changed> */` |
| `.md`, `.mdx` | `<!-- Derived from midday <path> @e5f45ed0d — <what changed> -->` |
| own code after a midday conception | `// Design after midday <path> — own implementation` |

- `<path>` is the file's path in midday at the pin; `<what changed>` is one clause ("renamed to spaces", "money → minor units", "unchanged"). The manifest `tooling/provenance/midday-files.txt` lists every derived path; `bun run docs:check`'s `provenance` leg reds a manifest path without the header and a header naming a path outside the manifest. While Status reads `verbal` a missing header is fatal; once it reads `written` it is a warning, and the outside-the-manifest rule and the never-port greps stay fatal.
- A midday-derived file edited beyond recognition keeps its header; a file written from scratch never carries one.
- Code ported as-is from `~/Projects/cadae` or `~/Projects/shocking-energy` (the owner's IP) carries the first line `// ported from cadae:<path> @ <sha> — <what changed>` (or `// ported from shocking-energy:<path> @ <sha> — <what changed>`) and needs no permission (ADR 0001 D6).
- Numbers, enum values and constants are never taken from midday: they come from the spec of record with a `Source:` line.
- "midday" never appears in UI copy, on the website, in emails or in the CLI banner (forbidden word, `docs:check`).
- If the permission is refused or narrowed, the affected subsystem is reimplemented clean-room (cadae's ADR 0041 regime) and the change is a new ADR amending 0001.

## 3. Third-party licences (placeholder — B01 fills the table from the pinned tree's manifests; every release checklist, `docs/product/sessions.md` §9, re-checks it)

| Component | Licence | Used for | Terms to honour |
|---|---|---|---|
| midday | AGPL-3.0 + non-commercial terms | base of `apps/*`, `packages/*` | permission (§1); provenance headers (§2); the licence text kept below |
| midday `LICENSE` | AGPL-3.0 text, `Copyright (c) 2023-present Midday Labs AB.` | kept verbatim at `LICENSES/midday-AGPL-3.0.txt` from B01/S1 | removed only by an amending ADR once ADR 0001 records `written` permission whose scope covers its removal |
| cadae, shocking-energy | owner's IP | programme kit, doors registry, gates, RLS middleware, CI, e2e, portless | `// ported from <repo>:<path> @ <sha> — <what changed>` header (§2) |
| Geist, Geist Mono | SIL OFL 1.1 (confirm at B06) | dashboard, website, emails, CLI banner (D24, D61) | bundle the font files with their licence |
| lucide | ISC (confirm at B06) | icons (D24) | attribution here |
| OSM Name Suggestion Index | BSD-3 (confirm at B32) | merchant directory seed (W5) | attribution |
| Wikidata | CC0 | merchant domains seed (W5) | — |
| Natural Earth | public domain | 50m country boundaries for the trips map's Data-layer fallback, if the B28/S5 spike does not pick Google's `COUNTRY` boundaries layer (B28) | — |
| Frankfurter / ECB reference rates | MIT (service) · ECB terms (data) (confirm at B12) | `fx_rates` (D19) | ECB attribution where rates are shown |
| Brandfetch, Plaid `logo_url` | supplier terms (R3, R4) | merchant and institution logos | hotlink via plain `<img>` only; no mirroring until written terms (D46) |
| Logo.dev | supplier terms (R4) | logo mirror (W5) | self-host only after written confirmation |
| Google Maps Platform | supplier terms ([R7](https://github.com/nech-ai/nech/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)) | trips map (D33): Maps JavaScript API in 2D with a Map ID; a one-off place-ID seed through Places API (New) | browser key restricted to HTTP referrers and the Maps JavaScript API, a separate server key restricted to Places API (New) (T7); Google's attribution stays on the map; quotas, not budgets, cap spend |
| `@vis.gl/react-google-maps` | MIT (npm registry, 2026-10-08; confirm at B28) | React wrapper for the trips map (B28, [R7](https://github.com/nech-ai/nech/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)); fork files importing the stale `@react-google-maps/api` are rewritten, not ported | keep the copyright and licence notice with the bundled third-party licences |
| `@googlemaps/markerclusterer` | Apache-2.0 (npm registry, 2026-10-08; confirm at B28) | clustering of Merchant `AdvancedMarker`s on the trips map (B28) | keep the licence text and any upstream NOTICE file with the bundled third-party licences |
| `@modelcontextprotocol/sdk` 1.x, `@hono/mcp` | MIT (npm registry, 2026-10-08, [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md)) | MCP server behind the `packages/mcp` seam while `D37` stands (B05) | keep the copyright and licence notice with the bundled third-party licences |
| `@modelcontextprotocol/server` 2.x | Apache-2.0 (npm registry, 2026-10-08, [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md)) | MCP SDK v2 server in `packages/mcp`: B33's switch while `D37` stands, or from B05 if G12 (#175) amends it | keep the licence text and any upstream NOTICE file with the bundled third-party licences |
| `@modelcontextprotocol/ext-apps` 2.x | MIT (npm registry, 2026-10-08, [R6](https://github.com/nech-ai/nech/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md)) | MCP Apps views `ui://nech/*` on SDK v2 (B33/S4) | keep the copyright and licence notice with the bundled third-party licences |
| Salt Edge, Plaid, Resend, Supabase, Fly, Vercel, Trigger.dev, Anthropic / AI Gateway | supplier agreements signed by Comonad Limited | providers, mail, hosting, jobs, LLM | each account and its region in `docs/DEPLOYMENT.md` §5 |

## 4. Logo non-affiliation

Merchant and Institution logos identify the Merchants and Institutions on the user's own ledger. They are shown at identification size (≤128px), never on auth or marketing screens, and imply no affiliation with or endorsement by the rights holder. A rights holder may request removal (`merchants.takedown`). The public notice is published alongside the privacy policy and ToS in B25 (task T8).
