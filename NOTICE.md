# NOTICE.md — ownership and third-party notices

**What:** who owns Sumdoor, the notices its dependencies, data sources and suppliers require, the logo and trademark non-affiliation notice, and the licence policy that keeps copyleft out of third-party dependencies. **Why:** Sumdoor is licensed under GNU Affero General Public License v3.0 (`AGPL-3.0`) with optional commercial licensing from Comonad Limited (DZ-102, ADR 0030), written to its own specifications with no upstream (ADR 0001 D1); keeping third-party dependencies strictly permissive preserves Comonad Limited's commercial licensing rights, and a session adding a dependency, a data source or a supplier must know what that costs before it ships. **How:** read §1 once; when you add a dependency, run `bun tooling/licenses.ts --write` (from B01/S2) and, if its licence asks for a notice, add a row to §2.1, as you do for any source a tool generates into the tree (ADR 0001 D2); when you add a data source or a supplier, add a row to §2.3; logos and names follow §3; §4 is the rule the `licenses` leg enforces. Every release checklist (`docs/product/sessions.md` §9) re-reads §2. ADR 0001 D3–D4 and ADR 0030 record this file's shape.

## 1. Ownership

| Fact | Value |
|---|---|
| Owner | Comonad Limited (UK), operator of sumdoor.com — data controller and the contracting party for every Provider and supplier agreement (D47) |
| Copyright | © 2026 Comonad Limited. |
| Licence | GNU Affero General Public License v3.0 (`AGPL-3.0`) — see root [`LICENSE`](./LICENSE); separate commercial licences are available from Comonad Limited (DZ-102, ADR 0030, amending D9 and ADR 0020 D9); the published `@sumdoor/cli` npm package carries the MIT licence in [`packages/cli/LICENSE`](./packages/cli/LICENSE) |
| Code | written to Sumdoor's own specifications; no source outside the dependencies declared in its `package.json` files, save the tool-generated shadcn/ui components (MIT) vendored into `packages/ui` and listed in §2.1 (ADR 0001 D1–D2); the files published in `@sumdoor/cli` are MIT (ADR 0020 D9, ADR 0030 D2) |

## 2. Third-party notices

### 2.1 Dependencies whose licence asks for a notice

The licence is confirmed from the installed package by the block named in the last column; until then the value is what the package metadata declared when the row was written.

