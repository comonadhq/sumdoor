# 0002 — A never-build list names the shapes Sumdoor does not build — multi-user tenancy, a Redis-backed queue worker, B2B invoicing, CRM, time tracking and accounting-software sync, desktop and messaging-bot integrations, Teller, EnableBanking and GoCardless, Postmark inbound, OpenAI, Gemini and Mistral SDKs, `numeric(10,2)` money, Postgres Changes realtime, `next/image` logos, `standalone` builds with custom image loaders, and Railway — and `tooling/never-build.txt` with its test refuses each one from B01, inside `docs:check` from B03

- **Status:** Accepted · B01 (folded into `docs:check` by B03/S1)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D4, D8, D11, D12, D19, D21, D24, D26, D33, D34, D36, D41, D46, D67 (the decisions each exclusion rests on); DZ-70, DZ-72 (every exclusion phrased as Sumdoor's own rule); DZ-79 (rows 17–18)
- **Amends:** none
- **Amended:** 2026-10-08 by DZ-70/DZ-72 — rewritten to its present claim: the record no longer pins, imports, renames or prunes an external tree; it is the never-build list (§D1), its file format (§D2), its test (§D3) and how the list changes (§D4); 2026-10-08 by DZ-67 — row 16 added: MCP server packages other than SDK v2; 2026-10-08 by DZ-79 — rows 17–18 added
- **Amended by:** 0020 (DZ-79) — rows 17–18
- **Builds on:** 0001 (no upstream; the licence allowlist), 0003, 0004, 0005, 0006, 0007, 0008, 0011, 0014, 0020 (the decisions the rows cite)
- **Landed:** B01 — §D1–§D3: `tooling/never-build.txt` with all eighteen rows (rows 3 and 10 with extra spellings, DS-67), `tooling/never-build.ts` and `tooling/never-build.test.ts` with planted controls (B01/S2); B03 — §D3's test as the `never-build` leg of `docs:check`, its behaviour unchanged (B03/S1)
- **Context:** — (programme-wide)

> **Note 2026-10-09, B01/S2 — what is behind the `Accepted · B01` stamp.** §D1–§D3 landed in B01's last session, PR #238 (B01/S2): commit 9050d8a added `tooling/never-build.txt` (§D1's eighteen rows as 61 rules, rows 3 and 10 with the extra spellings DS-67 names), `tooling/never-build.ts` and `tooling/never-build.test.ts`; the review fixes 36f671a (a tracked symlink is read through to its target, or fails naming it), 2980170 (planted controls for `in` scoping, the DS-67 spellings and the scanned set) and a913179 (the command is tested by its exit code) complete it. The tree it scans is B01/S1's scaffold, PR #236 (squash 1c35149). §D3's `docs:check` leg is B03/S1's fold, behaviour unchanged. Source: the B01 session log, `docs/product/blocks/B01.md`.

## Context

**What:** the product and technical shapes Sumdoor has decided not to build, each with the decision that rules it out and what Sumdoor builds instead, and the file and test that keep them out. **Why:** a shape ruled out in a grilling round or an ADR comes back unannounced — a dependency added for a quick win, a table a migration creates, a config line a template carries — and no reviewer holds dozens of exclusions in mind; one list with exact spellings and a gate turns each exclusion into a red PR that names its reason. **How:** §D1 names the shapes, their reasons and what Sumdoor builds instead; §D2 fixes the file format; §D3 the test and where it runs; §D4 how a shape joins or leaves the list.

