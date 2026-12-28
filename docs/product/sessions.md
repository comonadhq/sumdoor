# Sessions — how to run one block session end to end

**What:** the operating procedure for a session: start from the canonical prompt, stand up a worktree and a stack lane, do the work in the fixed step order with `bun run session` checkpoints, open one PR, hand off so any agent can resume. **Why:** the programme has 37 blocks in six waves (W0–W5), plus B35 after M6. Short-lived agents run 2–16 sessions per block on three lanes against one merge queue. A session that starts wrong (no `node_modules`, the wrong stack, a `Closes` in the PR body, no screenshots) costs the lane a day, and a session that dies mid-way without checkpoints costs the whole session (`D65`). **How:** follow the numbered sections in order; each has the exact command or the file to open. The block brief (`docs/product/blocks/B<nn>.md`) is the product input a session needs; [`programme.md`](./programme.md) §5 is where it reports back, through a pending fragment.

Prerequisites once per machine: bun at the version pinned in the root `package.json` (`packageManager`; the Playwright hang in [`../../AGENTS.md`](../../AGENTS.md) §9 is version-bound), the Supabase CLI, Docker, the portless aliases from [`../RUNBOOK.md`](../RUNBOOK.md) §local (`D63`), `gh` authenticated as `vahaah`, a Trigger.dev personal access token only on the default worktree.

## 0. The prompt that starts a session

A session is started by naming the block and the session, nothing else. The brief is the spec; a prompt that re-states the work has already diverged from it. Copy one of these.

**Implement** (a block session):

```
Implement B07/S2 from docs/product/blocks/B07.md.

Read AGENTS.md, then that brief, then the ADRs and the context doc it cites, then
docs/product/sessions.md for the procedure. The brief is the spec: build exactly the
session named above, in its step order, checkpointing every step with
`bun run session checkpoint "<step>"`, hand off with `bun run session handoff` (session
log row committed and pushed), run pr-review-hardening to a clean stop on that head (two
iterations, then a targeted re-check if blocking findings remain), then squash it yourself
with `tooling/merge/safe-merge.sh <pr>` (REVIEW.md §6, DZ-87, DZ-95).
Do not start the next session, and do not touch another lane's files without saying so
first.

If the brief does not answer something you need, stop and ask rather than guessing — a
gap in the brief is a defect in the brief, and the answer belongs there before the code.
```

**Resume** (`D65`; a session that died, or a hand-over between runtimes):

```
Resume B07/S2: run `bun run session resume B07/S2`, read the brief's session log and the
branch, continue from the first unticked step; never redo a ticked step.
```

**Spine PR** (a shared-file change after W0 — [`programme.md`](./programme.md) §3 rule 6):

```
Spine S0 <slug>: <one sentence naming the shared file and the change>. Branch
alex/s0-<slug> on stack lane ops, PR title `S0 — …`, at most one day, merged before the
lane PR that needs it. Change nothing outside the named files.
```

**Board session** (the owner or one agent, daily from W1):

```
Board: run `bun run registers:fold` (dry run) then `--write`; allocate the next id blocks
in docs/product/pending/README.md; walk programme.md §5 and each brief's At-a-glance
against `git log origin/main`; run `bun run forecast` and write programme.md §4's Forecast
column and each open ticket's need-by date; if programme §1's tolerance is breached on two
consecutive forecasts, pull the next DZ-83 lever or open a `decision` issue; expand every
stub whose wave's Window (programme §2) starts within 10 working days to the full B01 shape,
folding in its open `hidden-work` issues, and create its session issues; close merged session
issues and open the next; decide every open PR labelled `hardening-blocked` (fix the brief,
split the session, or close the PR with its reason; REVIEW.md §6); open one PR titled
`S0 — Board <date>: …`, reviewed on the path that REVIEW.md §0 gives for its changed
files (REVIEW.md §6, DZ-95).
```

**W0 bootstrap** (B01–B06). The prompts above assume issues, a session CLI, lane stacks and a merge script that W0 itself builds. Until each exists on `main`, a W0 session follows this table instead:

