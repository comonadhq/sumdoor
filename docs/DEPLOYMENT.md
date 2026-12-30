# DEPLOYMENT — Sumdoor

**What:** what runs where and at what size, the four environments, what `production.yml` does and does not do, the hosted-migrations rule, every environment variable per runtime (§5, the inventory `tooling/env-inventory.test.ts` reads), rotation, the post-deploy checklist, rollback and the cost envelope. **Why:** Sumdoor holds bank tokens and API keys, and no identity data beyond the User's email and the Salt Edge EULA acceptance timestamp (`private.saltedge_customers.eula_accepted_at` beside its `customer_id`, DZ-68). The deployment shape *is* the control: decryption happens only inside the Fly API, Trigger connects as `sumdoor_jobs`, Vercel has no Postgres URL, and one job applies schema (D20, D22, ADR 0005, ADR 0009). A drifted inventory is how such controls quietly stop existing. **How:** read §1–§2 to orient; §3–§4 before touching `main`; §5 whenever a variable is added (the gate refuses a read with no row and a row no runtime's code reaches); §6 on rotation; §7 after every production deploy; §8 when it goes wrong; §9 when the bill does. Every fact names the decision (`D12`), ADR (`ADR 0005 D3`) or block (`B04`) that fixes it; a row marked *planned* names its block. Values in this file are never secrets.

| § | Section |
|---|---|
| 1 | Topology and sizing |
| 2 | Environments |
| 3 | Release pipeline |
| 4 | Hosted migrations rule |
| 5 | Secrets and variables per runtime (the inventory) |
| 6 | Rotation |
| 7 | Post-deploy checklist |
| 8 | Rollback caveats |
| 9 | Cost envelope |

## 1. Topology and sizing

All London (D12). Every third-party contract is signed by Comonad Limited, UK (D47). Where each vendor stores personal data, and for how long, is `docs/PRIVACY.md` §4 (DZ-81).

