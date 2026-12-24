<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme-banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/readme-banner-light.svg" />
    <img src="./docs/assets/readme-banner-dark.svg" alt="Sumdoor — An agent-first personal finance system" width="100%" />
  </picture>
</p>

<h1 align="center"><b>Sumdoor</b></h1>

<p align="center">
  An agent-first personal finance system across every account, currency and country.
  <br />
  <br />
  <a href="https://sumdoor.com">Website</a>
  ·
  <a href="https://docs.sumdoor.com">Docs</a>
  ·
  <a href="https://github.com/comonadhq/sumdoor/issues">Issues</a>
  ·
  <a href="./docs/adr/README.md">Architecture</a>
  ·
  <a href="./LICENSE">Licence</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/Licence-AGPL--3.0-121212?style=for-the-badge" alt="AGPL-3.0 Licence" /></a>
  <a href="./packages/cli/LICENSE"><img src="https://img.shields.io/badge/%40sumdoor%2Fcli-MIT-121212?style=for-the-badge" alt="@sumdoor/cli MIT Licence" /></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-1.4-121212?style=for-the-badge&logo=bun&logoColor=white" alt="Bun" /></a>
  <a href="https://supabase.com"><img src="https://img.shields.io/badge/Supabase-Postgres%20RLS-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white" alt="Supabase" /></a>
</p>

## About Sumdoor

Sumdoor (`sumdoor.com`) is a single-user, multi-currency, multi-market personal finance system operated by Comonad Limited (UK) and built from day one for both people and AI agents.

Every capability in Sumdoor ships once as a typed **Door** — an annotated tRPC procedure exposed identically across the web dashboard, a typed REST `/v1` API (OpenAPI 3.1), a stateless MCP server (`/mcp`), and the `sumdoor` CLI. Every view renders the exact JSON its Door returns, backed by PostgreSQL Row-Level Security per Space, exact integer minor-unit money, and append-only audit trails.

> **Status:** Sumdoor is in active development. Core ledger, CSV and manual workflows land ahead of live UK and international bank Connections ([`docs/product/programme.md`](./docs/product/programme.md)).

## One Capability, Four Doors

| Door | Surface | What it serves |
|---|---|---|
| **Dashboard** | `app.sumdoor.com` (tRPC) | Chat-first home, Sankey cash flow, bills calendar, envelope budgets, trips map and payoff planner |
| **MCP server** | `api.sumdoor.com/mcp` | Stateless `@modelcontextprotocol/server` v2 with scoped OAuth 2.1 tokens for Claude, ChatGPT and other AI clients |
| **REST API** | `api.sumdoor.com/v1` | OpenAPI 3.1 contract generated from the single Doors registry, returning the exact JSON shape every view renders |
| **CLI** | `sumdoor` (`@sumdoor/cli`, MIT) | Terminal commands for scripts, CSV imports, exports, reconciliation and agent workflows |

## Features

- **Multi-Currency Ledger**: Exact `bigint` minor-unit accounting across Accounts, Wallets, credit cards, loans and investments, with immutable FX snapshots at each transaction's effective date (`ADR 0003`, `ADR 0012`).
- **Cash-Flow Sankey**: Balanced allocation view tracing income into essential regular spend, discretionary spend, fees and interest, savings and investing, debt principal and kept cash — without double-counting Transfers (`ADR 0013`).
- **Envelope Budgets**: Zero-based Envelopes per currency and safe-to-spend calculations that show explicit `partial` or `not_available` states rather than misleading zeroes (`ADR 0017`).
- **Bills & Recurring Calendar**: Confirmed recurring schedules, upcoming bills agenda, projected account coverage and early warnings before a payment is missed.
- **Payoff Planner & Net Worth**: Statement-aware card and loan payoff schedules paired with multi-currency asset and liability history (`ADR 0016`).
- **Inbox & Vault**: Inbound email (`{slug}@inbox.sumdoor.com`) and file uploads for receipts, invoices and statements, with zero-data-retention extraction and transaction matching.
- **Trips Map**: Away-from-home spend grouped into Trips across countries with clustered Merchant pins on a 2D map.
- **Chat-First Assistant & Agent Controls**: In-app Assistant and external MCP connectors governed by per-Space RLS, scoped API keys and OAuth 2.1 tokens, full audit trails, and two-step confirm tokens for destructive writes (`ADR 0006`, `ADR 0009`, `ADR 0011`).
- **Seamless Export**: Full Space export on every Plan (`ADR 0020`).

## Get Started

### Prerequisites