Billing is Stripe Billing with Comonad as the seller (DZ-79, ADR 0020); rows 17–18 keep the alternatives out.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| One User per Space, no multi-user UI, no act-as; the Platform Admin acts only through the audited superadmin door | D4, D34; ADR 0004 D4; ADR 0009 D6 | row 1 |
| Trigger.dev v4 is the only job runtime; Fly runs only the API; there is no Redis in V1 | D8, D46; ADR 0005 D1, D8 | row 2 |
| Issuing invoices, customer records, time tracking and accounting-software sync are outside V1; a Tauri desktop app, Composio, phone MFA and messaging bots are out of scope | the Map issue (`wayfinder:map`) §Out of scope; D11; `docs/product/decision-log.md` §3 DF-28, DF-31 | rows 3–4 |
| The Provider roster is Salt Edge and Plaid (plus `manual` and `csv`); GoCardless Bank Account Data is closed to new sign-ups | D26; ADR 0008 D6; [R1](https://github.com/comonadhq/sumdoor/blob/research/gocardless-availability/docs/research/gocardless-availability.md) | row 5 |
| Inbound mail is Resend inbound only | D41; B19 | row 6 |
| LLM calls go to Anthropic only, through Vercel AI Gateway | D36 | row 7 |
| Money is `bigint` minor units with a `currencies` exponent; FX is a dated `numeric(20,10)` history | D19; ADR 0003 D1–D3 | row 8 |
| Realtime is Broadcast-from-DB on private per-Space topics; job status is a row the owning context writes | D46; ADR 0005 D1 | row 9 |
| Logos are plain `<img>`; Next apps deploy to Vercel and the API to Fly | D12, D24; ADR 0007 D5; ADR 0005 D8 | rows 10–12 |
| The doors registry is the only OpenAPI generator; scheduled work is one gated fan-out cron per family; a Provider upsert applies modified rows; the trips map uses `@vis.gl/react-google-maps` | D21, D33; ADR 0006 D1; ADR 0005 D4; ADR 0014 D1–D4; [R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md) | rows 13–15 |
| MCP is served by `@modelcontextprotocol/server` v2 mounted in plain Hono on Bun; `packages/mcp` is its only importer | D67 (amends D37); ADR 0011 D1; [R6](https://github.com/comonadhq/sumdoor/blob/research/hono-mcp-sdk-v2/docs/research/hono-mcp-sdk-v2.md) | row 16 |
| Comonad Limited sells Sumdoor's Plans itself on a Stripe UK account — Stripe Billing, hosted Checkout, the Customer Portal and Stripe Tax; no Merchant of Record; no card entry on Sumdoor pages | DZ-79; ADR 0020 D1 | rows 17–18 |
| `main` holds the docs of record and no application code, so every row is absent today | `ls /Users/vahaah/Projects/sumdoor` (2026-10-08) | B01/S2's test starts green and proves itself with planted controls (§D3) |

## Decisions

### D1 — The never-build list

Sumdoor does not build these shapes under any name. The last column is the seed B01/S2 writes into `tooling/never-build.txt` (§D2); the file then holds the exact spellings and this table the shapes.

| # | Sumdoor does not build | Because | Instead | Seed spellings (`never-build.txt`) |
|---|---|---|---|---|
| 1 | Multi-user tenancy: memberships, invites, roles, act-as or impersonation | one User per Space; no multi-user UI; no act-as (D4, D34) | `spaces` with `owner_id` unique (ADR 0004 D1, D4); the Platform Admin through `superAdminProcedure` (ADR 0009 D6) | code `space_members`, `space_invites`, `user_invites`, `/\bact[_-]?as\b/i`, `/impersonat/i`; the tenant word itself is the tenant-alias grep (ADR 0004 D2) |
| 2 | A long-running queue worker beside Trigger.dev, and Redis | Trigger.dev v4 is the job runtime; Fly runs only the API; no Redis in V1 (D8, D46) | `packages/jobs` + `apps/jobs` wrappers over API service bodies (ADR 0005 D1); `packages/cache` in-memory LRU per machine (ADR 0005 D8) | path `apps/worker/**`; dep `bullmq`, `ioredis`, `redis` |
| 3 | B2B finance: issuing invoices to customers, customer records (CRM), time tracking, pushing transactions to accounting software | Sumdoor is single-user personal finance (Map §Out of scope) | a received invoice is an Inbox item (B19) and a Bill occurrence source (B20); transaction and Space exports are files the User downloads (B09, B31) | path `packages/{invoicing,customers,crm,time-tracking,accounting}/**`; sql `/create table (public\.)?(invoices\|invoice_\w+\|customers\|tracker_\w+\|time_entries\|accounting_\w+)\b/i`; dep `xero-node`, `intuit-oauth` |
| 4 | A desktop app and messaging-bot channels | web + PWA only (D11, DF-31); messaging bots are out of scope (DF-28); Composio is out of scope (DF-31) | the PWA (B29); the Assistant in the dashboard and over MCP (D32, ADR 0011) | path `apps/desktop/**`; dep `@tauri-apps/*`, `@composio/*`, `composio-core`, `telegraf`, `grammy`, `@slack/bolt` |
| 5 | Providers other than Salt Edge and Plaid: Teller, EnableBanking, GoCardless | the Provider roster (D26, ADR 0008 D6); GoCardless is closed to new sign-ups (R1) | `packages/banking` adapters `saltedge` and `plaid`; CSV and manual import (B11) | path `packages/banking/src/providers/{teller,enablebanking,gocardless}/**`; code `/\b(teller\|enablebanking\|enable_banking\|gocardless)\b/i` |
| 6 | Postmark for inbound or outbound mail | Resend is the mail supplier and Resend inbound the only ingress (D41) | Resend inbound adapter (B19); Resend for sending (B04, B29) | dep `postmark`; code `POSTMARK_` |
| 7 | OpenAI, Gemini or Mistral SDKs | Anthropic only, through Vercel AI Gateway; model ids from `SUMDOOR_MODEL_FAST` / `SUMDOOR_MODEL_SMART` (D36) | the AI SDK with the Gateway provider; the `fake` `ExtractionProvider` in CI | dep `openai`, `@ai-sdk/openai`, `@ai-sdk/google`, `@google/genai`, `@google/generative-ai`, `@ai-sdk/mistral`, `@mistralai/mistralai`; dated or retired model ids belong to the `model-ids` leg (B03/S2) |
| 8 | Decimal or float money, and a latest-only rate table | money is `amount_minor bigint` + `currency` + exponent; FX is dated history (D19) | ADR 0003 D1–D2; `fx_rates` `numeric(20,10)` with weekend carry-forward (ADR 0003 D3) | sql `/numeric\s*\(\s*10\s*,\s*2\s*\)/i`, `/\bexchange_rates\b/`; code `/precision:\s*10,\s*scale:\s*2/` |
| 9 | Postgres Changes realtime, and run status from Trigger's browser hooks | realtime is Broadcast-from-DB on private `space:<id>` topics; status is the owning context's row (D46) | `NN_realtime.sql` triggers and `use-realtime.ts` / `use-sync-status.ts` on Broadcast (ADR 0005 D1) | code `postgres_changes`, `useRealtimeRun`; dep `@trigger.dev/react-hooks` |
| 10 | `next/image` on the dashboard, where every remote image is a logo | logos are third-party marks: no image optimiser proxies or caches one (D24, ADR 0007 D5) | `LogoImg`: `<img loading="lazy" referrerpolicy="origin">` with a monogram fallback | code `/from\s+["']next\/image["']/` in `apps/dashboard/**`, `packages/ui/**` |
| 11 | `output: "standalone"` builds and custom image loaders | Next apps build for Vercel (D12, ADR 0005 D8); no loader sits in front of a third-party mark (ADR 0007 D5) | the default Next build on Vercel `lhr1` | code `/output:\s*["']standalone["']/`, `loaderFile` in `apps/*/next.config.*` |
| 12 | Railway, or any host besides Fly, Vercel, Supabase and Trigger.dev | the topology is fixed (D12, ADR 0005 D8) | `docs/DEPLOYMENT.md` §1 | path `**/railway.json`, `**/railway.toml` |
| 13 | A second OpenAPI generator | the doors registry is the only generator (D21, ADR 0006 D1) | `apps/api/src/api/registry.ts` renders `/v1` and `/openapi.json` (B05) | dep `@hono/zod-openapi`; code `OpenAPIHono`, `createRoute(` |
| 14 | Per-Space schedules, and a Provider upsert that ignores conflicts | one gated fan-out cron per family (ADR 0005 D4); a re-fetched row applies its modification (ADR 0014) | `gatedCron` + fan-out; the sync upsert updates on `(account_id, provider_txn_id)` | code `/\bschedules\.create\(/`, `ignoreDuplicates` |
| 15 | The unmaintained Google Maps React wrapper | R7 found it stale; D33 picks the maintained one | `@vis.gl/react-google-maps` (B28) | dep `@react-google-maps/api` |
| 16 | An MCP server on any package other than SDK v2: the Hono MCP transport adapter, or the v1 SDK | MCP is served by `@modelcontextprotocol/server` v2 in plain Hono, stateless, from W0; the adapter has no v2 plan and the v1 line never implements spec 2026-07-28 (D67, ADR 0011 D1; R6) | `packages/mcp` on `@modelcontextprotocol/server` (+ `@modelcontextprotocol/ext-apps` in `packages/mcp-apps`), pinned exact (B05, ADR 0011) | dep `@hono/mcp`, `@modelcontextprotocol/sdk` |
| 17 | A Merchant-of-Record or second billing provider | Comonad is the seller, and Merchant-of-Record acceptable-use terms refuse the regulated AIS inside Connected (DZ-79) | Stripe Billing + Checkout + Customer Portal (ADR 0020 D1) | dep `@paddle/paddle-node-sdk`, `@paddle/paddle-js`, `@polar-sh/sdk`, `@polar-sh/nextjs`, `@lemonsqueezy/lemonsqueezy.js`, `chargebee` |
| 18 | Card entry on Sumdoor pages, or Plans created outside Checkout | PCI SAQ A, and the Managed Payments switch stays open (ADR 0020 D1) | hosted Checkout and the Portal | dep `@stripe/stripe-js`, `@stripe/react-stripe-js`; code `/stripe\.subscriptions\.create\(/` |

B01/S2's `never-build.txt` seed includes rows 17–18.

### D2 — `tooling/never-build.txt` holds the spellings, one rule per line

```
# <kind> <pattern> [in <glob>[,<glob>…]] | <row> <reason>
path   apps/worker/**                          | 2 Trigger.dev is the only job runtime (D8)
dep    bullmq                                  | 2 no queue worker, no Redis (D8, D46)
code   /\bschedules\.create\(/                 | 14 one gated fan-out cron per family (ADR 0005 D4)
sql    /numeric\s*\(\s*10\s*,\s*2\s*\)/i       | 8 money is bigint minor units (D19)
code   /from\s+["']next\/image["']/ in apps/dashboard/**,packages/ui/** | 10 logos are plain <img> (ADR 0007 D5)
allow  tooling/__fixtures__/**  /gocardless/i  | planted control for row 5
```

| Kind | Matches | Where |
|---|---|---|
| `path` | a glob that must match no file or directory | the repository, minus the skipped set |
| `dep` | a package name, or `@scope/*`, in `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` | every `package.json` |
| `code` | a substring, or `/regex/flags`, on any line | every scanned file, or the `in` globs |
| `sql` | as `code` | `*.sql` files only |
| `allow` | a file glob plus the pattern it may contain | the only exemption; every `allow` line carries a reason |

Scanned: every file under `apps/`, `packages/`, `tooling/` and `.github/`, and the root config files (`package.json`, `turbo.json`, `biome.json`, `*.config.*`). Skipped: `node_modules`, `.next`, `.turbo`, `dist`, `bun.lock`, `*.generated.ts`, `tooling/never-build.txt` itself. `docs/` is not scanned: a doc may name a shape in order to forbid it. A malformed line, an unknown kind or an `allow` without a reason fails the parser.

### D3 — `tooling/never-build.test.ts` runs from B01 and becomes the `never-build` leg in B03

B01/S2 writes the test as a standalone `bun test`, run by CI from that session on. It reports one line per hit — `<file>:<line>: <kind> <pattern> — row <n>: <reason>` — so the author knows what to do; it proves itself with planted controls in a temporary tree: a `railway.json` (path), a `bullmq` dependency (dep), `postgres_changes` in a `.ts` file (code), `numeric(10,2)` in a `.sql` file (sql), and an `allow` line that silences exactly its own file and nothing else. B03/S1 folds it into `docs:check` as the `never-build` leg, behaviour unchanged; B03/S2's `workspace-deps` leg reads the same `dep` lines. Environment names that are never set (`docs/DEPLOYMENT.md` §5.6) stay with the `env-inventory` leg, and dated model ids with `model-ids`; this list does not repeat them.

### D4 — A shape joins the list in the PR that rules it out and leaves only by an amending ADR

When an ADR, a `DZ-<n>` row or a Map Out-of-scope line rules a shape out, the PR that records it appends the shape to §D1 and its spellings to `never-build.txt`. A line is removed only by an ADR that amends this one and names the decision that brings the shape back; until then the list only grows. Billing joined the list with DZ-79 (rows 17–18).

## Consequences

- Easier: one place answers "do we build X?"; a shape ruled out stays out without anyone remembering it, and a hit names the decision behind it.
- Harder: a legitimate occurrence — a fixture, a doc string in a Provider adapter naming what it is not — needs an `allow` line with a reason; an over-broad pattern costs one such line.
- Forbidden: any §D1 shape under any name; an `allow` line without a reason; removing a line without an amending ADR.
- Migrations: none.
- Tests that prove it: `tooling/never-build.test.ts` with one planted control per kind (B01/S2); the `never-build` leg of `docs:check` (B03/S1); `workspace-deps` reading the `dep` lines (B03/S2).
- Landed by: B01/S2 (the list and the test), B03/S1 (the leg).

## Alternatives considered

- **Review and the glossary alone.** Rejected: the forbidden-words leg covers prose and copy, not dependencies, paths or SQL, and a dependency added with a lockfile change is rarely read.
- **The list inside the test file.** Rejected: the list is policy the owner reviews; a text-file diff reads as policy, a test diff reads as code.
- **One regex per shape.** Rejected: a hit must name its row and reason, and one shape has several spellings (a path, a dependency, a symbol).
- **Let the licence allowlist (ADR 0001 D4) do the work.** Rejected: Redis clients and the OpenAI SDK are permissively licensed; this list is about product shape, not licence.

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Question | Default | Decide by |
|---|---|---|
| Is `next/image` refused on the whole dashboard or only for logos (row 10)? | the whole of `apps/dashboard` and `packages/ui`; a legitimate non-logo use takes an `allow` line with its reason | B01/S2, revisited at B06/S1 (mirrored in B01's Open questions) |