| Component | Licence | Used for | Notice to keep | Confirmed at |
|---|---|---|---|---|
| `@jsquash/jpeg` 1.6.0, `@jsquash/png` 3.1.1, `@jsquash/resize` 2.1.1, `@jsquash/webp` 1.5.0 and its dependency `wasm-feature-detect` 1.10.1 | Apache-2.0 in each installed manifest | Fly checks and converts Merchant logos to WebP | Keep each licence and the codec notices in `LICENSE.codec.md`. None ships a separate NOTICE file. | B18/S4 |
| `@modelcontextprotocol/server` 2.x | Apache-2.0 (confirmed from the installed `@modelcontextprotocol/server` 2.4.0 and its transitive `@modelcontextprotocol/core` 2.4.0: both `package.json` manifests declare `Apache-2.0`, `LICENSE` holds the Apache-2.0 text and MIT relicensing transition notice, and neither package ships a NOTICE file) | the MCP server in `packages/mcp`, mounted in Hono on Bun (ADR 0011, B05) | the licence text and any NOTICE file the package ships, kept with the shipped third-party licences | B05/S4 |
| `@modelcontextprotocol/ext-apps` 2.x | MIT per package metadata (npm registry, 2026-10-08, [R6](https://github.com/comonadhq/sumdoor/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md)) | MCP Apps views `ui://sumdoor/*` (B33) | copyright and licence notice | B33/S3 |
| Geist, Geist Mono (`geist` 1.7.x) | SIL OFL 1.1 (confirmed from the installed `geist` 1.7.2: its `package.json` declares `SIL OPEN FONT LICENSE`, and its `LICENSE.txt` is the OFL 1.1 text under `Copyright (c) 2023 Vercel, in collaboration with basement.studio`, with no Reserved Font Name; the `EXCEPTIONS` row in `tooling/licenses.ts` reads it as `OFL-1.1`) | type for the dashboard, website, emails and CLI banner (D24, D61) | the copyright line and the OFL 1.1 text, kept with the shipped third-party licences, because `next build` ships the font files in `.next/static/media` | B06/S1 |
| lucide (`lucide-react` 1.x) | ISC, and MIT for the icons that lucide derives from Feather (confirmed from the installed `lucide-react` 1.55.0: its `package.json` declares `ISC`, and its `LICENSE` holds the ISC notice `Copyright (c) 2026 Lucide Icons and Contributors` and the MIT notice `Copyright (c) 2013-present Cole Bemis` for the Feather icons, of which the map `packages/ui/src/components/icons.tsx` uses `check`, `search`, `x` and more) | icons (D24) | both copyright and licence notices of that `LICENSE` | B06/S1 |
| `@scalar/api-reference-react` 0.9.107 | MIT | Interactive OpenAPI reference on the docs site | Keep the MIT permission notice and copyright (c) 2023-present Scalar. | B25/S9 |
| `tldts` and `tldts-core` 7.6.10 | MIT | Find the registrable domain for Merchant submissions. | Keep the MIT permission notice and copyright © 2017 Thomas Parisot, 2018 Rémi Berson. | B18/S5 |
| `d3-sankey` 0.12.3 | BSD-3-Clause | Sankey layout (D41, ADR 0013) | Keep Copyright 2015, Mike Bostock. All rights reserved. Retain the three conditions and disclaimer from `LICENSE` in source and binary distributions. | B15/S3 |
| `@visx/sankey` and `@visx/group` 4.0.0 | MIT | Sankey layout in React | Keep the permission notice and copyright © 2017-2018 Harrison Shoff. | B15/S3 |
| `@visx/vendor` 4.0.0 | MIT and ISC | Chart dependencies | Retain the MIT notice for Harrison Shoff (2017-2018) and each package licence in `vendor-cjs`. | B15/S3 |
| `motion` 14.14.0 | MIT | Sankey path transitions | Keep the permission notice and copyright © 2024 Motion B.V. | B15/S3 |
| `@vis.gl/react-google-maps` | MIT per package metadata (npm registry, 2026-10-08) | React wrapper for the trips map (B28, [R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)) | copyright and licence notice | B28/S6 |
| `@googlemaps/markerclusterer` | Apache-2.0 per package metadata (npm registry, 2026-10-08) | clustering of Merchant `AdvancedMarker`s on the trips map (B28) | the licence text and any NOTICE file the package ships | B28/S6 |
| `web-push` | MPL-2.0 per package metadata (npm registry 3.6.7, 2026-10-08), used unmodified only (§4) | the push channel (B29, ADR 0019 D10) | the licence text, kept with the shipped third-party licences | B29/S8 |
| `big.js` | MIT per package metadata | decimal strings for quantities and prices (B27, DZ-80) | copyright and licence notice | B27/S2 |
| shadcn/ui components (vendored: generated by the `shadcn` CLI into `packages/ui/src/components/`, ADR 0001 D2) | MIT (confirmed from the registry's licence: the `LICENSE.md` of the shadcn/ui registry source, `Copyright (c) 2023 shadcn`, read on 2026-10-25, and the same licence in the `package.json` of the `shadcn` CLI 4.21.4 that generated the files and of its `@shadcn/registry` 0.1.3) | the base components on Sumdoor's tokens (B06, ADR 0007) | the shadcn/ui copyright and MIT licence notice, kept with the shipped third-party licences — never a header on a file; the path is a `VENDORED` row in `tooling/licenses.ts` | B06/S1 |
| `class-variance-authority` 0.7.x | Apache-2.0 (confirmed from the installed package's `package.json` and `LICENSE`, `Copyright 2022 Joe Bell`; the package ships no NOTICE file) | the variant class maps of the base components in `packages/ui` (B06) | the Apache-2.0 licence text, kept with the shipped third-party licences | B06/S1 |
| `@ui-sdk/core` and `@ui-sdk/react` 0.1.0-beta.20 | Apache-2.0 (confirmed from the installed `package.json` manifests and `LICENSE` files, `Copyright 2026 Vercel, Inc.`; neither package ships a NOTICE file) | every interactive UI primitive in `packages/ui` (DZ-101, ADR 0029) and the MCP search field in `apps/docs` | the Apache-2.0 licence text, kept with the shipped third-party licences | W0 spine (DZ-101), B25/S9 |
| `caniuse-lite` | CC-BY-4.0 (confirmed from the installed package's `package.json` and `LICENSE`) | browser-support data bundled by `next` for both Next apps | attribution to its authors and the licence reference, kept with the shipped third-party licences; its §2.2 row and the `EXCEPTIONS` row in `tooling/licenses.ts` | B01/S2 |
| `@swc/helpers` | Apache-2.0 (confirmed from the installed package) | runtime helpers compiled into both Next apps by `next` | the licence text and any NOTICE file the package ships | B01/S2 |
| `baseline-browser-mapping` | Apache-2.0 (confirmed from the installed package) | browser baseline data used by `next` at build time and shipped with it | the licence text and any NOTICE file the package ships | B01/S2 |
| `drizzle-orm` 0.45.x | Apache-2.0 (confirmed from the installed package's `package.json`; the package ships no LICENSE or NOTICE file) | the derived schema and column types in `packages/db`, shipped by the API and jobs from B04 | the Apache-2.0 licence text, kept with the shipped third-party licences | B02/S4 |
| `ai` 7.1.x, `@ai-sdk/gateway` 4.0.x and the packages that they bring under Apache-2.0 (`@ai-sdk/provider`, `@ai-sdk/provider-utils`, `@vercel/cli-config`, `@vercel/cli-exec`, `@vercel/oidc`, `@workflow/serde`, `human-signals`) | Apache-2.0 (confirmed from the installed `ai` 7.1.20 and `@ai-sdk/gateway` 4.0.180: each `package.json` declares `Apache-2.0`, the `LICENSE` of `ai` holds the Apache-2.0 notice under `Copyright 2023 Vercel, Inc.`, and no package ships a NOTICE file) | the model seam in `packages/llm` (DS-179), which the API ships from B11/S2 | the Apache-2.0 licence text, kept with the shipped third-party licences | T33 |

### 2.2 Dependency licences (generated)

<!-- licenses:begin -->
_Rendered by `bun tooling/licenses.ts --write` from `bun.lock` and an all-platform install of it; never edited by hand. Counted: the 718 packages reachable from the `dependencies` of `apps/*`, production dependencies only, transitively; Sumdoor's own packages — its workspaces and the `file:` sources under `tooling/stubs/` — are walked through and never counted._

| Licence | Packages |
|---|---|
| MIT | 576 |
| Apache-2.0 | 69 |
| ISC | 37 |
| BSD-3-Clause | 12 |
| BSD-2-Clause | 11 |
| Unlicense | 3 |
| (AFL-2.1 OR BSD-3-Clause) | 1 |
| (Apache-2.0 AND BSD-3-Clause) | 1 |
| (Apache-2.0 AND MIT) | 1 |
| (MIT OR CC0-1.0) | 1 |
| (MPL-2.0 OR Apache-2.0) | 1 |
| 0BSD | 1 |
| CC-BY-4.0 | 1 |
| MIT AND ISC AND BSD-3-Clause | 1 |
| MIT and ISC | 1 |
| OFL-1.1 | 1 |

Shipped packages outside MIT, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, CC0-1.0 and Unlicense:

| Package | Licence |
|---|---|
| `@ai-sdk/gateway` | Apache-2.0 |
| `@ai-sdk/provider` | Apache-2.0 |
| `@ai-sdk/provider-utils` | Apache-2.0 |
| `@ai-sdk/vue` | Apache-2.0 |
| `@apm-js-collab/code-transformer` | Apache-2.0 |
| `@electric-sql/client` | Apache-2.0 |
| `@google-cloud/precise-date` | Apache-2.0 |
| `@internationalized/date` | Apache-2.0 |
| `@internationalized/number` | Apache-2.0 |
| `@jsquash/jpeg` | Apache-2.0 |
| `@jsquash/png` | Apache-2.0 |
| `@jsquash/resize` | Apache-2.0 |
| `@jsquash/webp` | Apache-2.0 |
| `@modelcontextprotocol/core` | Apache-2.0 |
| `@modelcontextprotocol/server` | Apache-2.0 |
| `@opentelemetry/api` | Apache-2.0 |
| `@opentelemetry/api-logs` | Apache-2.0 |
| `@opentelemetry/context-async-hooks` | Apache-2.0 |
| `@opentelemetry/core` | Apache-2.0 |
| `@opentelemetry/exporter-logs-otlp-http` | Apache-2.0 |
| `@opentelemetry/exporter-metrics-otlp-http` | Apache-2.0 |
| `@opentelemetry/exporter-trace-otlp-http` | Apache-2.0 |
| `@opentelemetry/host-metrics` | Apache-2.0 |
| `@opentelemetry/instrumentation` | Apache-2.0 |
| `@opentelemetry/otlp-exporter-base` | Apache-2.0 |
| `@opentelemetry/otlp-transformer` | Apache-2.0 |
| `@opentelemetry/resources` | Apache-2.0 |
| `@opentelemetry/sdk-logs` | Apache-2.0 |
| `@opentelemetry/sdk-metrics` | Apache-2.0 |
| `@opentelemetry/sdk-trace` | Apache-2.0 |
| `@opentelemetry/sdk-trace-base` | Apache-2.0 |
| `@opentelemetry/sdk-trace-node` | Apache-2.0 |
| `@opentelemetry/semantic-conventions` | Apache-2.0 |
| `@protobuf-ts/runtime` | (Apache-2.0 AND BSD-3-Clause) |
| `@swc/core` | Apache-2.0 |
| `@swc/counter` | Apache-2.0 |
| `@swc/helpers` | Apache-2.0 |
| `@swc/types` | Apache-2.0 |
| `@ui-sdk/core` | Apache-2.0 |
| `@ui-sdk/react` | Apache-2.0 |
| `@vercel/cli-config` | Apache-2.0 |
| `@vercel/cli-exec` | Apache-2.0 |
| `@vercel/oidc` | Apache-2.0 |
| `@visx/vendor` | MIT and ISC |
| `@workflow/serde` | Apache-2.0 |
| `ai` | Apache-2.0 |
| `baseline-browser-mapping` | Apache-2.0 |
| `caniuse-lite` | CC-BY-4.0 |
| `class-variance-authority` | Apache-2.0 |
| `cva` | Apache-2.0 |
| `detect-libc` | Apache-2.0 |
| `dompurify` | (MPL-2.0 OR Apache-2.0) |
| `drizzle-orm` | Apache-2.0 |
| `fuse.js` | Apache-2.0 |
| `geist` | OFL-1.1 |
| `human-signals` | Apache-2.0 |
| `import-in-the-middle` | Apache-2.0 |
| `json-schema` | (AFL-2.1 OR BSD-3-Clause) |
| `posthog-js` | (Apache-2.0 AND MIT) |
| `prom-client` | Apache-2.0 |
| `semifies` | Apache-2.0 |
| `swrv` | Apache-2.0 |
| `type-fest` | (MIT OR CC0-1.0) |
| `typescript` | Apache-2.0 |
| `victory-vendor` | MIT AND ISC AND BSD-3-Clause |
| `wasm-feature-detect` | Apache-2.0 |
| `web-vitals` | Apache-2.0 |
| `zbsearch` | Apache-2.0 |

Not counted: 92 platform-specific binary packages (`os`/`cpu`-restricted in `bun.lock`); a deployment installs only its own platform's, and the check judges every one of them.
<!-- licenses:end -->

### 2.3 Data sources and services

| Source | Terms | Used for | Obligation | Check at |
|---|---|---|---|---|
| ECB reference rates, through the Frankfurter service | [ECB terms](https://www.ecb.europa.eu/services/disclaimer/html/index.en.html), read 2026-12-25: free use with an accurate copy, the ECB cited as the source and a statement when a figure is changed; a seller of documents that hold the data tells each buyer, before payment and at each access, that the ECB gives it free of charge. [Frankfurter terms](https://frankfurter.dev/license/), read 2026-12-25: software under MIT, no rights of its own over the rates, no warranty, and the terms of the ECB apply | `fx_rates` via `fx.daily` (D19; B04, extended in B12) | ECB attribution where rates are shown | B12/S4 (the two Doors) and each Block whose Door or screen gives a rate |
| OSM Name Suggestion Index | BSD-3-Clause | Merchant directory seed (W5) | attribution | B32 |
| Wikidata | CC0 | Merchant domains seed (W5) | — | B32 |
| Natural Earth | public domain | 50m country boundaries for the trips map's Data-layer fallback, if the B28/S5 spike does not pick Google's `COUNTRY` boundaries layer | — | B28 |
| Google Maps Platform | supplier terms ([R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)) | trips map (D33): Maps JavaScript API in 2D with a Map ID; a one-off place-ID seed through Places API (New) | browser key restricted to HTTP referrers and the Maps JavaScript API, a separate server key restricted to Places API (New) (T7); Google's attribution stays on the map; quotas, not budgets, cap spend | B28 |
| Brandfetch, Plaid `logo_url` | supplier terms (R3, R4) | Merchant and Institution logos | Brandfetch hotlinked in the browser through plain `<img>` only, never probed or stored; Plaid `logo_url` hotlinked only on the rows Plaid delivered (D46, ADR 0007 D5, DZ-75) | B18 |
| Logo.dev | supplier terms (R4) | logo mirror (W5) | mirror only after written confirmation | B32 |
| Trigger.dev Cloud | supplier agreement signed by Comonad Limited | jobs (D8); compute in `eu-central-1`, run data stored in AWS `us-east-1` (DZ-66, R15) | payloads, outputs, tags, metadata and logs carry IDs only, never personal or financial data (ADR 0005 D2) | B04, B17 |
| Resend | supplier agreement signed by Comonad Limited | sending mail from `mail.sumdoor.com` (region `eu-west-1`) and inbound mail on `inbox.sumdoor.com` (D44, D57, DZ-76); message content and logs stored in the US for 30 days; open and click tracking off | DZ-76's content rules: no amount, name or identifier in a subject, preheader or push text, no signed URL, no promotional content (ADR 0019 D7) | B16, B19 |
| Browser push services (Apple, Google, Mozilla) | each push service's terms | delivering Web Push notifications (B29) | receive payloads encrypted end to end (RFC 8291) that carry ids and the type's fixed copy only (ADR 0019 D10) | B29 |
| Stripe (Stripe Payments UK Ltd) | Stripe Services Agreement, with Comonad Limited as the seller | payments, Billing, hosted Checkout, the Customer Portal and Tax (DZ-79, ADR 0020) | card data never reaches Sumdoor; Stripe holds the address, payment method and invoices | B34 |
| Market-data price vendor (T12; EODHD expected) | the vendor's licence, recorded as `price_sources.licence_ref` | Security prices and the weekly catalogue sync (B27, DZ-80) | the source serves only with a `licence_ref`; an attribution line appears in the `/investments` footer (`price_sources.attribution`) only if T12's licence requires one — EODHD's terms read on 2026-10-08 state none, while CoinGecko's commercial plans require "Data provided by CoinGecko" | B27/S7 |
| Plaid PFC v2 taxonomy ([CSV](https://plaid.com/documents/pfc-taxonomy-all.csv), read 2026-12-24) | the list states no licence of its own; Plaid's terms of use reserve its rights in its products and documentation, and do not name category codes | the Category map and its coverage gate: `packages/categories/fixtures/plaid-pfc-v2-detailed.txt`, `provider_category_map.csv` (B10) | codes only, never the descriptive text; the fixture goes if the supplier's terms forbid the list | the Session that opens the Plaid account (T4) |
| Salt Edge v6 personal categories ([API reference](https://docs.saltedge.com/v6/api_reference), read 2026-12-24) | the reference states no licence of its own; Salt Edge's terms of service reserve its rights in its services, and do not name category codes | the Category map and its coverage gate: `packages/categories/fixtures/saltedge-v6-personal.txt`, `provider_category_map.csv` (B10) | codes only, never the descriptive text; the recorded API list replaces the fixture; the fixture goes if the supplier's terms forbid the list | the Session that opens the Salt Edge account (T3) |
| Salt Edge, Plaid, Supabase, Fly, Vercel, Anthropic through Vercel AI Gateway | supplier agreements signed by Comonad Limited | Providers, hosting, LLM | each account and its region in `docs/DEPLOYMENT.md` §5 | the block that opens the account |

## 3. Logos and trademarks — non-affiliation

Merchant, Institution and Provider names and logos, and the names of import formats Sumdoor reads (for example YNAB, Monarch and Lunch Money exports), belong to their owners. Sumdoor shows a logo only to identify a Merchant or Institution on the User's own ledger, at identification size (≤ 128 px), never on auth or marketing screens and never inside a chart (ADR 0007 D5); it names another product only where it interoperates with it (ADR 0001 D5). Neither implies affiliation with, endorsement by or sponsorship from the rights holder. A rights holder may ask for a logo's removal: the Merchant's `takedown` flag removes every logo Sumdoor shows for it within 5 working days; its name stays, because it describes the User's own payment. A natural person's listing is erased within one month (B18, DZ-75). The public notice and contact are published on `/security` in B25 (T8).

## 4. Licence policy — how copyleft stays out

`tooling/licenses.ts` (from B01/S2; the `licenses` leg of `docs:check` from B03/S1) judges every package resolved in `bun.lock`, shipped or not, direct or transitive (ADR 0001 D4).

| Rule | Detail |
|---|---|
| Allowed | `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, `CC0-1.0`, `Unlicense`; `OFL-1.1` for font packages only; `MPL-2.0` unmodified only — its copyleft is per file, so a patched file would have to be published |
| Refused, never excepted | every SPDX id containing `GPL` (the GPL family, its Lesser and Affero variants included), `SSPL-*`, `BUSL-*`, and non-commercial or source-available terms |
| Expressions | `A OR B` passes if either side passes; `A AND B` only if both do; `WITH` exceptions and `-or-later` forms are judged by the base licence |
| Anything else | another permissive licence, a missing `license` value or a non-SPDX value passes only with an exception row in `tooling/licenses.ts` — package, licence read by hand, reason — approved by the `pr-review-hardening` reviewer, recorded in the PR's `## Hardening <n>` comment with each package named and its reason (DZ-87) |
| Shipped notices | §2.2 is regenerated by the PR that changes the dependency set; §2.1 gains a row when a new dependency's licence asks for a notice |
| Code outside dependencies | only tool-generated source under an allowlisted licence vendored into `packages/ui` — today the shadcn/ui components (MIT) — each path a `VENDORED` row in `tooling/licenses.ts`, judged by the same allowlist and failing the `licenses` leg without its §2.1 row (ADR 0001 D2); nothing else |
