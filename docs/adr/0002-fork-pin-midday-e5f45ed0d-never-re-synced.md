# 0002 — The fork is `midday@e5f45ed0d`, imported once onto the orphan `main` and never re-synced; B01 renames mechanically, deletes the B2B surface and the dead Trigger copies, and ports the maintained worker processors

- **Status:** Proposed · lands B01
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D1, D5, D23 (the rename, decided in ADR 0004), D26 (Teller / EnableBanking deletion), D36 (OpenAI removal); research corrections "midday live jobs = BullMQ `apps/worker`" and "port the maintained processors, delete the dead Trigger copies"
- **Amends:** none
- **Builds on:** 0001 (regime, headers, never-port list)
- **Context:** — (programme-wide)

## Context

**What:** which midday revision Nech starts from, how it enters the repository, what B01 renames, deletes, ports and keeps. **Why:** midday at the pin is mid-migration — two job systems, dead Trigger copies of the inbox and document tasks, half-stub RLS, base SQL that exists only in its hosted project — so "fork midday" is not one action but a verdict per subsystem; without a pin and a delete list every block would re-decide which of two implementations is live. **How:** one pinned commit, one import commit, one scripted rename, one big-delete table, one port rule (worker processors in, Trigger copies out), and gates that refuse the deleted shape.

Verified at `~/Projects/midday`:

| Fact | Evidence |
|---|---|
| Pin | `git log -1 e5f45ed0d` → `e5f45ed0d49cdb34576373623c4579b72daa74c1`, 2026-05-07, "ci: disable validate and tool-selection eval jobs" |
| Live job runtime is BullMQ | `apps/worker` (`package.json:39` `bullmq`), `src/{queues,processors,schedulers}`, processors `accounting customers documents inbox insights institutions invoices notifications rates teams transactions` |
| Trigger.dev still runs bank sync | `packages/jobs` on `@trigger.dev/sdk 4.4.3` (root `package.json:37`); `src/tasks/{bank,reconnect}` live; `src/tasks/{inbox,document,invoice,team,notifications}` stale |
| The Trigger inbox/document copies are the stale half | `packages/jobs/src/tasks/inbox/process-attachment.ts` 253 lines vs `apps/worker/src/processors/inbox/process-attachment.ts` 516; `tasks/document/process-document.ts` 95 vs `processors/documents/process-document.ts` 541 |
| Schema has no usable baseline | `packages/db/migrations` 40 incremental files (last `0038_add_provider_notification_batches.sql`); `packages/db/src/schema.ts` 4215 lines with ≈110 `pgPolicy()` declarations, half name-only; RLS helpers and `generate_inbox*` / `slugify` / fts triggers exist only in midday's hosted Supabase |
| Empty or dead apps | `apps/engine` directory only; `apps/docs` empty |
| Shapes on the never-port list | ADR 0001 D4 (OpenAI chat, retired Haiku id, Postmark, Teller, Redis caches, per-tenant schedules) |
| Target repository state today | `nech-ai/nech` `main` is an orphan with `README.md`, `.gitignore` and this docs commit (D5 executed 2026-10-08); dependabot branches deleted; issue #9 kept closed |

## Decisions

### D1 — One pin, one import commit, no upstream remote

B01/S1 adds midday's tree at `e5f45ed0d` as a single commit `fork: midday@e5f45ed0d` on top of the docs commit (squashed; no upstream history, per D5). `nech-ai/nech` never gains an `upstream` remote and `main` is never merged with midday again. A later midday change worth having is re-derived by hand, carries its own header `// Derived from midday <path> @<sha> — backport of <what>`, and appends to the manifest (ADR 0001 D2); `e5f45ed0d` remains the pin cited everywhere else.

### D2 — The rename is one scripted PR (B01/S2)

`tooling/scripts/fork-rename.sh` is committed and replayable; it runs once and the PR carries its output.

