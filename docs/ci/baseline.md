# CI/CD performance baseline

Measured on 2026-12-01 against `comonadhq/sumdoor` at commit `d237912f` before any CI/CD changes.
No secrets, tokens, or environment values are recorded in this file.

## 1. Stack discovered

- **Runtime and package manager:** Bun `1.4.2` (`package.json` `packageManager`, single `bun.lock`).
- **Monorepo orchestrator:** Turborepo `2.11.7` (`turbo.json`, 19 packages in scope).
- **Typecheck:** TypeScript `7.0.2` (`tsc --noEmit` across 18 packages, plus `next typegen` and `fumadocs-mdx`).
- **Lint and format:** Biome `2.5.15` (`biome.json`); `bun run lint` runs `turbo lint --force` (18 package invocations plus root `lint:root`).
- **Test runners:** `bun test` across 17 packages (1,924 tests across 142 files), pgTAP via `supabase test db` (Supabase CLI `2.117.0` on local Postgres 17), and Playwright (`apps/dashboard/playwright.config.ts`, not yet wired into `check.yml`).
- **CI provider:** GitHub Actions on GitHub-hosted `ubuntu-latest` (4 vCPU, 16 GB RAM; enforced by `tooling/workflow-runners.ts` and `[control:CI-HOSTED-RUNNER]` in `tooling/toolchain.test.ts` after PR #514 rolled back self-hosted runners).
- **Workflows:** `.github/workflows/check.yml` (`id: 133428387`, triggers: `pull_request` and `push` to `main`) and `.github/workflows/production.yml` (`id: 436382764`, triggers: `push` to `main` and `workflow_dispatch`).
- **Deploy targets:** Supabase migrations (`supabase db push`), Trigger.dev Cloud (`apps/jobs`), Fly.io (`apps/api/Dockerfile` using `turbo prune @sumdoor/api --docker`), and three Vercel projects (`apps/dashboard`, `apps/website`, `apps/docs` using `vercel pull`, `vercel build --prod`, `vercel deploy --prebuilt --prod`).
- **Local git hooks:** None configured (`core.hooksPath` unset; no hook manager installed).
- **Branch protection and rulesets:** GitHub API returns HTTP 403 (`Upgrade to GitHub Pro or make this repository public to enable this feature`), so GitHub Merge Queue (`merge_group`) is not yet enabled on the repository.
- **CI-pinning tests:** `tooling/toolchain.test.ts`, `tooling/proof-scope.test.ts`, `tooling/scripts/production-migrate.test.ts`, `tooling/stack/derive-schema.test.ts`, and `tooling/gates.test.ts`.

## 2. Reproduction commands

All workflow run and job timings were collected directly from the GitHub Actions REST API with `gh api`:

```bash
# List workflows and IDs
gh api repos/comonadhq/sumdoor/actions/workflows --jq '.workflows[] | {id, name, path, state}'

# Last 150 completed PR runs of check.yml (pages 1 and 2)
gh api "repos/comonadhq/sumdoor/actions/workflows/133428387/runs?status=completed&event=pull_request&per_page=100&page=1"
gh api "repos/comonadhq/sumdoor/actions/workflows/133428387/runs?status=completed&event=pull_request&per_page=100&page=2"

# All completed default-branch runs of check.yml (102 total, pages 1 and 2)
gh api "repos/comonadhq/sumdoor/actions/workflows/133428387/runs?status=completed&event=push&branch=main&per_page=100&page=1"
gh api "repos/comonadhq/sumdoor/actions/workflows/133428387/runs?status=completed&event=push&branch=main&per_page=100&page=2"

# All completed deploy runs of production.yml (11 total)
gh api "repos/comonadhq/sumdoor/actions/workflows/436382764/runs?status=completed&per_page=100&page=1"

# Per-job and per-step timestamps for each run_id
gh api "repos/comonadhq/sumdoor/actions/runs/{run_id}/jobs?per_page=100"

# Active GitHub Actions caches and setup-bun cache hit audit (last 20 PR + 10 main runs)
gh api "repos/comonadhq/sumdoor/actions/caches?per_page=30"
gh run view {run_id} --log | grep -E "Cache hit for: bun-|Cache not found for input keys: bun-"
```

Step classification used for every job:

- **Waiting:** `job.started_at - job.created_at`.
- **Setup:** `Set up job`, `actions/checkout`, `oven-sh/setup-bun`, `bun install --frozen-lockfile`, `supabase/setup-cli`, `supabase db start`, `supabase db reset`, `superfly/flyctl-actions/setup-flyctl`, and `clean vercel state`.
- **Running:** all check, build, migration, deploy, and health-probe steps.
- **Teardown:** `Post ...` steps and `Complete job`.
- Cancelled runs are omitted from all timing percentiles and reported separately by share.

## 3. Workflow summary

PR #499 briefly moved CI onto a self-hosted runner from 2026-11-27 to 2026-11-30; PR #514 rolled back to `ubuntu-latest` on 2026-12-01. The table reports both the full 150-run window and the current `ubuntu-latest` cohort (post-PR #514, matching the active repository tree).

| Workflow and cohort | Total | Success | Failure | Cancelled (share) | Wall p50 | Wall p95 | Runner-min p50 / p95 (elapsed) | Billed-min p50 / p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `check.yml` PR — last 150 completed | 150 | 69 | 20 | 61 (40.7%) | 394.0 s | 626.0 s | 6.33 m / 8.83 m | 7 m / 9 m |
| `check.yml` PR — `ubuntu-latest` all | 111 | 48 | 9 | 54 (48.6%) | 401.0 s | 513.0 s | 6.63 m / 8.52 m | 7 m / 9 m |
| `check.yml` PR — current `ubuntu-latest` (post-#514) | 72 | 21 | 2 | 49 (68.1%) | 462.0 s | 606.0 s | 7.65 m / 10.07 m | 8 m / 11 m |
| `check.yml` PR — `self-hosted` (historical, rolled back) | 39 | 21 | 11 | 7 (17.9%) | 275.0 s | 681.0 s | 4.55 m / 9.53 m | 5 m / 10 m |
| `check.yml` `main` — all 102 completed | 102 | 91 | 9 | 2 (2.0%) | 360.0 s | 486.0 s | 5.95 m / 8.07 m | 6 m / 9 m |
| `check.yml` `main` — current `ubuntu-latest` (post-#514) | 13 | 11 | 2 | 0 (0.0%) | 463.0 s | 526.0 s | 7.68 m / 8.73 m | 8 m / 9 m |
| `production.yml` — all 11 completed (incl. 4 docs no-ops) | 11 | 10 | 1 | 0 (0.0%) | 527.0 s | 807.0 s | 8.60 m / 14.43 m | 14 m / 19 m |
| `production.yml` — deploy runs (`gates` executed, n=7) | 7 | 6 | 1 | 0 (0.0%) | 745.0 s | 1027.0 s | 13.02 m / 14.43 m | 16 m / 19 m |
| `production.yml` — fresh-gates successful deploys (n=5) | 5 | 5 | 0 | 0 (0.0%) | 748.0 s | 807.0 s | 13.02 m / 14.43 m | 16 m / 19 m |

Note: `check.yml` currently sets `cancel-in-progress: true` unconditionally on `check-${{ github.ref }}`, which cancelled 2 default-branch (`main`) runs (2.0%).

## 4. Per-job breakdown (waiting, setup, running)

### `check.yml` (single monolithic job `check`)

| Cohort | n | Total p50 / p95 | Waiting p50 / p95 | Setup p50 / p95 | Running p50 / p95 | Teardown p50 |
|---|---:|---:|---:|---:|---:|---:|
| PR — last 150 (mixed) | 89 | 394.0 s / 626.0 s | 2.0 s / 250.0 s | 111.0 s / 169.0 s | 265.0 s / 386.0 s | 3.0 s |
| PR — current `ubuntu-latest` (post-#514) | 23 | 462.0 s / 606.0 s | 2.0 s / 3.0 s | 117.0 s / 193.0 s | 327.0 s / 386.0 s | 2.0 s |
| `main` — all 102 (mixed) | 100 | 360.0 s / 486.0 s | 2.0 s / 3.0 s | 119.0 s / 168.0 s | 232.0 s / 354.0 s | 1.0 s |
| `main` — current `ubuntu-latest` (post-#514) | 13 | 463.0 s / 526.0 s | 2.0 s / 3.0 s | 119.0 s / 142.0 s | 336.0 s / 376.0 s | 2.0 s |

### `production.yml` (all 11 runs, `ubuntu-latest`)

| Job | n | Total p50 / p95 | Waiting p50 / p95 | Setup p50 / p95 | Running p50 / p95 | Teardown p50 |
|---|---:|---:|---:|---:|---:|---:|
| `changes` | 11 | 9.0 s / 18.0 s | 2.0 s / 3.0 s | 3.0 s / 6.0 s | 1.0 s / 10.0 s | 0.0 s |
| `gates` | 7 | 466.0 s / 477.0 s | 2.0 s / 3.0 s | 124.0 s / 128.0 s | 336.0 s / 340.0 s | 1.0 s |
| `migrate` | 3 | 45.0 s / 47.0 s | 6.0 s / 6.0 s | 21.0 s / 21.0 s | 15.0 s / 16.0 s | 2.0 s |
| `deploy-trigger` | 6 | 119.0 s / 130.0 s | 5.0 s / 6.0 s | 12.0 s / 17.0 s | 97.0 s / 109.0 s | 0.0 s |
| `deploy-api` | 6 | 66.0 s / 86.0 s | 5.0 s / 5.0 s | 5.0 s / 10.0 s | 47.0 s / 73.0 s | 0.0 s |
| `deploy-dashboard` | 6 | 68.0 s / 102.0 s | 5.0 s / 6.0 s | 13.0 s / 17.0 s | 47.0 s / 82.0 s | 0.0 s |
| `deploy-docs` | 6 | 53.0 s / 58.0 s | 4.0 s / 6.0 s | 12.0 s / 17.0 s | 31.0 s / 36.0 s | 0.0 s |
| `deploy-website` | 6 | 50.0 s / 90.0 s | 5.0 s / 6.0 s | 14.0 s / 18.0 s | 25.0 s / 65.0 s | 1.0 s |
| `probe` | 6 | 10.0 s / 13.0 s | 2.0 s / 4.0 s | 0.0 s / 0.0 s | 5.0 s / 7.0 s | 0.0 s |

## 5. Per-step durations for the slowest job (`check`, post-#514 `ubuntu-latest`, n=23)

| Step | Class | p50 | p95 | Max | Share of p50 |
|---|---|---:|---:|---:|---:|
| `test` (`bun run test`) | running | 219.0 s | 261.0 s | 287.0 s | 47.4% |
| `supabase db start` | setup | 77.0 s | 92.0 s | 149.0 s | 16.7% |
| `build` (`bun run build`) | running | 58.0 s | 69.0 s | 70.0 s | 12.6% |
| `typecheck` (`bun run typecheck`) | running | 23.0 s | 30.0 s | 31.0 s | 5.0% |
| `supabase db reset` | setup | 19.0 s | 20.0 s | 20.0 s | 4.1% |
| `storybook` (`bun run storybook:build`) | running | 9.0 s | 11.0 s | 11.0 s | 1.9% |
| `bun install --frozen-lockfile` | setup | 8.0 s | 9.0 s | 10.0 s | 1.7% |
| `supabase/setup-cli` | setup | 8.0 s | 10.0 s | 11.0 s | 1.7% |
| `change-proof` | running | 6.0 s | 9.0 s | 11.0 s | 1.3% |
| `lint` (`bun run lint`) | running | 4.0 s | 6.0 s | 6.0 s | 0.9% |
| `supabase test db` (duplicate of `pgTAP` in `bun run test`) | running | 4.0 s | 5.0 s | 6.0 s | 0.9% |
| `actions/checkout` (`fetch-depth: 0`) | setup | 2.0 s | 3.0 s | 3.0 s | 0.4% |
| `oven-sh/setup-bun` (called twice; per call) | setup | 1.0 s | 2.0 s | 123.0 s | 0.4% |
| `Set up job` | setup | 1.0 s | 2.0 s | 2.0 s | 0.2% |
| `contract`, `test inventory`, `parity:doors`, `runtime roles`, `seed replays` | running | 0–1.0 s | 1.0 s | 1.0 s | 0.4% |

### Inside `test` (`bun run test`, run `46719828180`, 212.5 s total)

`turbo test` runs 17 package test tasks in parallel, followed by `pgTAP` (5.4 s). Every package except `@sumdoor/tooling` finishes within 41 s, leaving 3 of 4 runner cores idle for 165 s while `@sumdoor/tooling` executes 41 test files serially in one process:

- `@sumdoor/tooling`: **205.50 s** (1,209 tests, 41 files)
  - `tooling/stack/schema-drift.test.ts`: ~100 s (~60 s in `beforeAll` running 3 serialized `supabase db diff` shadow-DB checks plus 40.4 s across 111 tests)
  - `tooling/licenses.test.ts`: 36.1 s (121 tests; 24.6 s in one all-platform `bun install` check)
  - `tooling/scripts/dev-bootstrap.test.ts`: 20.2 s (16 tests)
  - `tooling/docs-check.test.ts`: 15.7 s (212 tests)
  - `tooling/stack/db-types.test.ts`: 11.3 s (3 tests, calls `supabase gen types`)
  - `tooling/forecast.test.ts`: 8.2 s (33 tests)
  - Remaining 35 tooling test files: ~14 s combined
- `@sumdoor/db`: **40.93 s** (132 tests, 20 files; `src/queries/transactions.timing.test.ts` 50k-row fixture = 32.14 s)
- `@sumdoor/api`: **22.22 s** (400 tests, 37 files; `src/index.test.ts` = 8.07 s)
- Remaining 14 packages: **0.03 s to 6.25 s** each (`@sumdoor/ui` 6.25 s, `@sumdoor/cli` 5.55 s, `@sumdoor/dashboard` 3.97 s, `@sumdoor/i18n` 2.52 s, `@sumdoor/jobs-worker` 2.03 s, `@sumdoor/jobs` 1.93 s, `@sumdoor/mcp` 1.40 s, `@sumdoor/email` 1.32 s, `@sumdoor/ledger` 0.22 s, others < 0.1 s).
- Only 3 of 41 files in `tooling/` require a live Supabase stack (`stack/schema-drift.test.ts`, `stack/db-types.test.ts`, `contract/mcp-handshake.test.ts`).

### Inside `supabase db start` (77 s p50, run `46719828180`)

- Pulling 4 uncached Docker images from `public.ecr.aws/supabase/*` (`postgres:17.6.1.167`, `realtime:v2.130.0`, `storage-api:v1.72.1`, `gotrue:v2.196.0`): **44 s** (57% of `supabase db start`).
- Postgres container boot, Supabase service schema init, 22 migrations, and seed: **33 s**.

## 6. Critical paths

- **`check.yml` critical path (462 s p50):** single serial job `wait (2 s) -> setup (12 s) -> typecheck (23 s) -> change-proof (6 s) -> lint (4 s) -> build (58 s) -> storybook (9 s) -> supabase setup/start/reset (105 s) -> test (219 s, bottlenecked by @sumdoor/tooling 205 s) -> duplicate pgTAP + checks (6 s) -> teardown (2 s)`.
- **`production.yml` critical path (748 s p50 on fresh-gates deploy):** `changes (9 s) -> gates (466 s; misses in-flight check.yml on main and re-runs the entire check job) -> [migrate (45 s) when migrations change] -> deploy-trigger (119 s) -> deploy-api (66 s) -> deploy-dashboard (68 s; parallel with deploy-docs 53 s and deploy-website 50 s) -> probe (10 s)`.
- In addition, `production.yml` lists `packages/!(supabase)/**` on every deploy target, so changes to `packages/db` or `packages/ledger` redeploy `website` and `docs` even though neither app depends on them.

## 7. Cache hit rates

Measured across the last 20 non-cancelled `ubuntu-latest` PR runs and last 10 `main` runs:

| Cache | Configured? | Hit rate | Notes |
|---|---|---|---|
| `oven-sh/setup-bun` binary (`bun-<hash>`, ~34 MB) | Yes (built-in) | 100.0% (60/60 PR, 30/30 `main`) | Invoked 3 times per run (initial setup, overwritten by `supabase/setup-cli`'s Bun 1.3.10, restored again) |
| `node_modules` and `~/.bun/install/cache` | No | 0% | Fresh `bun install` every job (8 s each) |
| Turborepo cache (`.turbo` / remote cache) | No | 0% | `TURBO_TOKEN` and `TURBO_TEAM` unset; no `.turbo` cache |
| Next.js build cache (`.next/cache`) | No | 0% | Full cold compile of 3 Next apps every run (58 s) |
| Storybook cache | No | 0% | Full rebuild every run (9 s) |
| Supabase Docker images (`postgres`, `realtime`, `storage-api`, `gotrue`) | No | 0% | Re-pulled on every run (44–92 s) |

## 8. Target budgets and measured floors

| Stage | Baseline p50 / p95 (`ubuntu-latest`) | Target budget | Notes and measured floors |
|---|---:|---:|---|
| PR result (code change, full DB path) | 462 s / 606 s | p50 <= 120 s, p95 <= 180 s | Floor governed by Supabase Postgres boot (~45–60 s with image cache) plus DB test shard (~40–50 s) |
| PR result (non-DB / affected path) | 462 s / 606 s | p50 <= 60 s, p95 <= 120 s | Skips Supabase jobs when DB-affecting files are untouched |
| Waiting for a runner | 2.0 s / 3.0 s | <= 5 s | Already meets strict budget on `ubuntu-latest` |
| Non-DB job setup | 13 s / 16 s | <= 15 s | Target <= 10 s with blobless checkout and `node_modules` cache |
| DB job setup (Supabase boot + reset) | 105 s / 122 s | <= 70 s | Measured floor: Postgres container init + schema replay (~35–50 s) plus image restore |
| Lint | 4.0 s / 6.0 s | <= 2 s | Single root `biome check --error-on-warnings .` runs in < 1 s (0.18 s locally) |
| Format | included in lint | <= 1 s | Enforced by Biome |
| Typecheck | 23.0 s / 30.0 s | <= 15 s (warm <= 5 s) | TypeScript 7.0.2 with Turbo cache |
| Test shard | 219 s / 261 s (unsharded) | <= 60 s per shard | Floor: `transactions.timing.test.ts` 50k-row fixture = 32 s single test |
| Local hook | not installed | <= 9 s | Staged Biome format + lint on pre-commit; changed-file checks on pre-push |