- [Bun](https://bun.sh) (`1.4.5`, pinned in root [`package.json`](./package.json))
- [Docker](https://www.docker.com) and the [Supabase CLI](https://supabase.com/docs/guides/cli)

### Run Locally

```bash
git clone https://github.com/comonadhq/sumdoor.git
cd sumdoor
bun install

# Start an isolated local Supabase stack and render .env
bun run stack:new a

# Start the website, dashboard, API and docs apps
bun dev
```

### Run Verification Gates

```bash
bun run typecheck
bun run lint
bun run test
bun run docs:check
```

See [`docs/RUNBOOK.md`](./docs/RUNBOOK.md) for local ports, seeded personas and stack management, and [`AGENTS.md`](./AGENTS.md) for session workflows and standing engineering rules.

## Architecture

### App Stack

- Monorepo (`Bun` + `Turborepo`)
- `TypeScript`
- `Next.js 16` + `React 19`
- `Tailwind CSS v4` + `UI SDK` (`@ui-sdk/react`, `@ui-sdk/core`)
- `Hono` + `tRPC v11`
- `Drizzle ORM` (derived from declarative SQL schemas in `packages/supabase`)
- `@modelcontextprotocol/server` v2 (stateless MCP)
- `oxlint` + `bun fmt` + `Playwright` + `pgTAP`

### Hosting

- **Supabase** (`eu-west-2` — PostgreSQL with RLS, Auth, Vault Storage, Broadcast Realtime)
- **Fly.io** (`lhr` — Hono API serving tRPC, REST `/v1` and MCP `/mcp`)
- **Vercel** (`lhr1` — Website, Dashboard and Fumadocs site)
- **Trigger.dev v4** (`eu-central-1` — IDs-only background jobs)

### Services

- **Salt Edge** & **Plaid** (UK and multi-market bank Connections via data-driven `provider_routes`)
- **Resend** (transactional mail and inbound receipt/invoice mail)
- **Stripe** (Billing, hosted Checkout, Customer Portal and Stripe Tax)
- **Anthropic via Vercel AI Gateway** (zero data retention enforced on every call)
- **Google Maps Platform** (trips map)
- **PostHog** (cookieless website / consent-gated dashboard) & **Sentry**
- **GitHub Actions** (CI/CD and hosted migrations)

### Repository Layout

| Path | Role |
|---|---|
| `apps/dashboard` | Next.js 16 main web application (`app.sumdoor.com`) |
| `apps/api` | Hono API serving tRPC, REST `/v1`, OpenAPI 3.1 and MCP `/mcp` (`api.sumdoor.com`) |
| `apps/jobs` | Thin Trigger.dev v4 task wrappers calling API services |
| `apps/website` | Marketing site (`sumdoor.com`) |
| `apps/docs` | Fumadocs documentation site (`docs.sumdoor.com`) |
| `packages/supabase` | Authoritative declarative SQL schemas, hand-written migrations and pgTAP suites |
| `packages/db` | Derived Drizzle schema, query builders and database client |
| `packages/ledger` | Pure money kernel (`bigint` minor units, rounding, allocation, fingerprinting) |
| `packages/permissions` | Scopes, Plans, `Read<T>` state vocabulary and portal-only registry |
| `packages/mcp` | Stateless MCP SDK v2 server descriptors and handler |
| `packages/cli` | Published `@sumdoor/cli` package (`MIT`) |
| `packages/ui` | Token-gated design system built on UI SDK |
| `packages/i18n` · `packages/email` · `packages/jobs` · `packages/cache` · `packages/health` | Shared ICU copy catalogues, email templates, job payloads, in-memory LRU cache and health primitives |

## Documentation & Spec of Record

This repository is built by short, parallel sessions that start cold, so the full specification lives beside the code it governs:

| Need | Read |
|---|---|
| Start here: commands, ports, standing rules | [`AGENTS.md`](./AGENTS.md) (`CLAUDE.md` is its symlink) |
| Spec-of-record index | [`docs/product/README.md`](./docs/product/README.md) |
| Waves, block ledger, milestones | [`docs/product/programme.md`](./docs/product/programme.md) |
| How to run one session | [`docs/product/sessions.md`](./docs/product/sessions.md) |
| Settled decisions (`DZ-n`) and session decisions (`DS-n`) | [`docs/product/decision-log.md`](./docs/product/decision-log.md) |
| Architecture decision records | [`docs/adr/README.md`](./docs/adr/README.md) |
| How PRs are reviewed | [`REVIEW.md`](./REVIEW.md) |
| Deploy, operate and privacy | [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) · [`docs/RUNBOOK.md`](./docs/RUNBOOK.md) · [`docs/PRIVACY.md`](./docs/PRIVACY.md) |
| Ownership, third-party notices, licence policy | [`NOTICE.md`](./NOTICE.md) |

GitHub issues on `comonadhq/sumdoor` are the only register: the wayfinder map is the issue labelled `wayfinder:map`, blocks are milestones, and sessions are issues labelled `block:B<nn>`. The repository was reset on 2026-10-08; its earlier contents are unrelated to this product.

## Licence

Sumdoor is licensed under the **[GNU Affero General Public License v3.0 (`AGPL-3.0`)](./LICENSE)**.

### Commercial Use

Separate commercial licences for commercial deployments are available from Comonad Limited (see [`ADR 0030`](./docs/adr/0030-sumdoor-is-licensed-under-agpl-3-0-with-optional-commercial-licensing-and-an-mit-cli.md) and [`NOTICE.md`](./NOTICE.md)).

### CLI (`@sumdoor/cli`)

The [`@sumdoor/cli`](./packages/cli) package is licensed separately under the **[MIT License](./packages/cli/LICENSE)**.

Third-party dependency notices and our permissive dependency licence allowlist are documented in [`NOTICE.md`](./NOTICE.md). By using this software, you agree to the terms of its licence.