| From | To | Decided in |
|---|---|---|
| `@midday/*` packages, root name `midday` | `@nech/*`, `nech` | — |
| `teams`, `team_id`, `teamId`, `users_on_team`, `user_invites`, `getTeamsForUser` | `spaces`, `space_id`, `spaceId`; membership and invite tables dropped | ADR 0004 D2 |
| `MIDDAY_*` env names (`MIDDAY_ENCRYPTION_KEY` …) | `NECH_*` | ADR 0005 D6 |
| `mid_*` bearer prefixes | `nech_pat_` (API key), `nech_at_` (OAuth access token) | ADR 0006 D5 |
| `@midday-ai/cli`, bin `midday` | `@nech/cli`, bin `nech` | ADR 0006 D8 |
| "Midday" in copy, `midday.ai` domains, OG/brand assets | "Nech", `nech.ai`, placeholders until ADR 0007 D6 | ADR 0001 D5 |

Exit gate: `bun run typecheck` green; `apps/api/src/__tests__` green; `docs:check` `forbidden-words` finds no `team` identifier outside the manifest's header clauses.

### D3 — The big-delete list (B01/S3)

| Area | Deleted at the pin | Reason |
|---|---|---|
| apps | `apps/desktop`, `apps/engine`, `apps/docs` (empty; Fumadocs shell in B04/S2, content in B30); `apps/worker` is **parked** (out of root `workspaces`, `turbo` and `tsconfig`) and deleted by B19 once §D4's port is complete | Tauri, empty; BullMQ runtime |
| API routers | `customers`, `invoices*`, `invoice-payments`, `tracker-*`, `desktop`, `apps/*`, `connectors-catalog`, `bot/`, `composio/`, `chat/` parked (D32: revived in B24 with Anthropic), `webhooks/{polar,stripe,sendblue,telegram,whatsapp,teller,inbox}`, `mcp/tools/{customers,invoices*,tracker,team}`, `rest/middleware/primary-read-after-write.ts`, `schemas/*` (zod-openapi), `railway.json` | B2B, Postmark, replicas, second OpenAPI generator |
| dashboard | routes `invoices`, `customers`, `tracker` (keep `calendar-month-view`), `vault`, `apps`, `upgrade`, `teams`, `desktop`; `isDesktopApp` branches; `next.config` `output: "standalone"`, `image-loader.ts`, `Dockerfile`, `railway.json` | B2B; Vercel deploy |
| packages | `invoice`, `accounting`, `customers`, `app-store`, `connectors`, `bot`, `plans`, `workbench`, `desktop-client`, `engine-client`, `job-client`, `cache` (Redis; the name is re-used by a new LRU package in B05), `banking/src/providers/{teller,enablebanking}` | out of scope; ADR 0008 D6 |
| jobs | `packages/jobs/src/tasks/{inbox,document,invoice,team,notifications}`, `tasks/bank/setup/initial.ts`, `tasks/bank/scheduler/*` | stale copies; per-tenant schedules (ADR 0005 D4) |
| db | `packages/db/migrations/*` (kept for the inherited `apps/api` tests until B02/S4 retires it); `pgPolicy()` declarations; tables `invoices*`, `customers*`, `tracker_*`, `accounting_*`, `apps`, `platform_*` (midday's), `short_links`, `transaction_enrichments`, `exchange_rates`, `users_on_team`, `user_invites`, `teams.plan` Polar columns | fresh baseline (§D6) |
| deps | `@ai-sdk/openai`, `openai`, `bullmq`, `ioredis`, Teller / EnableBanking SDKs, Postmark, Polar, Stripe, Composio, Tauri | ADR 0001 D4 |

A row deleted here is on the never-port list by construction; `docs:check` greps it (ADR 0001 D4).

### D4 — Port the worker processors; delete the Trigger copies; keep bank tasks as orchestration only

`apps/worker/src/processors/{inbox,documents,transactions,institutions}` are the maintained implementations (516 / 541 lines, 2026). B01 parks them; each file's body moves to `apps/api/src/services/<ctx>/jobs/*.ts` in the session that owns its tables, wrapped by a thin `apps/jobs` `schemaTask` (ADR 0005 D1); `BaseProcessor` semantics (retry classes, failure states, HEIC handling, attachment grouping) survive, the BullMQ queue plumbing does not. The `transactions` family holds import, export, enrichment, base-currency and attachment bodies — none of them sync — so it is split by file, not handed to one block:

| `apps/worker/src/processors/…` at the pin | Ported by | Becomes |
|---|---|---|
| `institutions/sync-institutions.ts` | B16/S7 | `platform.sync_institutions` |
| `transactions/import-transactions.ts` | B11/S3 | `import.csv` |
| `transactions/{export,process-export}.ts` | B09/S7 | `export.space` (Transactions) |
| `transactions/export-team-data.ts` | B31/S1 | `export.space` (the whole Space) |
| `transactions/enrich-transaction.ts` | B18/S3 | `ledger.enrich` — shape only; Gemini replaced by `NECH_MODEL_FAST` (D36) |
| `transactions/{update-base-currency,update-account-base-currency}.ts` | B12/S3 | `ledger.recompute_base` |
| `inbox/process-attachment.ts` | B19/S3 | `inbox.ingest` |
| `documents/{process-document,classify-document,classify-image}.ts`, `transactions/process-attachment.ts` | B19/S4 | the `packages/documents` cascade with Claude |
| `inbox/{match-transactions-bidirectional,batch-process-matching}.ts` | B19/S5 | `inbox.match` |
| `inbox/no-match-scheduler.ts` | B19/S7 | `inbox.no_match_sweep` |
| `rates/rates-scheduler.ts` | **not ported — re-derived** | its 63 lines upsert the never-port `exchange_rates` (latest-only, 2 dp) behind a production-only gate; `fx.daily` is written fresh by B04/S3 and extended by B12/S1 (ADR 0003 D3) |
| `inbox/{sync-scheduler,initial-setup}.ts`, `inbox/slack-upload.ts`, `documents/embed-document-tags.ts` | never | Gmail/Outlook pull is fog (DF-17); Slack upload and document tags are out of scope (plan §Out of scope; B01/S3 deletes the `document_tag*` tables) |

B19/S8, B19's last session, deletes `apps/worker` and moves its line in `tooling/provenance/never-port.txt` from `parked until B19` to the never-port list; a port scheduled after that (B31/S1) is a targeted lift from the pin per §D1, with its header and manifest line. `packages/jobs/src/tasks/{inbox,document}` are deleted in B01/S3. `packages/jobs/src/tasks/bank/{sync,transactions,delete}` and `tasks/reconnect` are kept as **orchestration shape only** (ADAPT): in-run upsert through `packages/db`, IDs-only payloads, pending carry-over, `modified[]` / `removed[]` applied — the rewrite is B17's, the files are carried so the fan-out order is not re-invented.

### D5 — Keep / adapt register

The full tree is the final revision §6; the binding verdicts:

| Verdict | midday material |
|---|---|
| KEEP (header, minimal edits) | `apps/api/src/{index.ts minus OpenAPIHono, instrument.ts}`, `rest/routers/{oauth,well-known,mcp,files}.ts`, `rest/routers/webhooks/plaid`, `mcp/{server,types,utils,resources,prompts,apps}.ts`, `utils/{auth,scopes,oauth,geo,db-retry,plaid}.ts`, `__tests__/*`, `evals/*`, `Dockerfile`; dashboard `src/trpc/*`, `proxy.ts`, `providers.tsx`, hooks `use-*-params`, `use-table-settings`, `use-connect-params`, `use-scroll-header`, components `sidebar`, `header`, `search`, `sheets`, `tables/core`, `tables/transactions`, `charts/base-charts`, `onboarding`, `bank-search-content`, `select-bank-accounts-content`, `inbox/*`, `transaction-details`, `animated-number`, `category`, `transaction-shortcuts`, `(public)/{login,verify,oauth-callback}`, `(app)/{onboarding,mfa,oauth/authorize}`, `api/auth/callback`, `[locale]` (en only); packages `banking` (plaid, utils, institutions, sync-logos for own uploads), `documents`, `import`, `inbox`, `insights` (parked to B29), `ui`, `cli`, `mcp-apps`, `encryption`, `logger`, `health`, `utils`, `tsconfig`, `email`, `notifications`, `trpc`, `supabase`, `categories/color-system.ts`, `db/src/queries/transaction-matching.ts` (budgeted rewrite to minor units in B19) |
| ADAPT (header, rewrite named) | `rest/middleware/{auth,scope}.ts` (caches → `packages/cache`), `trpc/init.ts` (ladder from cadae, ADR 0009), `chat/*` (Anthropic, B24), `mcp/schemas.ts` (descriptors, ADR 0011), `hooks/use-realtime.ts` and `use-sync-status.ts` (Broadcast-from-DB), `packages/db/src/schema.ts` (derived, ADR 0003 D5), `packages/categories` taxonomy (replaced, B10), `packages/jobs` (split into `packages/jobs` + `apps/jobs`, ADR 0005 D1), `packages/banking/src/interface.ts` (v2, ADR 0008 D1) |
| NEW (no midday provenance) | `packages/supabase/supabase/{schemas,migrations,tests}` (D22; cadae / shocking-energy pattern), `packages/{ledger,finance-math,recurring,matching,merchants,geo,mcp,permissions,jobs,cache,security,e2e}`, `apps/api/src/api/*` (cadae registry), `tooling/*` (cadae / shocking-energy ports with their own headers) |

### D6 — Fresh schema baseline, not midday's migrations

`packages/db/migrations` and every `pgPolicy()` are dropped. `packages/supabase/supabase/schemas/NN_*.sql` is authored fresh (ADR 0003 D5) and includes, as Nech's own expression, the functions midday keeps only in its hosted project: `slugify`, `generate_inbox`, `generate_inbox_fts`, the documents fts triggers and the RLS helper (`private.space_ids_for_user()`, ADR 0004 D3). The Drizzle schema is derived from that SQL, never carried from midday.

### D7 — Gates that hold the fork shape

`tooling/boundaries.test.ts` refuses an import of any package or app in §D3; `tooling/workspace-deps.test.ts` refuses a dependency in §D3's deps row; `docs:check` runs the never-port greps (ADR 0001 D4); each B01 session ends with `apps/api/src/__tests__` green.

## Consequences

- Easier: one answer to "which implementation is live" — the worker's processors and the bank tasks' orchestration; one answer to "what revision" — `e5f45ed0d`.
- Harder: B01 is three sessions of mechanical work before any feature; a midday fix after May 2026 is a manual backport with a header, never a merge.
- Forbidden: an `upstream` remote; a second import; reviving `packages/jobs/src/tasks/{inbox,document}`; keeping `apps/worker` running beside Trigger; a `pgPolicy()` in Drizzle.
- Migrations: none from midday; the baseline is B02's.
- Tests that prove it: boundaries and workspace-deps legs refuse §D3; never-port greps; `fork-rename.sh` is idempotent (a second run changes nothing — a test); `apps/api/src/__tests__` green at each session's hand-off.
- Landed by: B01/S1 (import + manifest), B01/S2 (rename), B01/S3 (big-delete + parking); §D4's processor ports land with B09, B11, B12, B16, B18, B19 and B31, and B19/S8 deletes `apps/worker`.

## Alternatives considered

- **Track midday as a long-lived branch and merge periodically.** Rejected: the rename, the money type and the tenancy make every merge a rewrite; the licence scope is per pin.
- **`git subtree` / submodule.** Rejected: same reasons; a submodule would also drag the AGPL tree into the build.
- **Start from the cadae skeleton and reimplement.** Rejected: midday's dashboard shell, tables kit, inbox matcher, documents cascade and MCP server are the reason to fork (ADR 0001 alternatives).
- **Keep `apps/worker` as the job runtime.** Rejected: D8 (Trigger.dev only; Fly hosts only the API); the worker is ported, not run.
- **Revive the Trigger inbox/document tasks.** Rejected on line counts and dates: they are the stale half.

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Question | Default | Decide by |
|---|---|---|
| Does `apps/website` keep midday's Next + MDX shell with new content, or start empty? | keep the shell, delete all content pages | B01/S3 |
| Is `chat/*` deleted in B01 or parked behind a build flag until B24? | parked (excluded from `tsconfig` paths), not deleted | B01/S3 |
| B01 session count (3 planned) | 3; a fourth only if `__tests__` stays red after S3 | B01 hand-off |