| Missing until | Rule in the meantime |
|---|---|
| Session issues — charting step 3 | before B01/S1 the charting session creates one issue per W0 session, titled `B01/S1 — <the brief's ### S1 heading>` … `B06/S6 — …`, in milestone `B<nn>` with GitHub label `block:B<nn>`, and writes the numbers into each W0 brief's At a glance *Issues* cell. Issues for B07 onwards are created by the board when it expands a stub (§1) |
| `bun run session` — B03/S4 | claim, checkpoint and hand off by hand in the CLI's shape, per the brief's *Sessions* header: assignee + `started by <runtime> <session-url> on lane <x> at <ts>, branch <name>` comment + pushed branch; `wip(B<nn>/S<n>): step <k> — <step>` commits with the `Claude-Session:` trailer, ticking the step's box in the same commit; draft PR at the first checkpoint; `## Hand-off` comment and the §8 row |
| `stack:new` and `lanes.ts` — B04/S5 | one W0 session at a time owns the default stack (54820–54828, apps 3500–3503) and runs `bun dev`; its claim comment says `on lane default`; a concurrent W0 session works only on code that needs no running stack, or waits; nobody resets the default stack while another claim names it. B05/S1 and B06/S1 depend on B04/S5, so from them on every W0 session has its own lane stack |
| `safe-merge.sh` and `merge-queue.sh` — B03/S5 | after a clean stop (DZ-87, DZ-95: two `pr-review-hardening` iterations, then a targeted re-check if blocking findings remain; for a docs PR, `docs:check`, one review and a targeted re-check) the session squashes its own PR on the merge conditions of [`../../REVIEW.md`](../../REVIEW.md) §6 — the clean stop and the exact-tree rule among them, defined there and nowhere else — checking each by hand, because the script does not exist yet; then `gh pr merge <n> --squash --match-head-commit <head-sha> --subject "<pr-title> (#<n>)" --body-file <squash-body>` with the Sumdoor-only squash body of `REVIEW.md` §6 (ADR 0025 D4), never `--admin`; branches take their base's or parent's changes by merging it in, never by a rebase or force-push (`REVIEW.md` §6); no hosted `migrate` exists before B04/S4, so W0 migrations reach only local and CI databases until then |
| `bun run registers:fold` — B03/S5 | the board folds by hand, the way [`pending/README.md`](./pending/README.md) describes the tool: each fragment's §5 status line replaces its block's Status cell; each `DS` row moves unchanged into `decision-log.md` §6 in id order; the fragments are deleted |

**W0 session** (B01–B06, while any row above still applies):

```
Implement B02/S3 from docs/product/blocks/B02.md (W0 bootstrap).

Read AGENTS.md, then that brief, then docs/product/sessions.md §0 "W0 bootstrap". Claim,
checkpoint and hand off by hand per the brief's Sessions header — `bun run session` and
`stack:new` may not exist yet; use the default stack only if your claim names it. Build exactly
that session in its step order, hand off (session log row committed and pushed), run
pr-review-hardening to a clean stop on that head, then squash it yourself by the W0
bootstrap merge row above (REVIEW.md §6, DZ-87, DZ-95).
```

## 1. Pick the brief

1. Open [`programme.md`](./programme.md) §5. A block is startable when every name in its *Depends on* column is `merged` (blocks) or closed (tickets) and its brief is expanded (item 2) — a `B<nn>/S<m> before S<k>`, `B<nn> for S<k>` or `T<n> for S<k>` item gates only that session. A wave's Window is a forecast, not a gate (DZ-83). Before M0, a W1 session starts only in the `ops` slot, once B03 and B04 have merged, never ahead of a W0 session and never as a fourth session (programme §2).
2. Open `docs/product/blocks/B<nn>.md`. Read *At a glance*, *Goal*, *Contracts to honour*, the session you are taking (`### S<n>`) and *Open questions*. **A session never starts on a stub** — a brief without *Contracts* and without Scope / Files / Gate / Hand-off and checkbox steps under its `### S<n>`: the board expands it first, at least 5 working days before its wave's Window starts (programme §2; B03/S1's brief-shape leg reds a stub inside that window), because `session checkpoint` ticks steps by their exact text and `session resume` reads them.
3. The session is the next unticked `S<n>` in the brief. Never take two sessions in one PR.
4. Check the session's GitHub issue (`B07/S2 — …`, milestone `B07`): unassigned and without a `started by` comment, or stale (§3). Open questions in [`decision-log.md`](./decision-log.md) are implemented with their recorded interim default, never re-opened inside a session. Read the open issues labelled `block:B<nn>` with `defect` or `hidden-work` too: they hold what earlier sessions handed to this block (programme §7).