| Component | Runs on | Name · config | Public origin | Deployed by | Lands |
|---|---|---|---|---|---|
| dashboard (`apps/dashboard`: Next 16, Cache Components, `proxy.ts`, Node runtime, Fluid) | Vercel Pro, `lhr1`, CLI prebuilt deploy | project `sumdoor-dashboard`; `apps/dashboard/vercel.ts` = `{ fluid: true, regions: ['lhr1'] }`; no `output: "standalone"`, no image loader | `https://app.sumdoor.com` | `production.yml` → `deploy-dashboard` | B04 |
| website (`apps/website`: Next + MDX) | Vercel Pro, `lhr1` | project `sumdoor-website` | `https://sumdoor.com` | `deploy-website` | B04 shell · B30 content |
| docs (`apps/docs`: Fumadocs, D41) | Vercel Pro, `lhr1` | project `sumdoor-docs` | `https://docs.sumdoor.com` | `deploy-docs` | B04 shell · B30 content |
| api (`apps/api`: Bun + Hono — `/trpc`, REST `/v1`, `/openapi.json` + Scalar, `/mcp`, `/oauth/*`, `/.well-known/*`, `POST /chat` (JWT only, streaming; B24), `/email/unsubscribe` (B16), `/webhook/{saltedge,plaid,resend-inbound,resend-events,stripe}`, `/health`, `/health/ready`, `/health/dependencies`) | Fly Machines, `lhr`, Bun image from `apps/api/Dockerfile` (`turbo prune @sumdoor/api --docker`) | app `sumdoor-api`; one process group `web`; `shared-cpu-1x` 1 GB; `auto_stop_machines = "suspend"`, `min_machines_running = 1`; concurrency `requests` soft 50; `internal_port = 3502` (the api's port everywhere, D63); check `GET /health` every 30 s; **no `release_command`** (§4); no worker group, no Redis (D46) | `https://api.sumdoor.com` | `deploy-api` | B04 |
| Postgres · Auth · Storage · Realtime | Supabase Pro, `eu-west-2`, Micro compute | production project + one persistent branch `staging`; Auth on custom domain `auth.sumdoor.com` (OTP + Google + Apple + TOTP, Resend SMTP); Storage `vault` (private), `media` (public), `pr-screenshots` (public, synthetic data only, D64); Realtime Broadcast-from-DB on private per-Space topics, never Postgres Changes (D46); schemas `public`, `private`, `util`; roles `authenticated`, `sumdoor_api` (the API's login, holding nothing itself), `sumdoor_service` (NOLOGIN; the service rungs, entered from `sumdoor_api`), `sumdoor_jobs`; SSL enforced: `sslmode=require` on every connection and `verify-full` on Fly with Supabase's CA (DZ-81) | `https://<ref>.supabase.co`, then `https://auth.sumdoor.com` once the custom domain is active | schema by the `migrate` job only (§4); Auth settings by `tooling/auth/push-hosted-auth.ts` (RUNBOOK §supabase) | B02 · B04 |
| jobs (`apps/jobs`: thin `schemaTask` wrappers over `apps/api/src/services/<ctx>` bodies; `packages/jobs` holds task ids and zod payloads) | Trigger.dev v4 Cloud (accepted: G10 (#161) → DZ-66), Hobby → Pro | project `sumdoor`, environments `prod` and `staging`; project default compute region **`eu-central-1`**; `sumdoor_jobs` database role; one shared concurrency limit `db` of 10 on DB-touching tasks (§1.1). Run data — payloads, outputs, tags, metadata and logs — is stored in AWS `us-east-1` whatever the compute region, logs are kept 1 / 7 / 30 d by plan, and run records have no published retention or delete API ([R15](https://github.com/comonadhq/sumdoor/blob/research/trigger-dev-residency/docs/research/trigger-dev-residency.md)); so every payload, output, tag, metadata field and log line carries IDs and counts only, never personal or financial data (ADR 0005, DZ-66). Trigger.dev Cloud is the only Trigger runtime: Sumdoor operates no Trigger instance of its own | — | `deploy-trigger` (`bunx trigger.dev@<pinned> deploy`) | B04 |
| Email | Resend | sending domain `mail.sumdoor.com` (SPF, DKIM, DMARC), sending region `eu-west-1` — routing only: Resend keeps account data, metadata, message content and logs in the US, content and logs for 30 days (DZ-76, DZ-81); open and click tracking off. Notification email goes outbound only from the api, through `internalProcedure notifications.send`, as `Sumdoor <notifications@mail.sumdoor.com>` (DZ-76; Trigger holds no Resend key); Supabase Auth SMTP as `Sumdoor <auth@mail.sumdoor.com>`; delivery events → `POST /webhook/resend-events` (B29); receiving domain `inbox.sumdoor.com` (MX) → `email.received` → `POST /webhook/resend-inbound` (Svix-signed); received mail counts against the sending quota | — | — | B04 auth mail · B16 notification email · B19 inbound · B29 delivery events |
| LLM | Anthropic only through Vercel AI Gateway (D36) | The Fly API uses `SUMDOOR_MODEL_FAST` (`anthropic/claude-haiku-5.5`) for CSV mapping. Enrichment and extraction use the same model. B19 uses `SUMDOOR_MODEL_SMART` (`anthropic/claude-sonnet-5.5`) for a second pass below 70 and for selective retries. The B24 Assistant uses the same model. The [Gateway catalogue](https://ai-gateway.vercel.sh/v1/models) listed the fast model on 2026-12-28. The `model-ids` gate rejects dated and retired model IDs. Each call uses `gatewayOptions()` with `zeroDataRetention: true` and the routes `anthropic` and `claudeaws`. The `anthropic` route can pin only to the US. Only `bedrock` and `vertexAnthropic` offer EU pins. Global routing requires account-wide zero data retention and UK transfer terms (DZ-81, [R16](https://github.com/comonadhq/sumdoor/blob/research/anthropic-tool-search/docs/research/anthropic-tool-search.md)). The Gateway has a monthly budget. Sumdoor prohibits the Files API, Batches, code execution and Covered Models. | — | — | B11 · B18 · B19 · B24 |
| Maps | Google Maps JavaScript API in 2D with a vector Map ID, through `@vis.gl/react-google-maps` (D33); `@react-google-maps/api` is stale and is not used ([R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)) | browser key restricted by HTTP referrer to `app.sumdoor.com`, `*.sumdoor.localhost` and the Vercel preview domain, and to the Maps JavaScript API; a separate server key restricted to Places API (New), used only by the one-off place-ID seed (B28/S3); lowered map-load quotas (whether a per-day cap can be set is checked at T7, B28); a 2D map only, no globe (out of scope); R7 found the choropleth feasible on Google's `COUNTRY` boundaries layer, with the Data layer over Natural Earth 50m as the fallback | — | — | B28 |
| FX | Frankfurter v2 (ECB), no key | `fx.daily` at 17:30 CET; ECB `eurofxref-hist` backfill; carry-forward on weekends and holidays (I10) | — | — | B04 task · B12 snapshots |
| Market data | the end-of-day vendor T12 picks (EODHD expected), called from the api only (`EODHD_API_TOKEN`, §5.1) | end-of-day closes and symbol lists; a weekly catalogue sync and daily closes; enabled only with a `licence_ref` on its `price_sources` row, else the vendor source is `not_enabled` and prices come from manual input and Plaid (DZ-80) | — | — | B27/S7 |
| Billing | Stripe (Comonad Limited, UK account): Stripe Billing, hosted Checkout, the Customer Portal (its cancellation off), Stripe Tax; no Merchant of Record and no card input on Sumdoor pages (DZ-79) | `POST /webhook/stripe` on `sumdoor-api`; test mode for staging, previews and local; live Plans only once the `paid_plans` flag turns on at M6 | — | — | B34 |
| Observability | Sentry EU org (api, jobs, dashboard), only when `NODE_ENV=production` and a DSN is set, `sendDefaultPii: false`, no Replay; PostHog EU through `/relay` with fixed-name events (D62), two projects (dashboard, website), IP discarded, dashboard capture only after the User opts in, website cookieless (DZ-81) | `API Request`, `API Mutation`, `MCP Tool Called`, `CLI Command`, `Assistant Turn` (B24) — its properties are numeric or enumerated only: `ttfp_ms`, `duration_ms`, `steps`, `tool_calls`, `approvals`, `input_tokens`, `cache_read_tokens`, `output_tokens`, `outcome`; no text (DZ-74) | — | — | B04 · B24 |
| DNS `sumdoor.com` | registrar → Vercel (`@`, `app`, `docs`), Fly (`api`), Supabase (`auth`), Resend (`inbox` MX; `mail` TXT/CNAME) | certificates issued by Vercel and Fly | — | owner (T7) | W0 |

### 1.1 Sizing

| Resource | Setting | Why |
|---|---|---|
| Postgres `max_connections` | Pro Micro: 60 (and 200 pooler clients); the Supavisor pool size stays at its default (15 on Micro, a secondary source), which applies per user, database and mode ([R8](https://github.com/comonadhq/sumdoor/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)) | the ceiling every row below adds up to |
| api → Postgres | pool `max: 8` per Fly machine over the **direct** host as `sumdoor_api`, reached over IPv6 from `lhr` with no IPv4 add-on; reconnect-on-error for suspend/resume (`packages/db/src/{client,retry}.ts`); B04/S1 probes `select 1` over IPv6 before anything relies on it | a pool sized for a busy multi-tenant API (≈ 40) would take two-thirds of Micro's 60 connections on its own, and its exhaustion presents as "Fly suspend" symptoms; through the session pooler, two machines × 8 would queue behind its per-user pool |
| jobs → Postgres | one shared, named concurrency limit `db` (total 10) on every DB-touching task × per-run pool `max: 1`, session pooler (IPv4; Trigger's IPv6 egress is undocumented) as `sumdoor_jobs` | ≤ 10 backend connections; a per-task `queue.concurrencyLimit` does not bound the environment (Hobby: 50 production runs, 2× burst) |
| CI | `migrate`: one connection at a time; pgTAP and e2e run on a local Supabase, never on a hosted database | — |
| Supabase's own services | Storage up to the pool size (15); Realtime up to 5 (1 Broadcast-from-DB, 2 authorisation, 2 transient for its migrations); Auth, PostgREST and the reserved connections are shown only in the dashboard | they draw on the same 60 |
| Sum | 8 (api) + 10 (jobs) + 2 (CI, owner `psql`) + ≤ 15 (Storage) + ≤ 5 (Realtime) ≈ 40 of 60 as the known worst case, leaving ≈ 20 for reserved, Auth and PostgREST connections | before a second Fly machine: read the dashboard's connection chart, then drop `max` to 5 per machine or move to Small compute (90 connections, + $15/mo) |
| Fly `sumdoor-api` machine | `shared-cpu-1x` 1 GB in `lhr`: ≈ $7.60 per 30 days (`lhr` = 1.1346 × the `iad` price of $6.70) | §9's Fly line |
| Trigger | Hobby until Realtime connections > 150 or schedules > 100 (one fan-out cron per family keeps schedules < 10); Hobby keeps logs 7 d, Pro 30 d ([R15](https://github.com/comonadhq/sumdoor/blob/research/trigger-dev-residency/docs/research/trigger-dev-residency.md)) | Pro ($50) otherwise |

### 1.2 How the pieces reach each other

| From → to | Address from | Detail |
|---|---|---|
| Browser → dashboard | DNS | HTML/JS; the Supabase SSR session cookie lives on `app.sumdoor.com` |
| Browser and dashboard RSC → api | `NEXT_PUBLIC_API_URL` (inlined at `vercel build`) | `/trpc` with `Authorization: Bearer <Supabase access token>` |
| Dashboard → Supabase | `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | auth, Storage signed URLs, Realtime broadcast — with the User's JWT; with tRPC, the only two dashboard data paths (ADR 0005) |
| api → Postgres | `DATABASE_URL` as `sumdoor_api` (direct host, IPv6) | every Door runs in a transaction with `set_config('request.jwt.claims', …)` + `SET LOCAL ROLE authenticated` (D20); `private.*` only on the service rungs, after `SET LOCAL ROLE sumdoor_service` (ADR 0009 D2, D4); `sumdoor_api` alone holds no privilege |
| api → Supabase JWKS | `SUPABASE_JWKS_URL`, else `<SUPABASE_URL>/auth/v1/.well-known/jwks.json` | ES256 verification of Supabase JWTs on tRPC, REST and MCP |
| api → Trigger | `TRIGGER_SECRET_KEY` + `triggerAfterCommit` | set on staging (`sumdoor-api-staging` → Trigger `staging`, §2) and production; unset → the handler body runs inline in the api process (local, lane stacks, CI, previews); unset in production is a boot `logger.error` and a `503` on routed dispatch, never inline and never a crash (ADR 0005 D1) |
| jobs → Postgres | `DATABASE_URL` as `sumdoor_jobs` (session pooler) | RLS bypass on `public` Space tables only; `private.*` only through `SECURITY DEFINER` functions |
| jobs → api | `API_INTERNAL_URL` + `INTERNAL_API_KEY` → `internalProcedure` (`x-internal-key`) | anything needing a decrypted Provider credential or Storage: jobs pass `connection_id`, never a credential |
| MCP / REST / CLI clients → api | `SUMDOOR_API_URL` (issuer, token URL, `resource_metadata`, OpenAPI server URL); consent and email links use `SUMDOOR_APP_URL` | unset, discovery advertises `http://localhost:3502` |
| Providers → api | Salt Edge callbacks, Plaid webhooks, Resend `email.received` and delivery events, Stripe events → `/webhook/*` | verified over raw bytes, written to `provider_webhooks` first, 200 on drop; a Stripe event without a valid signature answers 400 (§7) |

**CORS** (`apps/api/src/cors.ts`) allows `SUMDOOR_APP_URL`, `https://app.sumdoor.com`, and each origin in `SUMDOOR_CORS_ORIGINS`. Outside production, it also allows `http://localhost:3501` as a code floor. It sets `credentials: true` and allows the headers `Authorization`, `Content-Type`, and `Sumdoor-Confirm-Token`. It exposes `Sumdoor-Confirm-Token` for allowed origins, such as on 412 Confirm token responses. The MCP route also validates `Origin` (ADR 0011).

## 2. Environments

| Environment | Database | api | dashboard · website · docs | jobs | Providers · LLM | Who applies schema |
|---|---|---|---|---|---|---|
| **local** (RUNBOOK §local) | the default stack on 54820–54828 (`project_id = "sumdoor"`) or a lane stack on 567xx–570xx | `http://localhost:3502` (lanes `3512` · `3522` · `3532` · `3542`) | portless `https://sumdoor.localhost` · `https://app.sumdoor.localhost` · `https://docs.sumdoor.localhost` (lanes: raw ports) | inline fallback; `trigger dev` on the default stack only | Salt Edge Pending client (fake providers), Plaid sandbox, `fake` LLM provider, Mailpit on 54824 | you, on your own stack (`supabase db push --local`, RUNBOOK §stack:new) |
| **preview** (label `preview`, D40) | a Supabase branch `pr-<n>` created by `preview.yml` | per-PR Fly app `sumdoor-api-pr-<n>` from `fly.preview.toml` (`stop`, min 0) | Vercel preview deployments | inline fallback (`TRIGGER_SECRET_KEY` unset) | Salt Edge Pending client, Plaid sandbox, `fake` LLM | `preview.yml` pushes the PR's migrations to the **branch** URL only; torn down on close or unlabel; credentials in one PR comment |
| **staging** | persistent Supabase branch `staging`, following `main` | `sumdoor-api-staging` on Fly (`fly.preview.toml` shape) — [open: B04 confirms this against reusing a preview app; needed by B25 at the latest]; target of the connector handshake contract test (ADR 0011 D6) | Vercel preview deployment of `main` | Trigger `staging` (`SUMDOOR_CRONS_ENABLED=false`), triggered by `sumdoor-api-staging` | Salt Edge Pending client, Plaid sandbox, `fake` LLM | the `migrate` job, **before** production (§4) |
| **production** | Supabase production project, `eu-west-2` | Fly `sumdoor-api`, `lhr` | the three Vercel projects, `lhr1` | Trigger `prod`, `SUMDOOR_CRONS_ENABLED=true` | Salt Edge Test client → Live/Partner (RUNBOOK §saltedge); before the Live cut-over, real-bank Connections for the owner's Space only, under Test access (DZ-84); live Connections for UK Accounts only at launch (`provider_routes`, DZ-69); later markets open per DZ-78 (RUNBOOK §markets); Plaid sandbox until the Custom contract (D47, B32); AI Gateway; Stripe live mode behind `paid_plans` (DZ-79) | the `migrate` job only (§4) |

## 3. Release pipeline

`check.yml` runs on every PR and every push to `main`. The jobs are:

- `plan`: paths filter, lane grep, docs-only decision.
- `static`: lint (`bun run lint`: `bun fmt --check` and `oxlint --deny-warnings .`), `typecheck`, `docs:check` (env-inventory, boundaries, model-ids, migration-versions, deploy-filters, workflow-parity, forbidden words, `never-build`, `never-name`, `licenses`) and `parity:doors`. Each step runs under `if: ${{ !cancelled() }}`.
- `test`, on a local Supabase that serves the Storage API (`.github/actions/setup-supabase`, T39): pgTAP from scratch, package tests and goldens, `schema-drift`, OpenAPI and MCP inventory snapshots, evalite with the `fake` provider, and `tooling/contract/mcp-handshake.test.ts` against the local stack (ADR 0011 D6).
- `e2e` shards: the built artefact, lane-tagged; a draft PR runs the narrowed `check-draft` set.
- `screenshots`: renders the PR's PNGs and uploads them as a workflow artefact (D64). It holds no credential.
- For non-draft PRs only, two more legs: `pr-screenshots` (≥ 1 changed PNG or the `no-ui-change` label; `safe-merge.sh` also requires the `## Screenshots` comment) and `session-log` (≥ 1 checkpoint comment and the log row, D65).
- `deploy-build`: the production build of the api image and of the Trigger bundle, with no deploy. It runs when a path in the `api` or `trigger` filter of `production.yml` changes. It also runs both builds when `check.yml`, the setup action or a script of the job changes, and when the run has no known diff. A push to `main` runs it by the same rule, after the merge. It starts the image with a placeholder `DATABASE_URL` and reads `/health`. It indexes the bundle and refuses a schedule timezone other than `UTC` or a name in the list of Node. This rule is stricter than Trigger.dev, which also accepts 19 newer names, such as `Asia/Kolkata`. The `build` job covers the three Vercel apps.
- `check`: the aggregate, the only status `safe-merge.sh` reads.

`screenshots-publish` (`workflow_run` on `check`) runs the workflow definition from `main` in the GitHub environment `screenshots`. It copies the artefact to `pr-screenshots/<pr>/<sha>/…` and upserts the one `## Screenshots` comment. PR code never runs with that credential. `preview.yml` runs only when the `preview` label is set.

`production.yml` runs on `push` to `main`, and on `workflow_dispatch` with input `migrate_pr`, which only `tooling/merge/safe-merge.sh` uses (§4). The concurrency group is `production`: runs queue and are never cancelled.

```
safe-merge.sh <pr> ─► dispatch (ref main, migrate_pr=<pr>) ─► migrate ─► squash merge

push to main ─► changes ─► gates ─► migrate (read-back; a no-op when safe-merge already applied it)
                                      └─► deploy-trigger ─► [deploy-staging ─► contract] ─► deploy-api ─┬─► deploy-dashboard ─┐
                                                                                                         ├─► deploy-website ───┼─► probe
                                                                                                         └─► deploy-docs ──────┘
```

| Job | What it does | Needs |
|---|---|---|
| `changes` | `dorny/paths-filter` over `packages/supabase/supabase/migrations/**`, `apps/api/**`, `apps/jobs/**`, `apps/dashboard/**`, `apps/website/**`, `apps/docs/**`, `packages/**` (fan-in), and `.github/workflows/production.yml` as an input of every deploy job, so a change to the pipeline deploys every app once; `tooling/deploy-filters.test.ts` proves each deployable's inputs are listed | — |
| `gates` | the exact-tree rule: `check` must be green for this SHA, else the gates re-run here with the same preparation steps as `check.yml` (`workflow-parity`); between B03/S3 and B04/S4b the steps can differ, an exception that ends with B04/S4b (B04 brief) | `changes` |
| `migrate` | §4: GitHub environment `production`; staging first, then production; `supabase migration list` read-back; idempotent `ALTER ROLE sumdoor_api / sumdoor_jobs PASSWORD` from CI secrets (`sumdoor_service` is NOLOGIN and has none) | `gates` |
| `deploy-trigger` | `bunx trigger.dev@<pinned> deploy --env staging`, then `--env prod`, from `apps/jobs`; before any api, so every task id the new api triggers exists | `migrate` |
| `deploy-staging`, `contract` | deploy `sumdoor-api-staging`, then run `tooling/contract/mcp-handshake.test.ts` (Claude and, from B25, ChatGPT profiles) against it; a red profile stops the run before production (ADR 0011 D6). Added by the session that stands up staging; until then `contract` runs inside `probe` against production | `deploy-trigger` |
| `deploy-api` | `flyctl deploy --remote-only --config apps/api/fly.toml -a sumdoor-api`; the image's git SHA is served on `/health`; machines restart and the pool reconnects | `deploy-trigger` (or `contract`) |
| `deploy-dashboard`, `deploy-website`, `deploy-docs` | `vercel pull --environment=production` → `vercel build --prod` → `vercel deploy --prebuilt --prod` (Turbo remote cache); after the api, so new Doors exist before the UI calls them and the docs render the live `/openapi.json` | `deploy-api` |
| `probe` | `tooling/scripts/probe-prod.sh`: the §7 command block; a red probe fails the run and alerts the owner | every deploy job |

A deploy job whose paths did not change is skipped. Downstream `needs` carry `if: ${{ !failure() && !cancelled() }}`, so a skipped upstream job does not block. A docs-only merge deploys nothing.

What is **not** automated:

- Supabase Dashboard settings: Auth providers, MFA, spend cap, custom domain (RUNBOOK §supabase).
- Auth email templates: pushed by an owner-run script with byte read-back.
- DNS.
- Fly, Vercel and Trigger secrets: set by the owner from §5, before the deploy that first needs each one.
  - The first deploy that carries B10/S5 needs `SUMDOOR_ENCRYPTION_KEY` on `sumdoor-api`. First run `fly secrets list -a sumdoor-api`. If it shows the name, stop: a new value makes stored ciphertext unreadable (§6).
  - If it does not show the name, run `key=$(openssl rand -hex 32); echo "$key"`. Save the printed value in the owner's password manager, because Fly never shows it again. Keep that temporary copy only until an offline copy exists. ADR 0009 D3 puts the escrow of this key offline. Then run `fly secrets set -a sumdoor-api --stage SUMDOOR_ENCRYPTION_KEY="$key"`. The next deploy applies it.
- Salt Edge and Plaid dashboard registrations (RUNBOOK §saltedge, §plaid).

## 4. Hosted migrations rule

1. **One job, CI-only.** The `migrate` job in `production.yml` is the only process that applies schema SQL to a hosted database (production and the persistent `staging` branch). Nothing else does:
   - no Fly `release_command` (`fly.toml` never defines one; the turbo-pruned image carries neither the migrations nor the CLI);
   - no Dashboard SQL editor;
   - no `supabase db push --db-url` from a laptop against a hosted URL (`.env` never holds one; `stack:new` renders local URLs only).

   Previews are the one exception: `preview.yml` pushes the PR's migrations to its own branch database and nothing else, and a preview never reaches `staging` or production (D40).
2. **Before merge (D22).** For a PR that adds files under `packages/supabase/supabase/migrations/`, `safe-merge.sh` dispatches `migrate` once `check` is green on the exact head SHA and the PR is up to date with `main`. The job:
   1. runs the workflow definition from `main`, so PR code never holds `SUPABASE_DB_URL`;
   2. checks out only the PR head's `migrations/` directory;
   3. applies the PR's migrations to the `staging` branch: `supabase db push --include-all --dry-run`, then the real push;
   4. applies the same migrations to production;
   5. reads back both databases with `supabase migration list`.

   Only then does `safe-merge.sh` squash. On the push to `main`, `migrate` repeats the read-back. It applies anything a bypassed merge left behind before any deploy job runs. `main` therefore never holds a migration that production could not apply.
3. **Additive-only (D22).** Migrations follow expand/contract.
   - A migration may add tables, nullable or defaulted columns, indexes, functions, policies and grants.
   - It may not drop or rename a column, change a type in place, or tighten a CHECK that deployed code still violates. A migration reaches production before its code, so the code already on `main` must run against it.
   - The contract step ships ≥ 1 release after the code stopped reading the old shape, as its own migration PR.
   - Provider rows are never hard-deleted (`merged_into_id` / `superseded_by_id`, I14).
   - Backfills are jobs, or a separate idempotent, batched migration.
4. **Read-back.** `supabase migration list` must show every repository version applied and no remote-only version. Hosted pushes pass `--include-all`, because lane minute decades let an earlier version merge after a later one (ADR 0005 D5); the read-back, not the push, is what proves the result. `bun run schema:drift` (`tooling/stack/schema-drift.ts`, B02/S4) checks that `packages/db/src/schema/*.ts` is the derived twin of the SQL (rendered with no policy, `*_minor bigint` → `minorUnits()`), so the api reads the shape the SQL made (ADR 0003).
5. **Ordering.** Versions are timestamps in the stack lane's minute decade, with a `-- stack lane: <key>` header (`migration-versions.test.ts`, D39). `deploy-filters.test.ts` proves a migration-only merge still runs `migrate`.
6. **Rollback is forward.** A bad migration gets a new migration. Never `supabase db reset` a hosted database (§8).
7. **Data is not schema.** One-off data corrections follow RUNBOOK §incident (a Door, or a committed owner-run script with an audit row). They never ride in a schema migration unless batched and idempotent.

## 5. Secrets and variables per runtime (the inventory)

`tooling/env-inventory.test.ts`, a leg of `bun run docs:check` (B03), parses §5.1–§5.5:

- Every `process.env.<NAME>` reached by a runtime's code needs a row in that runtime's table. The gate follows imports into packages.
- A row that no code reaches is a finding.
- A name on a table's **Forbidden** line must not appear in that runtime's config (`fly.toml`, `vercel.ts`, `trigger.config.ts`, workflow `env:`), or the gate is red.

Names are fixed here and blocks cite them. **Browser** means the value is inlined into a bundle at build and is public by design.

### 5.1 Fly app `sumdoor-api` (and `sumdoor-api-staging`, `sumdoor-api-pr-<n>` with their own values)

| Variable | Required | Secret | Browser | Set where | Purpose | Lands |
|---|---|---|---|---|---|---|
| `NODE_ENV` | Yes (`production`) | No | No | `fly.toml [env]` | controls Sentry and the CORS floor. For authentication, see DS-3 | B04 |
| `FLY_APP_NAME` | No | No | No | Fly sets this at runtime | In production mode without a Gateway key, only staging and preview apps replay CSV goldens (DS-257). If the name is missing or unknown, requests that need the model get 503. | B11 |
| `PORT` | Yes (`3502`) | No | No | `fly.toml [env]` | Bun `export default { port, fetch }`; the same `3502` locally (D63) and on Fly | B01 (`apps/api` reads it) · B04 (`fly.toml`) |
| `SUMDOOR_BUILD_SHA` | No (`dev` when unset) | No | No | Docker build arg (`--build-arg SUMDOOR_BUILD_SHA=<sha>`) | git SHA returned by `GET /health` and Sentry release tag | B04 |
| `DATABASE_URL` | Yes (DS-11). The import also throws on a value that is not a Postgres URL (`packages/db/src/client.test.ts` › `refuses a DATABASE_URL that is %s`) | Yes | No | Fly secret: the Supabase **direct** connection URL as `sumdoor_api`, reached over IPv6; the IPv4 add-on stays off (§1.1) | the single Postgres URL; pool `max: 8` | B04 |
| `SUPABASE_URL` | Yes | No | No | Fly secret | JWKS derivation; Storage base URL for signed URLs | B04 |
| `SUPABASE_JWKS_URL` | Cond.: when `SUPABASE_URL` is not set | No | No | Fly secret | JWKS verification (DS-3) | B04 |
| `SUPABASE_SECRET_KEY` | Cond.: In `vault`, `transactions_attach` reads the upload, writes the file under `attachments/` and deletes the upload. If the row insert fails, it deletes the final file. `transactions_detach` deletes the file. In `vault`, `imports.create` writes a file for each batch and removes it on rollback. `imports.preview`, `imports.confirm` and `imports.readFile` read it (B11/S3). Other Storage service operations (`export.build` reads Attachments and writes the zip in `vault`, `job.status` signs its download URL, `vault` signed upload/download URLs, `vault` logo-upload validation and the override write by `merchants_override` (B18/S5), `media` writes by the superadmin door, by `merchants_update` (B18/S4) and by `merchants.sync_logo` through `internalProcedure`, and Vault prefix deletes on erasure); never for auth users, which `private.erase_auth_user` deletes (DZ-81). A Door that needs it answers 503 when it is unset; boot never throws for it | Yes | No | Fly secret, Dashboard → API keys | bypasses RLS; never on Vercel or Trigger | B04 (`vault` from B09/S5, exports from B09/S7, CSV imports from B11/S3) |
| `SUMDOOR_ENCRYPTION_KEY` | Yes. The owner sets it before the first deploy that carries B10/S5 | Yes | No | Fly secret, `openssl rand -hex 32` (64 hex characters) | the Confirm token key, derived with HKDF (ADR 0006 D6, ADR 0011 D5): while it is unset or blank, a Door with `confirm` answers 503 `confirm_unavailable` and changes nothing, and the boot log names the variable (DS-248). Also AES-256-GCM for Provider credentials in `private.*` (the cipher in `apps/api/src/services/connections/credentials.ts`); decryption happens only here (ADR 0009) | B10/S5 (Confirm tokens) · B13 (Provider credentials) |
| `SUMDOOR_ENCRYPTION_KEY_NEXT` | *planned*: present only during a rotation (§6) | Yes | No | Fly secret | the re-encrypt job writes with it while reads try both keys | B31 |
| `INTERNAL_API_KEY` | Yes | Yes | No | Fly secret, `openssl rand -hex 32`; same value on Trigger | `internalProcedure` (`x-internal-key`) for jobs → api | B04 |
| `SUMDOOR_API_URL` | Yes | No | No | `fly.toml [env]`, `https://api.sumdoor.com` | OAuth issuer and URLs, `.well-known/*`, MCP 401 `resource_metadata`, OpenAPI server URL and RFC 8058 POST origin | B05 · B16b |
| `SUMDOOR_APP_URL` | Yes | No | No | `fly.toml [env]`, `https://app.sumdoor.com` | first CORS origin, OAuth consent redirect, email links | B04 |
| `SUMDOOR_CORS_ORIGINS` | No | No | No | unset in production; a lane's `.env` carries its own dashboard origin | extra browser origins, comma-separated | B04 |
| `SUMDOOR_SYNC_ENABLED`, `SUMDOOR_ENRICHMENT_ENABLED` | No (unset = on) | No | No | `fly secrets set` to `false` to stop | With the matching switch off, manual refresh, webhook syncs and inline enrichment refuse with `not_enabled` (module-map §7). | B17 · B18/S3 |
| `SUMDOOR_MODEL_FAST` | Yes from B11 (`anthropic/claude-haiku-5.5`) | No | No | `fly.toml [env]` | Map CSV columns when no preset matches and the caller gives no mapping. Enrichment, Inbox classification and the first extraction pass use the same model. Production and preview set the ID. The API uses this ID if the variable is absent or blank. | B11 · B18/S3 · B19/S4 |
| `SUMDOOR_MODEL_SMART` | Yes from B19 (`anthropic/claude-sonnet-5.5`) | No | No | `fly.toml [env]` | Production and preview set the ID for extraction. Fly uses this ID when the value is absent or blank. The Assistant uses it from B24. | B19/S4b · B24 |
| `AI_GATEWAY_API_KEY` | Yes from B11 in production | Yes | No | Fly secret, Vercel AI Gateway | Without the key, production logs a warning at boot. CSV requests that need the model get 503. Other environments replay CSV goldens without the key. Inline enrichment uses the Gateway with zero data retention (D36) or uses the descriptor if the key is absent. Without the key, Inbox returns `unavailable` and keeps the original for retry. | B11 · B18/S3 · B19/S4 |
| `RESEND_API_KEY` | Yes; checked at send time; unset locally, notification email goes to Mailpit through `SMTP_URL` (§5.5) | Yes | No | Fly secret only, never Trigger: a `sending_access` key restricted to `mail.sumdoor.com` | Send notification email as `Sumdoor <notifications@mail.sumdoor.com>` in `eu-west-1`. Disable open and click tracking on the domain (DZ-76, T15). The Inbox uses a separate key | B04 · B16b |
| `RESEND_RECEIVING_API_KEY` | Yes for inbound mail | Yes | No | Fly secret for Resend receiving only | Read received messages and list attachments. An absent or blank key logs a configuration error at boot. Health stays available. Replay the committed email ID after recovery. | B19 |
| `RESEND_WEBHOOK_SECRET` | Yes from B19 | Yes | No | Fly secret, Resend → Webhooks (Svix signing secret) | verifies `email.received` over raw bytes | B19 |
| `RESEND_EVENTS_WEBHOOK_SECRET` | Yes from B29 | Yes | No | Fly secret, Resend → Webhooks (Svix signing secret of the delivery-events webhook) | verifies `/webhook/resend-events` over raw bytes | B29 |
| `SUMDOOR_EMAIL_LINK_SECRET` | Yes from B16b. If missing, log an error at boot and fail deliveries. The API still starts. | Yes | No | Fly secret, `openssl rand -hex 32`; versioned (§6) | HMAC for the email token that names one Space and the service notice types (DZ-76). A single key has version 1. During rotation use `2:<new>,1:<previous>`. New deliveries use the first valid key. Retries use the version from the first attempt. Verify both keys. Retain `2:<new>` after the overlap. | B16b |
| `SUMDOOR_VAPID_PUBLIC_KEY`, `SUMDOOR_VAPID_PRIVATE_KEY`, `SUMDOOR_VAPID_SUBJECT` | Yes from B29 | `SUMDOOR_VAPID_PRIVATE_KEY` | No | Fly secret: one VAPID key pair and its `mailto:` subject; the public key is also `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (§5.2) | Web Push signing for push deliveries; only the api sends (DZ-76) | B29 |
| `STRIPE_SECRET_KEY` | Yes from B34; missing → `logger.error` at boot and billing Doors answer 503; boot never fails | Yes | No | Fly secret: a restricted key with write on `Customers`, `Checkout Sessions`, `Customer Portal`, `Subscriptions` and `Refunds`, and read on `Prices`, `Products`, `Invoices`, `Events` and `Tax`; a test-mode key on staging and previews | Stripe Billing, Checkout, Portal and Tax (DZ-79) | B34 |
| `STRIPE_WEBHOOK_SECRET` | Yes from B34; missing → `logger.error` at boot and `/webhook/stripe` answers 503; boot never fails | Yes | No | Fly secret, Stripe → Webhooks, destination `https://api.sumdoor.com/webhook/stripe` | verifies Stripe event signatures over raw bytes | B34 |
| `EODHD_API_TOKEN` | *planned* from B27/S7 | Yes | No | Fly secret only | end-of-day closes and symbol lists; absent → the vendor source is `not_enabled` (DZ-80); renamed to T12's vendor if it differs | B27 |
| `SALTEDGE_APP_ID`, `SALTEDGE_SECRET` | Yes from B16 | Yes | No | Fly secret, Salt Edge dashboard (Pending client for local/preview/staging, Test → Live client for production) | `App-id` / `Secret` request headers | B16 |
| `SALTEDGE_PRIVATE_KEY` | Yes from B16 | Yes | No | Fly secret, base64 PEM (RUNBOOK §saltedge) | RSA-SHA256 request signing (`Expires-at`, `Signature`) | B16 |
| `SALTEDGE_CALLBACK_PUBLIC_KEY` | Yes from B16 | No | No | Fly secret, Salt Edge's published key (`Signature-key-version: 6.0`) | verifies callbacks | B16 |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | Yes from B13 (`PLAID_ENV=sandbox` until the Custom contract, then `production`, B32) | `PLAID_SECRET` | No | Fly secret, Plaid dashboard (per environment) | Link, `/transactions/sync`, webhook JWT verification | B13 |
| `BRANDFETCH_CLIENT_ID` | No | No | No | Fly secret | Fly sends the optional public client ID and Merchant domain to the browser. Only the browser builds the hotlink. A blank or missing ID gives a monogram. | B18/S4 |
| `LOGO_DEV_TOKEN` | *planned*, after R4 | Yes | No | Fly secret | logo mirror into Sumdoor's `media` bucket | B32 |
| `TRIGGER_SECRET_KEY` | Yes on `sumdoor-api` and `sumdoor-api-staging`; unset elsewhere, every task runs inline in the api; unset in production, boot logs an error and routed dispatch answers `503` (ADR 0005 D1, AGENTS.md §9) | Yes | No | Fly secret, Trigger → `prod` environment API key (`staging` key on `sumdoor-api-staging`) | `triggerAfterCommit` hand-off | B04 |
| `SENTRY_DSN` | No | No | No | Fly secret | error reporting, gated on `NODE_ENV=production` | B04 |
| `POSTHOG_KEY`, `POSTHOG_HOST` | No (`https://eu.i.posthog.com`) | No | No | Fly secret | server-side fixed-name events (D62); uuid-only, and they stop on `analytics_consent = 'denied'` (DZ-81) | B04 |
| `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID` | Yes from B31 | `POSTHOG_PERSONAL_API_KEY` | No | Fly secret | deletes the PostHog person on erasure or objection (DZ-81) | B31 |
| `SUMDOOR_TODAY` | No: never set on a hosted runtime | No | No | — | the pinned day of local stacks and CI (§5.4, §5.5). `today()` ignores it while `NODE_ENV` is `production` and logs one error for each process (DS-162) | T31 |

**Forbidden on Fly:**

- `NEXT_PUBLIC_*`: nothing here is a Next app.
- `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `MISTRAL_API_KEY`, `ANTHROPIC_API_KEY`: Anthropic is reached only through the AI Gateway (D36).
- `REDIS_QUEUE_URL`: there is no Redis and no worker (D46).
- `TRIGGER_ENVIRONMENT`: crons are gated by `SUMDOOR_CRONS_ENABLED` on Trigger, never by an environment-name check.

### 5.2 Vercel projects `sumdoor-dashboard` (D), `sumdoor-website` (W), `sumdoor-docs` (X)

| Variable | Required | Secret | Browser | Set where | Purpose | Lands |
|---|---|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes (D) | No | Yes | Vercel env, Production + Preview | browser and server Supabase clients (`https://auth.sumdoor.com` once the custom domain is active) | B04 |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes (D) | No: public by design, RLS is the protection | Yes | Vercel env | same | B04 |
| `NEXT_PUBLIC_API_URL` | Yes (D, X) | No | Yes | Vercel env, `https://api.sumdoor.com` | tRPC client and server; the docs' OpenAPI render. Missing at build, the bundle ships the local default | B04 |
| `NEXT_PUBLIC_APP_URL` | Yes (D, W, X) | No | Yes | Vercel env, `https://app.sumdoor.com` | portal links, OAuth callback origin, Plaid OAuth redirect | B04 |
| `NEXT_PUBLIC_AUTH_GOOGLE`, `NEXT_PUBLIC_AUTH_APPLE` | No (D) | No | Yes | Vercel env, `true` only after RUNBOOK §supabase step 4 sets up that provider | `/login` shows the Google or Apple button only when its flag is `true`. The sign-in action refuses a provider whose flag is not `true` | B04 |
| `FLAGS_SECRET` | Yes (D) | Yes | No | Vercel env, `openssl rand -base64 32` | `flags/next` override encryption and Vercel Toolbar on previews (module-map §7). Each Playwright run shares one temporary key between the dashboard server and its workers. | B04 · B15/S4 |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | No (host `/relay`) | No | Yes | Vercel env | browser analytics through the relay (D62) | B04 |
| `NEXT_PUBLIC_SENTRY_DSN` | No (D, W) | No | Yes | Vercel env | browser errors | B04 |
| `SENTRY_AUTH_TOKEN` | No (D, W) | Yes | No | Vercel env, build only | source-map upload | B04 |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Yes from B29 (D) | No | Yes | Vercel env, the same value as `SUMDOOR_VAPID_PUBLIC_KEY` | the application server key passed to `PushManager.subscribe` | B29 |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | *planned* (D) | No: referrer-restricted | Yes | Vercel env | Trips map (D33); the vector Map ID and the Places API (New) server key for the one-off place-ID seed get their own rows in the B28 PR that first reads each (S3 for the server key, S6 for the Map ID), because `env-inventory` refuses a read with no row | B28 |
| `VERCEL_ENV` | set by Vercel (`production`, `preview`, `development`) | No | No | — | gates `/design-system` in production (B06/S3) and strict missing-message handling (B06/S4) | B06 |

**Forbidden on every Vercel project (gate rule, ADR 0005):** `DATABASE_*`, `POSTGRES_*`, `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, `SUMDOOR_ENCRYPTION_KEY`, `INTERNAL_API_KEY`, `AI_GATEWAY_API_KEY`, `SUMDOOR_EMAIL_LINK_SECRET`, `SUMDOOR_VAPID_PRIVATE_KEY`, `POSTHOG_PERSONAL_API_KEY`, `EODHD_API_TOKEN`, and any `SALTEDGE_*` / `PLAID_*` / `RESEND_*` / `STRIPE_*` / `NEXT_PUBLIC_STRIPE_*` (no card input on Sumdoor pages, DZ-79). Do **not** connect the Supabase Vercel integration, and do not create the Supabase organization through the Vercel Marketplace (T6, T7). Whenever the integration syncs an environment it pushes a fixed set, `POSTGRES_URL`, `POSTGRES_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_JWT_SECRET` among them, and with Branching on it syncs every preview branch's credentials too. Only the target environments and a public prefix can be chosen, never single variables, and the Marketplace variant cannot serve the `auth.sumdoor.com` custom domain ([R8](https://github.com/comonadhq/sumdoor/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)). Branching needs only the Supabase GitHub integration. `TURBO_TOKEN` / `TURBO_TEAM` live in CI (§5.4), not in a project.

### 5.3 Trigger.dev project `sumdoor` (environments `prod`, `staging`)

The `inbox.match` job uses `DATABASE_URL` as `sumdoor_jobs` on the shared database queue.
It receives `spaceId` and one of `inboxItemId`, `transactionId`, `importBatchId` or `syncRunId`.
It reads the document and Transaction facts in the database and returns only `spaceId`. W5 owns the Sync run lookup.

The daily `inbox.no_match_sweep` job uses the same role and queue at 00:00 UTC when `SUMDOOR_CRONS_ENABLED` is true.
It changes pending items after 90 days. It sends no document data to Trigger.
Fly uses the existing Storage credentials to sign document reads for five minutes and remove files.

| Variable | Required | Secret | Browser | Set where | Purpose | Lands |
|---|---|---|---|---|---|---|
| `DATABASE_URL` | Yes | Yes | No | Trigger env: the session pooler URL (IPv4) as **`sumdoor_jobs`** | in-run upserts through `packages/db`; per-run pool `max: 1` | B04 |
| `API_INTERNAL_URL` | Yes (`https://api.sumdoor.com`) | No | No | Trigger env | `internalProcedure` calls for credential decryption and Storage | B04 |
| `INTERNAL_API_KEY` | Yes | Yes | No | Trigger env, same value as Fly | `x-internal-key` | B04 |
| `SUMDOOR_CRONS_ENABLED` | Yes (`true` in `prod`, `false` in `staging`) | No | No | Trigger env | `gatedCron`: fan-out crons do nothing when false | B04 |
| `SUMDOOR_SYNC_ENABLED`, `SUMDOOR_ENRICHMENT_ENABLED` | No (unset = on) | No | No | Trigger env | With enrichment off, `ledger.enrich` exits before any read or model call. Manual and CSV work has no Sync run. The sync producer records a skip for `bank.*`. | B17 · B18/S3 |
| `SUMDOOR_MODEL_FAST` | Yes from B18 (`anthropic/claude-haiku-5.5`, as on Fly) | No | No | Trigger env | Enrichment uses the fast model. Inbox calls Fly for classification and extraction. | B18/S3 · B19 |
| `SUMDOOR_MODEL_SMART` | No | No | No | Fly API §5.1 | From B19 the ingest task sends only IDs to Fly. Fly selects the smart model for escalation and retry. | B19/S4b |
| `AI_GATEWAY_API_KEY` | Yes from B18 | Yes | No | Trigger env | Fly holds the extraction key. Enrichment sends only filtered fragments and local row IDs with zero data retention. | B18/S3 · B19 |
| `SENTRY_DSN` | No | No | No | Trigger env | task errors | B04 |
| `NODE_ENV` | set by Trigger (`production` in deployed runs) | No | No | — | the Sentry gate | B04 |
| `TRIGGER_PROJECT_REF` | Yes, build-time | No | No | CI variable → `trigger.config.ts`; a lane's `.env` carries an empty value, never another worktree's ref | which project `deploy-trigger` and `trigger dev` target | B04 |

**Forbidden on Trigger (ADR 0005, ADR 0009):** `SUPABASE_SECRET_KEY`, `SUMDOOR_ENCRYPTION_KEY`, `SALTEDGE_*`, `PLAID_*`, `RESEND_API_KEY`, `RESEND_RECEIVING_API_KEY`, `RESEND_WEBHOOK_SECRET`, `SUMDOOR_EMAIL_LINK_SECRET`, `SUMDOOR_VAPID_PRIVATE_KEY` (only the api sends, DZ-76), `STRIPE_*` (DZ-79), `EODHD_API_TOKEN` (DZ-80) and `POSTHOG_PERSONAL_API_KEY`. Trigger holds none of the crown jewels. We never set `TRIGGER_SECRET_KEY` here: a task that triggers another uses the run's own credentials.

### 5.4 GitHub Actions (`check.yml`, `preview.yml`, `production.yml`, `screenshots-publish`)

Rule: **no job that runs PR code holds a hosted credential.**

- `check.yml` carries only `GITHUB_TOKEN`, `TURBO_*`, `NEXT_TELEMETRY_DISABLED`, `STORYBOOK_DISABLE_TELEMETRY`, `SUMDOOR_TODAY`, and the `SUPABASE_URL` and `SUPABASE_SECRET_KEY` of the stack that the job starts, none of them a hosted credential.
- Production credentials live in the GitHub environments `production` and `screenshots`. Only workflow definitions from `main` use them: `production.yml`, including the `migrate` dispatch, and `screenshots-publish`.
- `preview.yml` uses the `preview` environment, whose tokens reach branch databases and `sumdoor-api-pr-*` apps. It writes `supabase --experimental branches get <branch> -o env` to a temporary file, never to `$GITHUB_ENV`: that output also carries `POSTGRES_URL*`, the JWT secret and every `SUPABASE_<NAME>_KEY`, secret keys included. It keeps only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, masks them, and exports them as `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the step that runs `vercel build`; `--build-env` does nothing for a `--prebuilt` deploy ([R8](https://github.com/comonadhq/sumdoor/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)).

| Variable | Required | Secret | Browser | Set where | Purpose | Lands |
|---|---|---|---|---|---|---|
| `SUPABASE_DB_URL` | Yes (`migrate`) | Yes | No | environment `production`: the production session pooler URL as `postgres` | `supabase db push --db-url` + read-back | B04 |
| `SUPABASE_STAGING_DB_URL` | Yes (`migrate`) | Yes | No | environment `production`: the `staging` branch's session pooler URL | the staging push before production (§4) | B04 |
| `SUMDOOR_API_DB_PASSWORD`, `SUMDOOR_JOBS_DB_PASSWORD` | Yes (`migrate`) | Yes | No | environment `production` | idempotent `ALTER ROLE … PASSWORD` after the push; the same values build the Fly and Trigger `DATABASE_URL`s; `sumdoor_service` is NOLOGIN and has no password | B04 |
| `SUPABASE_ACCESS_TOKEN` | Yes (`preview.yml` branching) | Yes | No | environment `preview` | Supabase Management API: branch create, wait, credentials, delete | B04 |
| `SUPABASE_PROJECT_REF` | Yes | No | No | repo variable | which project `preview.yml` branches from and `push-hosted-auth.ts --ref` targets | B04 |
| `FLY_API_TOKEN` | Yes (`deploy-api`, `deploy-staging`, previews) | Yes | No | environments `production` and `preview`: an org-scoped deploy token (`fly tokens create org`), because previews create apps | `flyctl deploy`, preview app create/destroy | B04 |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_DASHBOARD`, `VERCEL_PROJECT_ID_WEBSITE`, `VERCEL_PROJECT_ID_DOCS` | Yes (`deploy-*`, previews) | token only | No | environments `production` and `preview`; the ids are identifiers, not credentials | prebuilt deploys | B04 |
| `TRIGGER_ACCESS_TOKEN`, `TRIGGER_PROJECT_REF` | Yes (`deploy-trigger`) | token only | No | environment `production` | `trigger.dev deploy` | B04 |
| `TURBO_TOKEN`, `TURBO_TEAM` | No | token only | No | repo secrets | remote cache | B04 |
| `TURBO_TELEMETRY_DISABLED`, `NEXT_TELEMETRY_DISABLED`, `STORYBOOK_DISABLE_TELEMETRY` | No (`"1"` in `check.yml` / `storybook:build`) | No | No | `check.yml` workflow `env:` / `packages/ui/package.json` | turn off turbo's, Next's and Storybook's anonymous usage telemetry on CI runs | B01 · B06 |
| `SUMDOOR_TODAY` | Yes (`2026-10-31`, the last seeded day) | No | No | `check.yml` workflow `env:` and the `gates` job of `production.yml`, never a `migrate` or `deploy-*` job | the day `today()` answers in the gate jobs (DS-162). `tooling/ci/pinned-day.test.ts` holds it equal to `SEEDED_TODAY` of `@sumdoor/supabase` | T31 |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Yes (the values that `supabase status` prints for the local stack) | No: a local key that reaches no hosted project | No | `$GITHUB_ENV`, written by `.github/actions/setup-supabase` in the database jobs of `check.yml` and in the `gates` job of `production.yml`, never in a `migrate` or `deploy-*` job | the Storage API that the service tests call. `tooling/ci/storage-api.test.ts` refuses a database or Playwright job that does not start it (DS-295) | T39 |
| `PR_SCREENSHOTS_S3_KEY`, `PR_SCREENSHOTS_S3_SECRET`, `PR_SCREENSHOTS_S3_ENDPOINT` | Yes (`screenshots-publish`, D64) | Yes | No | environment `screenshots`: Supabase Storage S3 access keys | copies the PR artefact to `pr-screenshots/<pr>/<sha>/…`. These keys bypass RLS on **every** bucket, `vault` included, which is why only `main`-defined code holds them | B04 |
| `MCP_CONTRACT_URL` | Yes (`contract`) | No | No | repo variable: the staging api origin | the Claude and ChatGPT connector handshake (discovery → DCR → PKCE → `tools/list`) | B05 (Claude) · B25 (ChatGPT) |
| `GITHUB_TOKEN` | provided | — | No | — | `## Screenshots` / `## Hand-off` comments, labels, milestones | B03 |

`check.yml` never carries `AI_GATEWAY_API_KEY`: evals and extraction run the `fake` provider replaying goldens (D36).

### 5.5 Local — the root `.env`, rendered from `.env.example` by `dev-bootstrap` / `stack:new`

| Variable | Local value |
|---|---|
| `SUMDOOR_STACK_LANE` | the lane key `a`, `b`, `c` or `ops`, on the first line of a lane's `.env`, written by `stack:new`. `bun run seed` and `bun run reset` read it. It is not set on the default stack, and `dev-bootstrap` refuses a `.env` that sets it (DS-129) |
| `DATABASE_URL` | `postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres` on the default stack; a lane uses its own db port (`56722` · `56822` · `56922` · `57022`) |
| `SUPABASE_URL` | `http://127.0.0.1:54821` (lanes `+1` of their base) |
| `NEXT_PUBLIC_SUPABASE_URL` and the publishable / secret keys | the keys the local Supabase CLI prints at start, rewritten by `stack:new` or `dev-bootstrap`; never reproduced here |
| `PORT` | `3502`, the port `apps/api` binds; unset or blank also means `3502` (lanes: `3512` · `3522` · `3532` · `3542`) |
| `SUMDOOR_WEBSITE_PORT`, `SUMDOOR_DASHBOARD_PORT`, `SUMDOOR_DOCS_PORT` | written by `stack:new` on a lane only: `3510`, `3511` and `3513` · `3520`, `3521` and `3523` · `3530`, `3531` and `3533` · `3540`, `3541` and `3543`. The `dev` and `start` scripts of `apps/website`, `apps/dashboard` and `apps/docs` read them from the `.env` in their own folder. They are not set on the default stack, where the three apps bind `3500`, `3501` and `3503` (DS-135, B04/S2) |
| `SUMDOOR_TODAY` | `2026-10-31`, the last seeded day, on the default stack and on every lane. `today()` answers it for every time zone, and refuses a value that is not a calendar date. Playwright does not start without it. To read the real clock, remove the line (DS-162) |
| `SUMDOOR_API_URL` | `http://localhost:3502` (lanes: `3512` · `3522` · `3532` · `3542`) |
| `NEXT_PUBLIC_API_URL` | unset on the default stack, where the dashboard calls `http://localhost:3502`; `stack:new` writes the lane's api origin (`3512` · `3522` · `3532` · `3542`), which `next build` inlines (B05/S2b) |
| `SUMDOOR_APP_URL` | `https://app.sumdoor.localhost` on the default stack; a lane uses its raw dashboard origin |
| `SUMDOOR_CORS_ORIGINS` | the lane's dashboard origin, on lanes |
| `NEXT_PUBLIC_*` | mirrors of the above |
| `NEXT_PUBLIC_AUTH_GOOGLE`, `NEXT_PUBLIC_AUTH_APPLE` | unset, so `/login` shows no provider button. The local Auth has no Google or Apple provider |
| `SMTP_URL` | When `RESEND_API_KEY` is unset, use local Mailpit. The default uses `smtp://127.0.0.1:54825`. Each lane renders its own SMTP port from `supabasePorts`. For `ops --base 57220`, SMTP uses 57225 and the Mailpit UI uses 57224. |
| `SUMDOOR_EMAIL_LINK_SECRET` | `stack:new` generates a fresh random key for each worktree, separate from the encryption key |
| `SUMDOOR_ENCRYPTION_KEY` | a per-worktree random value of 64 hex characters. `stack:new` writes a new one each time it renders a lane. `dev-bootstrap` writes one only when `.env` has none or a blank one |
| `INTERNAL_API_KEY` | `local` |
| `SUMDOOR_MODEL_FAST`, `SUMDOOR_MODEL_SMART` | `anthropic/claude-haiku-5.5`, `anthropic/claude-sonnet-5.5` (the production defaults) |
| `AI_GATEWAY_API_KEY` | **unset** (the `fake` provider) |
| `TRIGGER_SECRET_KEY` | unset (inline) |
| `TRIGGER_PROJECT_REF` | empty |
| `SUMDOOR_CRONS_ENABLED` | `false` |
| `SALTEDGE_*` | Pending-client `App-id`/`Secret` (fake providers) |
| `PLAID_*` | sandbox keys |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe test-mode keys; `stripe listen --forward-to localhost:3502/webhook/stripe` prints the local webhook secret |
| `EODHD_API_TOKEN` | **unset** (the `fake` price source) |

A lane's `.env` is **rendered**, never copied from another worktree (RUNBOOK §stack:new). `GH_TOKEN` is exported per command for the GitHub account `vahaah` (D5), by the owner's shell or `bun run session …`. It is never written to `.env`.

### 5.6 Names Sumdoor never sets

| Names | Why you never set them |
|---|---|
| `FLY_*`, `VERCEL_*`, `CI`, `GITHUB_*` | platform-provided |
| `TRIGGER_ENVIRONMENT` | crons are gated by `SUMDOOR_CRONS_ENABLED`, never by an environment name |
| `REDIS_QUEUE_URL` | no Redis and no worker (D46); `env-inventory` refuses a read |
| `DATABASE_PRIMARY_URL`, `DATABASE_PRIMARY_POOLER_URL` | one `DATABASE_URL` per runtime and no read replica (§1.1); `env-inventory` refuses a read |
| `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `MISTRAL_API_KEY` | Anthropic only, through the AI Gateway (D36); `env-inventory` refuses a read |
| `GOCARDLESS_SECRET_ID`, `GOCARDLESS_SECRET_KEY` | Sumdoor has no GoCardless adapter: Bank Account Data is closed to new sign-ups, which meets D26's condition (R1), and the never-build list names it (ADR 0002); `env-inventory` refuses a read |

## 6. Rotation

| Secret | Generate | Rotate | Notes |
|---|---|---|---|
| Apple sign-in client secret | ES256 JWT from the `.p8` key (`Services ID`, `Key ID`, Apple `Team ID`) | **every 6 months**: Supabase Dashboard → Auth → Apple. Calendar reminder from day 1, expiry date in RUNBOOK §supabase "Hosted facts"; B34 automates the regeneration | lives only in the Supabase Dashboard; expiry breaks Apple sign-in silently |
| Google OAuth client secret | Google Cloud console | on suspicion: new secret → Supabase Dashboard → Auth → Google → delete the old one | does not expire |
| Salt Edge RSA keypair (`SALTEDGE_PRIVATE_KEY`) | `openssl genrsa -out saltedge.pem 2048 && openssl rsa -in saltedge.pem -pubout -out saltedge.pub` (RUNBOOK §saltedge) | upload the new public key in the Salt Edge dashboard; `fly secrets set SALTEDGE_PRIVATE_KEY="$(base64 < saltedge.pem)"`; delete the old key only after a signed request succeeds | yearly, or on suspicion; Live/Partner requests fail without a valid signature |
| `SALTEDGE_CALLBACK_PUBLIC_KEY` | Salt Edge publishes it | when Salt Edge announces a new `Signature-key-version` | verify both versions during the overlap |
| `SALTEDGE_APP_ID` / `SALTEDGE_SECRET` | Salt Edge dashboard | regenerate → `fly secrets set`; the old pair is invalid immediately | status (Pending / Test / Live) belongs to the client, not the key |
| `PLAID_SECRET` | Plaid dashboard, per environment | rotate in the dashboard → `fly secrets set` | sandbox and production secrets differ; `PLAID_ENV` selects |
| `RESEND_API_KEY` | Resend → API keys, `sending_access` restricted to `mail.sumdoor.com` | create new → Fly → delete old; Trigger holds none (DZ-76) | Supabase Auth's SMTP password is a separate key held in the Supabase Dashboard |
| `RESEND_RECEIVING_API_KEY` | Resend API key with receiving access | Set the new Fly secret before revoking the old key | Check receipt with synthetic mail |
| `RESEND_WEBHOOK_SECRET` | Resend → Webhooks | rotate → `fly secrets set`; accept both for the Svix tolerance window | re-send a test `email.received` |
| `RESEND_EVENTS_WEBHOOK_SECRET` | Resend → Webhooks (the delivery-events webhook) | rotate → `fly secrets set`; accept both for the Svix tolerance window | re-send a test delivery event |
| `SUMDOOR_EMAIL_LINK_SECRET` | `openssl rand -hex 32` | Put the new version first. Keep the previous key for at least 23 hours after all senders switch (ADR 0019 D6). | Old links still work during the overlap. If you remove a key early, retries that need it fail before transport. |
| `SUMDOOR_VAPID_PUBLIC_KEY` / `SUMDOOR_VAPID_PRIVATE_KEY` | a new VAPID key pair | set both on Fly and `NEXT_PUBLIC_VAPID_PUBLIC_KEY` on Vercel → rebuild | rotation invalidates every push device; devices re-register on the next visit |
| `STRIPE_SECRET_KEY` | Stripe Dashboard → restricted keys (§5.1 permissions) | roll the key in the Dashboard → set the Fly secret → restart → revoke the old key | the old key stays live until it is revoked, so the restart drops no call |
| `STRIPE_WEBHOOK_SECRET` | Stripe → Webhooks → roll secret | roll in the Dashboard keeping the old secret for an overlap (Stripe signs with both) → `fly secrets set` → restart | send a test event after the restart |
| `SUMDOOR_ENCRYPTION_KEY` | `openssl rand -hex 32` | **yearly** from B31 (DZ-81), and on suspicion; **never swap in place**: set `SUMDOOR_ENCRYPTION_KEY_NEXT`, run the re-encrypt job over `private.provider_credentials`, promote, delete the old key. The procedure lands with B31; before B31 the key is not rotated | a lost key means every Connection must be re-consented; the key's escrow is part of the backup (RUNBOOK §backup) |
| `INTERNAL_API_KEY` | `openssl rand -hex 32` | set on Fly and Trigger in the same minute; in-flight runs retry | — |
| Role passwords (`sumdoor_api`, `sumdoor_jobs`) | CI secrets `SUMDOOR_*_DB_PASSWORD` | change the CI secret → the next `migrate` applies `ALTER ROLE` → update the Fly and Trigger `DATABASE_URL`s | old connections fail at once; `sumdoor_service` is NOLOGIN, so it has no password to rotate |
| `SUPABASE_DB_URL`, `SUPABASE_STAGING_DB_URL` (`postgres` password) | Supabase Dashboard → Database | reset → update the `production` environment secrets | CI-only; never on a laptop |
| `SUPABASE_SECRET_KEY` | Dashboard → API keys | create new → Fly → revoke old | never on Vercel or Trigger |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Dashboard → API keys | new key → Vercel env → rebuild → revoke old | public; RLS is the protection |
| Supabase Storage S3 keys (`PR_SCREENSHOTS_S3_*`) | Dashboard → Storage → S3 access keys | create new → environment `screenshots` → revoke old | full Storage access; quarterly |
| `AI_GATEWAY_API_KEY` | Vercel AI Gateway, with a monthly budget | create new → Fly + Trigger → revoke old | — |
| `POSTHOG_PERSONAL_API_KEY` | PostHog → personal API keys, scoped to the two EU projects | create new → `fly secrets set` → revoke old | yearly or on suspicion |
| `TRIGGER_SECRET_KEY` / `TRIGGER_ACCESS_TOKEN` | Trigger Dashboard (environment key / personal token) | regenerate → Fly (secret key) / `gh secret set` (access token) | the access token is a CLI credential |
| `FLY_API_TOKEN`, `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`, `SENTRY_AUTH_TOKEN`, `FLAGS_SECRET` | the provider's token page, scoped as narrowly as offered | create new → `gh secret set` / Vercel env → revoke old | — |
| Google Maps key | Cloud console, HTTP-referrer restricted, quota capped | new key → Vercel env → rebuild → delete old | public by design; the restriction is the control |
| User API keys (`sumdoor_pat_…`) | Settings → API keys (portal-only: credential management, ADR 0006) | create a new key, move the client, revoke the old key in Settings; sha256 stored in `private.api_keys`, `last_used_at` shown | read-only Scopes by default; `disabled_tools` per key |
| OAuth clients | DCR, public clients with PKCE S256 | nothing to rotate; revoke refresh tokens from Settings (refresh rotation on by default) | CIMD at W5 (B33) |

Every `NEXT_PUBLIC_*` value is inlined at build: changing one needs a rebuild and redeploy of the app that inlines it.

## 7. Post-deploy checklist

`probe` (`tooling/scripts/probe-prod.sh`) runs the command block after every production deploy. Rows for a Door or route not yet landed print `skipped (B<nn>)`, never green.

```sh
curl -sS  https://api.sumdoor.com/health                                  # {"service":"api","status":"ok","sha":"<deployed sha>"}
curl -sS  https://api.sumdoor.com/health/ready                            # db + supabase reachable
curl -sS  https://api.sumdoor.com/health/dependencies                     # resend, trigger (+ saltedge from B16, plaid from B13): each ok|degraded
curl -sS  https://api.sumdoor.com/.well-known/oauth-authorization-server  # issuer https://api.sumdoor.com; authorization_endpoint on https://app.sumdoor.com (B05)
curl -sS  https://api.sumdoor.com/.well-known/oauth-protected-resource    # resource https://api.sumdoor.com/mcp; scopes listed (B05)
curl -sS  https://api.sumdoor.com/openapi.json | head -c 200              # OpenAPI 3.1 from the Doors registry, the only generator (D21, B05)
curl -sSi https://api.sumdoor.com/mcp | grep -i www-authenticate          # 401: Bearer resource_metadata=".../.well-known/oauth-protected-resource", scope="..." (B05)
curl -sSi -X OPTIONS https://api.sumdoor.com/trpc/profile.get \
  -H 'Origin: https://app.sumdoor.com' -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization,content-type'    # access-control-allow-origin: https://app.sumdoor.com
curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://api.sumdoor.com/webhook/stripe   # 400 without a Stripe signature (B34)
MCP_CONTRACT_URL=https://api.sumdoor.com bun test tooling/contract/mcp-handshake.test.ts   # only until `contract` runs against staging (§3)
```

The owner then checks the table below once per release that touches the surface. These rows are also the release checklist's curl list (`sessions.md` §9) and the M0 demo.

| Check | Expect |
|---|---|
| `https://app.sumdoor.com/login` | 200; the OTP mail arrives from `auth@mail.sumdoor.com` within a minute |
| `curl -H "Authorization: Bearer $SUMDOOR_PAT" https://api.sumdoor.com/v1/profile` | the owner's profile with `base_currency` |
| `claude mcp add --transport http sumdoor https://api.sumdoor.com/mcp` → `/mcp` | sign-in completes; `tools/list` includes `profile_get`; the Claude.ai connector does the same |
| `sumdoor auth login && sumdoor profile get --json` | the same profile, the same integers |
| One Broadcast round-trip | a write in one browser tab appears in a second tab without reload |
| Trigger `prod` | `fx.daily` ran since 17:30 CET, and the latest `date` of an `fx_rates` row with `provider = 'ecb'` is the last ECB business day; no run older than its schedule |
| Resend inbound (from B19) | a test mail to the owner's `{slug}@inbox.sumdoor.com` becomes an Inbox item within 2 minutes |
| Connection health (from B16) | every Connection `active`; the Salt Edge Test-status expiry and go-live gate dates shown |
| Sentry / PostHog | one `API Request` event per probe; no new issue |

## 8. Rollback caveats

| Surface | How | Caveat |
|---|---|---|
| Vercel | promote the previous production deployment (Dashboard or `vercel rollback`) | `NEXT_PUBLIC_*` values are inlined, so a rollback carries the values of that build; the api it talks to must still serve its Doors |
| Fly api | `fly releases -a sumdoor-api` → `fly deploy --image <previous>` | machines restart and the pool reconnects; Providers retry webhooks received during the restart (Salt Edge repeats 1–3 times, Plaid retries), and they are idempotent on `provider_webhooks` |
| Trigger | redeploy the previous version (`trigger.dev deploy` from the previous SHA) | runs in flight finish on the version they started; the api must not trigger a task id the old version lacks, so roll the api back first |
| Migrations | **none**: forward-fix with a new migration | additive-only (§4) is what makes a code rollback safe, because old code tolerates the new schema. A contract step that already dropped a column cannot be undone; that is why it ships one release late |
| Migrated, not merged | `safe-merge.sh` failed after `migrate` applied a PR's versions | while production holds a remote-only version, every later read-back is red. That PR merges next (red-`main` hold until then), or a forward migration that reverses it lands the same day |
| Data | an audited Door, or a committed `tooling/ops/<date>-<name>.sql` run by the owner and logged (RUNBOOK §incident) | never an ad-hoc `UPDATE` in the Dashboard; Provider rows are soft-deleted only |
| Secrets | not reversible once the old value is revoked: rotate forward (§6) | — |
| Hosted database | never `supabase db reset`; never restore over production without the RUNBOOK §backup drill; after any restore, run `select private.reapply_erasures()` and re-delete the erased Vault prefixes (DZ-81) | PITR is not purchased; daily backups are kept for 7 days, plus two `age`-encrypted monthly dumps |

## 9. Cost envelope ≈ $120–200/mo solo, with caps

D17 sets the ceiling at ≈ $100–300/mo while solo; the critique pass restated the envelope at ≈ $120–200/mo, adding the auth domain, Logo.dev if mirrored, Trigger Pro and Small compute.

| Line | $/mo | Cap |
|---|---|---|
| Vercel Pro (three projects, `lhr1`) | 20 | spend management on; Hobby is non-commercial; Observability Plus at $1.20 per million events (DZ-81) |
| Supabase Pro (Micro) | 25 + 10 custom auth domain | spend cap **on**; no IPv4 add-on (the api reaches the direct host over IPv6); + 15 Small compute only when a second api machine needs the headroom (§1.1) |
| Fly `sumdoor-api` (1× `shared-cpu-1x` 1 GB in `lhr`, suspend: ≈ 7.60, R8) + `sumdoor-api-staging` / previews (stopped when idle) | 10–15 | budget alert at $30 |
| Trigger.dev | 10–50 | Hobby (7-day log window) until > 150 Realtime connections or > 100 schedules; one fan-out cron per family |
| Resend (outbound and inbound share one quota) | 0–20 | — |
| Anthropic via AI Gateway | 5–15 | gateway monthly budget; Gateway-wide ZDR at $0.10 per 1,000 requests (DZ-81); the in-app Assistant allowance of US$2 Gateway cost per Space-month (DZ-79); global descriptor → Nice name cache; `fake` provider in CI |
| Google Maps | 0 at owner volume (10,000 free map loads a month, R7) | lowered map-load quotas + referrer restriction; a budget only alerts |
| Logo.dev | 0 → 33 if the mirror lands after R4 (B32) | hotlinks until ≥ 1k Merchants |
| Sentry, PostHog EU, Frankfurter, Brandfetch hotlinks | 0 | free tiers |
| Plaid | 0 in sandbox; production only under the Custom contract (D47) | `/item/remove` on disconnect |
| Salt Edge | 0 in Pending / Test; Partner pricing per R2 | ≤ 100 Test Connections |
| Market-data licence (T12; EODHD expected) | per T12's quote, inside DZ-17's range | the vendor source stays `not_enabled` until its `licence_ref` is set (DZ-80, B27/S7) |
| Stripe (DZ-79) | 0 fixed; per charge: UK cards 1.5% + 20p, Billing 0.7%, Tax 0.5% where registered; disputes £20 | none until `paid_plans` turns on at M6; test mode costs nothing |

Stripe's fees come out of revenue. B34/S8's margin gate runs on each Plan's list price net of 20% VAT and the Stripe fees above (arithmetic from the Stripe row): Core £4/month → £3.03 net, £40/year → £32.05; Connected £8/month → £6.25, £80/year → £64.31. S8 subtracts the per-Space costs (the Assistant allowance and, on Connected, the Provider fees per Connection) and records the margin.

Dev tooling (GitHub, Greptile, agent runtimes) is budgeted outside this envelope, and so are market reviews (counsel) and the GDPR Art 27 representative: owner-approved spend per review issue (DZ-78). Cost traps already designed out:

- per-Space Trigger schedules (one fan-out cron per family instead);
- per-Transaction LLM calls (a global cache, with Provider categories as hints);
- logo APIs (hotlinks);
- Supabase branches (one persistent `staging`; previews only on the label);
- dormant Plaid links (`/item/remove`).