## 2. Worktree and stack lane

One worktree per lane; a session reuses its lane's worktree. The lane's stack key is `a`, `b`, `c` or `ops` (`tooling/stack/lanes.ts`); the Supabase and app ports it owns are in [`programme.md`](./programme.md) §3 rule 7 and `RUNBOOK.md` §local.

```sh
cd ~/Projects/sumdoor
git fetch origin
bun run session start B07/S2          # claims the issue, creates + pushes alex/b07-s2-<slug>, prints the worktree path
cd ../sumdoor-a                           # the lane's worktree (session start creates it on first use)
bun install                            # a worktree WITHOUT node_modules typechecks against main — known trap
bun run stack:new a                    # renders this lane's Supabase config + .env from .env.example, starts,
                                       # migrates, seeds; prints the port map. Nothing else to run.
bun dev                                # web, app, api, docs on this lane's ports (3510–3513 for `a`)
```

| Key | App ports | Supabase base | Origin | Trigger worker |
|---|---|---|---|---|
| default | 3500–3503 | 54820 | `https://app.sumdoor.localhost` (portless) | the only one (`trigger dev`) |
| `a` · `b` · `c` | 3510–3513 · 3520–3523 · 3530–3533 | 56720 · 56820 · 56920 | `http://localhost:<port>` | none — jobs run inline |
| `ops` | 3540–3543 | 57020 | `http://localhost:<port>` | none |

`stack:new` refuses any base in `FORBIDDEN_BASES` (the bases used by other local projects on the owner's machine) and any overlap with another lane. A worktree with a hand-made `.env` is refused by the e2e harness, not defaulted onto the shared stack. The committed `packages/supabase/supabase/config.toml` is the default stack's and is never touched, so a lane PR carries no config diff. Never pass the lane's database URL to a subagent — give it a probe URL.

## 3. The session CLI (`tooling/session.ts`, `D65`)

State lives in GitHub and git, never in a transcript or a scratchpad. The CLI works for Claude Code and Codex alike.

| Command | What it does | Writes where |
|---|---|---|
| `bun run session start B07/S2` | claim: assigns the issue and comments `started by <runtime> <session-url> on lane <x> at <ts>, branch <name>`; creates the branch from `origin/main` and **pushes it at claim**; prints the brief's step checklist | issue (assignee, comment) · remote branch |
| `bun run session checkpoint "<step>"` | commits `wip(B07/S2): step 3 — service` with the mandated `Claude-Session: <url>` trailer, pushes, ticks the step's checkbox in the brief's `### S2`, comments the step on the issue; the **first** checkpoint opens the draft PR from the template (§5) so CI, threads and screenshots accumulate on it | branch commits · brief checkbox · issue comment · draft PR |
| `bun run session handoff` | appends the 5-line session log row (§8) to the brief, writes the pending fragment if missing (§7), pushes, posts a `## Hand-off` comment on the PR and the issue — the `handoff` skill's output is pasted there, never only to the OS temp dir — and marks the PR ready when §7 is ticked | brief · fragment · PR + issue comments · PR state |
| `bun run session resume B07/S2` | reads the issue's comments, the branch's commits, the ticked steps, the `check` status, unresolved review threads and the Screenshots comment; prints a resume brief and the next unticked step | nothing |
| `bun run session stale` | lists claims with no commit or comment in > 24h; `--take B07/S2` re-claims with a comment naming the previous claimant | issue (assignee, comment) |

A non-draft PR must carry ≥ 1 checkpoint comment and a session log row — gate `session-log` in `check.yml` and `safe-merge.sh` (B03).

## 4. Step order inside a session

Always migration → vocabulary → service → door → activity → job → UI → seed → tests → screenshots → persona review → docs; one checkpoint per step, pushed after every commit. Skip a step only when the brief says the session has none of it.

| Step | What | Skill / command |
|---|---|---|
| 1 Migration | Declarative file in the owning context's band (`packages/supabase/supabase/schemas/NN_*.sql`, `D22`, [`programme.md`](./programme.md) §3 rule 3); money as `amount_minor bigint` + `currency` (ADR 0003); every column of every `public` and `private` table carries a non-empty `comment on column … is '<purpose>'` whose text is the purpose the brief's contract row states, and a field without one is not collected (D68; B02's `purpose.test.sql` fails otherwise), and the table comment ends with its JSON retention clause (`retention: {…}`, DZ-81; B02's `retention.test.sql` fails otherwise); `space_id` on every tenant table; FORCE RLS, anon revokes, explicit grants per role (`authenticated`, `sumdoor_service`, `sumdoor_jobs` — never `sumdoor_api`, which holds nothing itself, DS-72) and an `EXECUTE` grant stated on every function outside `util`, which otherwise no runtime role may call (DS-73), policies via `private.space_ids_for_user()`; `private.*` with no `authenticated` grant (ADR 0009); pgTAP persona matrix; migration at the lane's minute decade with `-- stack lane: <key>` | `new-table-with-grants` then `db-migration` (the migration is written by hand from `schemas/`: on the pinned Supabase CLI (2.117.0, pg-delta on) `db diff` never reads `schemas/`, emits no row such as a bucket, and is not faithful for roles and schema grants — AGENTS.md §9) |
| 2 Vocabulary | New enum values in `packages/db/src/vocabularies.ts` (your lane's append-only section); the derived Drizzle schema regenerated; `bun run schema:drift` green | part of `new-table-with-grants` |
| 3 Service | Pure logic first in `packages/<context>` (goldens where the brief names them), then `apps/api/src/services/<context>/` — transaction, audit activity after commit, `locked_fields` respected; `tooling/boundaries.test.ts` enforces the layering | — |
| 4 Door | Router procedure with `.meta({ rest, mcp, scope })` → REST `/v1` + OpenAPI 3.1 + MCP descriptor + CLI command from one definition (ADR 0006); scope added to `SCOPES`; destructive doors take a confirm token; `tooling/parity/doors.ts` clean; OpenAPI + tool-inventory snapshots regenerated — or a portal-only row with its reason; effect sentences and notice copy come from the owning context's catalogue keys (ADR 0023 D3) | `add-capability-all-doors` |
| 5 Activity | Registry row in the notify or audit band, `undo` payload for destructive commands; a notify-band type's row in `NOTIFICATION_DEFINITIONS` with the DZ-76 fields (priority, class, email/push default, combine rule, `copyKey`, `entityScope`, digest slot, `stillRelevant` where the notice can go stale); copy keys for the generic notice layout, and a `full`-mode detail block only when the email cell is not `never`; subject test green; row in [`domain/events.md`](./domain/events.md); emission after commit | `new-activity-type` |
| 6 Job | Task id + zod payload in `packages/jobs`, thin `schemaTask` wrapper in `apps/jobs`, handler body in the service; payload, output, tags, metadata and logs carry IDs only, because Trigger.dev Cloud stores run data in AWS `us-east-1` (D66); `triggerAfterCommit` with inline fallback; `gatedCron` for schedules; `sync_runs` + Broadcast-from-DB for status (ADR 0005) | `trigger-tasks` for SDK questions |
| 7 UI | Route under `apps/dashboard/src/app/[locale]/(app)/(sidebar)/<route>/`; nuqs for URL state; server prefetch + `HydrateClient`; primitives and tokens from `packages/ui` only (no raw palette); amounts in Geist Mono tabular figures; status = word + colour; logos as plain `<img loading="lazy" referrerpolicy="origin">`; copy added as keys in the lane's namespace file of `packages/i18n` (en-GB source, ICU, one key per whole sentence; ADR 0023) with glossary terms, and once a copy locale is released, `bun run i18n:draft --changed` for the keys added or reworded (ADR 0023 D6) | `design-system-check` |
| 8 Seed | Lane fragment under `packages/supabase/supabase/seed/`, idempotent twice; re-seed the lane stack | `seed-and-reset` |
| 9 Tests | pgTAP, package goldens, Playwright journey tagged `@lane:<x>` on the lane stack, `evalite` where tool selection or extraction changed; run your lane's tag locally — CI runs the full suite on ready | `bun run test`; `bunx playwright test --grep @lane:<x>` |
| 10 Screenshots | `bun run shots --routes <routes>` → light + dark × desktop 1440 + mobile 390 into `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png` (≤ 300 KB), committed on the branch; CI's `screenshots` job uploads them and upserts the `## Screenshots` PR comment (`D64`) | `bun run shots` |
| 11 Persona review | Walk the screens and the same reads on REST, MCP and CLI as owner / other user / scoped token / Platform Admin / `sumdoor_jobs` (where a job touches the table); a denied read never names the resource; ALLOW/DENY pairs attached the way screenshots are | `persona-review` |
| 12 Docs | ADR stamp or `Landed:` line, brief session log (§8), pending fragment (§7), RUNBOOK/DEPLOYMENT section where an env or command changed, `AGENTS.md` only when a trap was measured | `adr-new` |

Gates before hand-off, from the repo root, in this order (never chain them with `&&` — `tooling/gates.ts` runs them one by one):

```sh
bun fmt                                          # writes (bunfig.toml); commit format fixes only inside your own files
bun run lint                                     # bun fmt --check + oxlint --deny-warnings . (.oxlintrc.json)
bun run typecheck
bun run test ; bun run seed                      # standing rule: a test run is followed by a re-seed (`;`, never `&&`)
bun run build
(cd apps/dashboard && bunx playwright test --grep @lane:<x>)
bun run shots --routes <touched routes>          # UI sessions; otherwise the `no-ui-change` label
bun run docs:check
```

## 5. PR conventions (`D55`)

The three standing rules, word for word as in `AGENTS.md` §6, `REVIEW.md` §0 and `.github/PULL_REQUEST_TEMPLATE.md`; the table below details them.

- **PR conventions (`D55`).** Branch `alex/b<nn>-s<n>-<slug>` (spine: `alex/s0-<slug>`); title `B07/S2 — <what becomes true>` (spine: `S0 — …`); body first line a plain `Part of #<issue>`, never `Closes` / `Fixes` / `Resolves` (`tooling/merge/safe-merge.sh` refuses closing keywords); body sections Gate · Screens · Doors · Hand-off (`.github/PULL_REQUEST_TEMPLATE.md`); one session per PR; draft first, marked ready only when the hand-off checklist is ticked; squash only through `safe-merge.sh` on a green `check` of the exact tree with every thread resolved (until B03/S5 lands it, the W0 bootstrap in `docs/product/sessions.md` §0); batches through `tooling/merge/merge-queue.sh`.
- **Screenshots (`D64`).** `bun run shots --routes <routes>` captures light + dark × desktop 1440 + mobile 390 of every touched route on the lane stack with seeded synthetic data into `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png` (≤ 300 KB each), committed on the PR branch; CI's `screenshots` job renders them as an artefact and `screenshots-publish` (definition from `main`, so PR code never holds the bucket key) uploads them to the public bucket `pr-screenshots/<pr>/<sha>/…` and upserts one `## Screenshots` comment with a before (`main`) / after grid; gate `pr-screenshots` (`check.yml` leg and `safe-merge.sh` refusal) refuses a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` without ≥ 1 changed screenshot and that comment, unless it carries the GitHub label `no-ui-change` and a `no-ui-change: <reason>` line in the body; the body's `## Screens` section lists the routes shot.
- **Session lifecycle (`D65`).** State lives in GitHub and git, never in a transcript or a scratchpad. `bun run session start B<nn>/S<n>` claims the issue (assignee + comment `started by <runtime> <session-url> on lane <x> at <ts>, branch <name>`) and creates **and pushes** the branch; `bun run session checkpoint "<step>"` commits `wip(B<nn>/S<n>): step <k> — <step>` with the `Claude-Session:` trailer, pushes, ticks that step's box in the brief's `### S<n>` and comments on the issue — the first checkpoint opens the draft PR; `bun run session handoff` appends the five-line session-log row to the brief and posts `## Hand-off` on the PR and the issue; `bun run session resume B<nn>/S<n>` prints the claim, ticked steps, last commit, `check` status, open threads and the next unticked step — never redo a ticked step; `bun run session stale` allows takeover, with a comment, of a claim with no commit or comment for > 24 h; gate `session-log` refuses a non-draft PR without ≥ 1 checkpoint comment and the log row.

| Convention | Rule |
|---|---|
| Branch | `alex/b<nn>-s<n>-<slug>` (spine: `alex/s0-<slug>`), created and pushed by `session start` |
| Title | `B07/S2 — <what becomes true>` (spine: `S0 — …`) |
| Body | the template `.github/PULL_REQUEST_TEMPLATE.md`: first line a plain `Part of #<issue>` (the session issue; **never** `Closes`, `Fixes`, `Resolves` — `safe-merge.sh` refuses closing keywords; the board closes the issue after the fold); then **Gate** (the brief's gate lines this session proves, with results), **Screens** (routes shot, persona pairs; or the `no-ui-change` reason), **Doors** (new procedures with REST path, MCP tool, CLI command and scope, or the portal-only reason), **Hand-off** (what the next session needs, what stays stubbed, the fragment path) |
| Size | one session; a PR that grows past ≈ 1 day is split, never squeezed |
| Commits | `wip(B07/S2): step n — <step>` per checkpoint, each with the `Claude-Session:` trailer; a final `feat\|fix\|docs\|chore\|test(B07/S2): …` is optional, because `REVIEW.md` §6 sets the squash title |
| Draft first | the first checkpoint opens the PR as a draft; CI runs `check-draft` (lane-narrowed e2e); marked ready only when §7 is ticked, every thread is resolved and no bot finding is newer than the last push; ready runs the full `check` |
| Screenshots gate (`D64`) | a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` must add or change ≥ 1 screenshot and carry the `## Screenshots` comment, or carry the GitHub label `no-ui-change` with a one-line reason in the body |
| Merge | squash via `tooling/merge/safe-merge.sh <pr>` on the merge conditions of [`../../REVIEW.md`](../../REVIEW.md) §6 — a clean stop (a `pr-review-hardening` stop, or the targeted re-check of DZ-95) that covers the head, the exact-tree rule, resolved threads, the session-log and screenshots gates — each defined there and nowhere else; batches through `tooling/merge/merge-queue.sh`, critical path first |
| Migrations | re-stamped after each merge of `main`, inside the lane's minute decade; applied to hosted only by `production.yml`'s `migrate` job, ahead of every deploy and additive-only (`D22`, `DEPLOYMENT.md` §3–§4) |
| Sumdoor only | code, comments, docs, file names and commit messages describe Sumdoor only: no other codebase named, no path into one, no origin or attribution header on a file (D72), held by the `never-name` leg (`tooling/never-name.sha256`, ADR 0001 D2), which skips the agent tooling paths of ADR 0025 D1; review holds the rest of ADR 0025 D1 (`REVIEW.md` §4.6); a new dependency's licence passes the `licenses` leg (D71) and nothing listed in `tooling/never-build.txt` returns (ADR 0002) |
| Registers | the block's §5 status line and any new `DS-n` row go to `docs/product/pending/<branch-slug>.md` ([`pending/README.md`](./pending/README.md)); never a direct edit of `programme.md` §5 Status or `decision-log.md` |

## 6. Review kinds (`D52` as amended by `DZ-87` and `DZ-95`)

The owner does not review PRs (DZ-87). A docs PR changes only Markdown documents under `docs/` or at the root of the repository, `.astack/proof.json` or files under `formal/`. Every other PR is a product PR, for example a PR that changes code, tests, configuration, CI or tooling. `pr-review-hardening` reviews a product PR for two iterations. The review-pr agents apply the kind's checklist in [`../../REVIEW.md`](../../REVIEW.md), and the session fixes each blocking finding in its own commit. If blocking findings remain after iteration 2, the Session fixes each Important finding in its own commit and one independent reviewer re-checks only those fixes; a Critical finding still blocks, and a non-Critical finding that recurs after its fix becomes a ticket (DZ-95). A docs PR gets `docs:check` and one independent review, then a targeted re-check of the fixes, and no full hardening run. The PR merges only after a clean stop plus the kind's own gates (`REVIEW.md` §6). A PR of any kind that changes a gate or a state machine in product code also carries change proof, which the `change-proof` step of `check.yml` runs (`REVIEW.md` §6, ADR 0027 D3). Greptile, once installed (T7), adds a bot review whose threads are resolved before merge. The kind decides what the reviewer opens first and what the merge also needs.

| PR kind | Opens first | Merge also needs |
|---|---|---|
| Schema / RLS / grants / `private.*` | the `NN_*.sql` file, the pgTAP matrix, `bun run schema:drift` green | `supabase test db` green on a freshly reset stack |
| Door / scope / OAuth / MCP descriptor | `SCOPES` diff, `.meta` block, OpenAPI + tool-inventory snapshot diff, confirm-token path | parity clean |
| Money / `packages/ledger` / `finance-math` / matching / recurring kernels | the goldens, then the function; the reviewer re-derives one number by hand | goldens green |
| Billing (`services/access/billing`, `/webhook/stripe`, `90_billing.sql`; label `kind:billing`, DZ-79) | the `plan-writers` leg, the webhook idempotency test, `price-lock.test.ts`, the consumer-notice copy | those three legs green |
| Jobs (`apps/jobs`, crons) | idempotency key, IDs-only payload, inline fallback, `gatedCron`, `concurrencyLimit` | one dry-run log attached |
| UI | `persona-review`, the `## Screenshots` comment, the nuqs module, the page | `design-system-check` + screenshots gate |
| Docs / ADR | `docs:check`, ADR header + `Dn` numbering, index row | green `docs:check`, and the review path that REVIEW.md §0 gives for its changed files (DZ-95) |

The full checklists per kind are in [`../../REVIEW.md`](../../REVIEW.md).

## 7. Hand-off checklist

Tick every line in the PR's *Hand-off* section before `session handoff` marks it ready.

- [ ] Gates in §4 green locally; `bun run lint` is green (`bun fmt --check` and `oxlint --deny-warnings .`).
- [ ] Every new table: `space_id`, FORCE RLS, anon revokes, explicit grants, pgTAP persona matrix, a table comment ending with its retention clause (DZ-81); `private.*` with no `authenticated` grant; money in minor units.
- [ ] Every new procedure on all four doors or on the portal-only list with a reason; OpenAPI + tool-inventory snapshots regenerated; `tooling/parity/doors.ts` clean.
- [ ] Every mutation emits ≥ 1 audit-band activity after commit; destructive doors take a confirm token; the event is in [`domain/events.md`](./domain/events.md).
- [ ] No forbidden alias in copy or identifiers ([`glossary.md`](./glossary.md)); copy from catalogue keys, en-GB source (ADR 0023).
- [ ] Every new stored field has a documented purpose (D68) — every new column a non-empty purpose comment (`purpose.test.sql`); nothing in the diff names or cites another codebase (D72; `never-name` green). The one exception is ADR 0025 D1: the files under its agent tooling paths can name the agent plugins and hold their MIT notices.
- [ ] Seed fragment idempotent twice; lane stack re-seeded.
- [ ] Screenshots (`D64`): `bun run shots` run for every touched route, PNGs committed, `## Screenshots` comment present — or the `no-ui-change` label with its reason.
- [ ] Persona review done (owner / other user / scoped token / Platform Admin / `sumdoor_jobs` where a job touches the table) with ALLOW/DENY pairs attached.
- [ ] Every step in the brief's `### S<n>` ticked by a checkpoint; the session log row appended (§8).
- [ ] Pending fragment written: `docs/product/pending/<branch-slug>.md` with the block's §5 status line and any `DS-n` rows from your stack lane's id block; `bun run docs:check` green after the last merge of `main`.
- [ ] ADR ledger: every Proposed ADR whose Lands column names your block carries a `- **Landed:** in part · B<nn> — …` or `none yet · B<nn> — …` line.
- [ ] Stubs named: `// TODO(B<nn>/S<m>)` in code and a `hidden-work` issue where the next session will not otherwise find it.
- [ ] `## Hand-off` comment posted on the PR and the issue (what the next session needs, what stays stubbed).

## 8. Session log row

Append to the brief's `## Session log`, newest last; `session handoff` scaffolds it.

```
### S2 — 2026-11-03 · PR #41 · merged 2026-11-04
- Done: transactions/accounts/search queries in minor units on all four doors; pgTAP ×6; P7 goldens green.
- Not done / stubbed: the inbox match scorer (B19/S5); bulk update door (B09/S3).
- Found: the fts trigger on transactions was missing from `schemas/` (added); hidden-work #58.
- Decisions taken: `effective_date` is a generated column, never written (DS-7, fragment); none for the owner.
- Next session starts with: S3 accounts sheet; seed has 12 months for the owner's GBP current account.
```

Five lines is the norm; a session that needs more has found an ADR-worthy decision — write it with `adr-new` instead.

## 9. Release checklist (replaces the wave exit)

There is no integration day. A release is a merge batch that reaches production through `production.yml`; the milestone demo is its last step. Run at every milestone in [`programme.md`](./programme.md) §4 and at every batch that carries a migration. The pipeline is [`../DEPLOYMENT.md`](../DEPLOYMENT.md) §3 and the probe list §7.

1. **Batch**: `merge-queue.sh` with the ready PRs, critical path first; `main`'s own `check` read before the next PR merges.
2. **Migrate**: the `migrate` job (`supabase db push --db-url <session pooler>` then `supabase migration list` read-back equal to the repo; `safe-merge.sh` already ran it before each migration PR's squash) gates `deploy-trigger` → `deploy-api` → `deploy-dashboard` / `deploy-website` / `deploy-docs`; a preview migrates only its own branch.
3. **Deploy**: Fly `sumdoor-api` (no `release_command`), Vercel prebuilt for dashboard/website/docs, Trigger `apps/jobs`; health probes `/health`, `/health/ready`, `/health/dependencies`.
4. **Post-deploy curl checklist**: `GET /v1/profile` with a `sumdoor_pat_` key, MCP `tools/list` through the Claude.ai connector, `sumdoor auth login`, one Broadcast round-trip, Trigger `prod` showing `fx.daily` since 17:30 CET with `max(fx_rates.date)` = the last ECB business day (`DEPLOYMENT.md` §7).
5. **Demo**: the milestone's demo sentence performed on production with the owner's own data; screenshots light + dark posted on the map issue as an `M<n> demonstrated` comment.
6. **Docs**: §4's row marked demonstrated with the date; §5 rows and each brief's At-a-glance walked against `git log origin/main`; ADR stamps (`Proposed` → `Accepted · B<nn>`) or `Landed:` ledgers; the map issue's `Decisions so far` updated; project memory refreshed; `bun run forecast` re-run, with its P50 · P85 posted in the `M<n> demonstrated` comment.
7. **Clock**: the Salt Edge Test / go-live dates re-checked against §1 of the programme; `test_status_expiring` notice state recorded; the `saltedge.test_access` record exists only between Salt Edge's written confirmation and the end of Test access or the Live cut-over, its `confirmation_ref` matches the RUNBOOK §saltedge note, and its `countries` lists only markets that note covers (DZ-84); from grant + 15 days (T11 filed complete) and from grant + 45 days (SPA agreed, Live review submitted or passed, B32/S1 scheduled by the gate), the readiness result is recorded on T3 (#127). The first miss triggers the written extension request, by grant + 60 days at the latest. At M5, the Test-expiry drill (RUNBOOK §saltedge) runs here (DZ-82).
8. **Notices**: `bun tooling/licenses.ts --check` green on the release tree (no refused licence, `NOTICE.md` §2.2 current); `NOTICE.md` §2.1 and §2.3 re-read against what the release ships, each row's "Confirmed at" block merged. Where shipped bundles carry the full licence texts is an open question of ADR 0001 (default: `licenses.ts --texts` renders `third-party-notices.txt` for each Next app, served from its `public/`), decided before B34/S1.

## 10. Traps

Read [`../../AGENTS.md`](../../AGENTS.md) §9 (traps) before your first session; a trap is added there only when it was measured, with the symptom and the rule, never from memory.
