---
name: pr-review-hardening
description: Run a proof-carrying Bun/Biome TypeScript PR review loop against a base branch, fixing Critical/Important findings until deterministic gates are green.
---

# PR Review Hardening Protocol — Bun/Biome TypeScript Review Loop

Use this protocol for Bun/Biome repositories when asked to run a PR review loop until the PR has no blocking reviewer findings and all deterministic gates are green.

Default base branch: `main`.
If the caller supplies another base branch, use that branch. For a stacked PR, the base branch is the PR's own base (`gh pr view <n> --json baseRefName`).
Reviewer: the `pr-review-toolkit` review agents over `git diff <base-branch>...HEAD` (Nech rules → Reviewer). `/pr-review-toolkit:review-pr` itself takes review aspects (`all`, `code`, `tests`, …), not a branch: it scopes itself from `git status`, `git diff --name-only` and `gh pr view`, and its agents read `git diff` by default. The commit protocol leaves the working tree clean at the start of every iteration, so the base branch is never passed to that command, and the protocol names the diff itself.

## Nech rules (DZ-87)

Every Nech PR runs this protocol before it merges, and the owner does not review PRs (DZ-87 amends D52):

- **At least two iterations.** A PR is clean only when an iteration's reviewer reports zero blocking findings and its deterministic gate is green, and at least two iterations have run. Iteration 2 runs even when iteration 1 ends clean, because a fresh reviewer pass over the fixed tree is what proves it.
- **Reviewer.** Run the review agents of `/pr-review-toolkit:review-pr all` directly and in parallel — `pr-review-toolkit:code-reviewer`, `pr-review-toolkit:silent-failure-hunter`, `pr-review-toolkit:pr-test-analyzer`, `pr-review-toolkit:comment-analyzer` and `pr-review-toolkit:type-design-analyzer` — each told to review `git diff <base-branch>...HEAD`, and aggregate their output in `review-pr`'s Critical / Important / Suggestions form. The protocol launches them itself because the command takes review aspects, not a base branch, and scopes itself from the working tree, which is clean when an iteration starts. `pr-review-toolkit:code-simplifier`, which `all` runs after a passing review, is left out: it edits code, and the scope fence forbids that.
- **Nech's own checks are blocking findings too.** `REVIEW.md` (the checklist for the PR's kind) and `AGENTS.md` §6 standing rules: a concrete violation the reviewer misses is still a finding.
- **What blocks (measured on PR #236, whose first run did not converge in five iterations).** A finding is blocking only when it names a concrete failure the PR introduces: a deterministic gate that fails or would fail, a contract or ADR the code breaks, a missing test for behaviour the PR adds, a security or correctness defect with an input that triggers it, or a doc sentence that states something false about the code. Wording preferences, completeness wishes, docs that are true but could say more, and refactors are suggestions, and a suggestion never blocks — the fixer never promotes one. A reviewer severity is a claim; the fixer reproduces it before it counts.
- **The ledger carries across runs.** A rerun of the protocol on the same PR starts from the previous runs' ledger: a finding already fixed or marked advisory there is not raised again unless the code it names has changed since.
- **Test adequacy (measured on PR #238).** A contract clause is covered when at least one planted control fails if the clause's implementing code is removed, and the PR's coverage matrix records which control that is. A further input for a clause that is already covered — another file extension, another casing, another regex character — is a suggestion, unless the code under review actually special-cases that input, which makes it a correctness finding with a triggering input. A missing test blocks only when a clause has no covering control at all.
- **Coverage before hardening.** For a PR whose substance is gates, parsers or SQL policies, run one contract-coverage pass first: a clause → control matrix over the ADRs and the brief, a planted control for every uncovered clause, and each control mutation-checked (remove the implementing line, see it go red). Hardening then starts from that matrix.
- **Review-bot threads are a merge condition, not a finding count.** A bot (for example the Codex connector, which reviews every push) opens threads after each push. Each thread is answered — fixed and resolved, or refuted with the reproduction and resolved — before merge (REVIEW.md §6). A thread whose claim is confirmed is a finding like any other. One that only re-raises a ledger item does not make the iteration unclean.
- **Pushing.** Fix commits are pushed to the PR's own branch (D65). Never force-push, never push to `main`. A stacked branch takes its parent's fixes by merging the parent branch in, never by rebasing.
- **Merging** after a clean stop is the session's: squash through `tooling/merge/safe-merge.sh` once it exists (B03/S5), until then `gh pr merge --squash` on a green `check` of the exact head (W0 bootstrap, `docs/product/sessions.md` §0).

Do not use `/loop` for this workflow unless the user explicitly requests scheduled polling. This workflow is an immediate remediation loop.

## What may change

Installing this skill changes only Claude configuration/review files.
Running this protocol may change application code only when fixing an in-scope blocking finding.

Gate commands must be read-only.
A gate command is invalid if it modifies tracked files.

Biome commands used as gates must not include:

- `--write`
- `--fix`
- `--unsafe`
- `--suppress`
- `biome init`
- `biome migrate`

Formatting/import-sorting changes are code changes.
They are not allowed as incidental gate side effects.
If formatting is part of a real fix, it must be scoped to the finding file, shown in the diff, and committed as part of that finding only.

## Core objective

Drive the PR to zero Critical/Important review findings while raising TypeScript type safety.

Fix findings for real.
Do not satisfy the report by suppressing, downgrading, hiding, or laundering problems.

## Execution model

Claude Code goal completion is evaluated from the transcript.
The evaluator must be able to see the proof.
It does not independently read the repository, inspect git state, or run commands.

Therefore every stop decision must be backed by transcript-visible evidence.

At the end of every iteration, print a `GATE_SUMMARY` block containing:

- exact command used
- raw command output or unmodified relevant output
- exit code
- metric counts
- reviewer output
- blocking finding count
- git status before and after the gate
- decision: `continue`, `stop_clean`, `stop_recurring`, or `stop_principled_incompletion`

Never claim a finding is fixed unless the transcript contains proof.

## Authority hierarchy

1. Repository code and real runtime behaviour are the source of truth.
2. The deterministic gate is the pass/fail authority.
3. The reviewer is advisory input that generates work.
4. Prose explanations are not proof.
5. If reviewer output and deterministic gate conflict, reproduce the reviewer claim. If it cannot be reproduced, mark it advisory and continue only if the deterministic gate is green.

## Non-negotiable guardrails

Restate these at the start of every iteration:

- Bun-only execution unless a repository script explicitly requires another runtime.
- Biome, not eslint.
- Biome gates are read-only: no `--write`, `--fix`, `--unsafe`, or `--suppress`.
- No suppressions.
- No config weakening.
- No test deletion or narrowing.
- No type laundering.
- Scope fence active.
- Atomic commit per finding.
- Deterministic gate is authoritative.
- Reviewer is advisory input.
- Stop at 5 iterations, recurrence, or principled incompletion.

## Preflight

Before editing anything, run and print:

```bash
git branch --show-current
git status --short
```

Confirm the current branch is not `main`.

If currently on `main`, create a new branch from `main` before editing:

```bash
git switch -c review-hardening/<short-pr-name-or-date>
```

Do not commit to `main`.
Do not force-push.
Push fix commits to the PR's own branch (Nech rules above).

Confirm this is a Bun/Biome repository from repository evidence:

- `bun.lock` or `bun.lockb`
- `packageManager` containing `bun`
- package scripts using `bun`
- `biome.json` or `biome.jsonc`
- `@biomejs/biome` in dependencies or devDependencies

If the repository is not Bun/Biome, stop with principled incompletion unless the user explicitly authorises adapting the protocol.

## Command discovery and freezing

Identify project commands from repository evidence.
Use this priority order:

1. `package.json` scripts
2. `CLAUDE.md`
3. README or contributor docs
4. CI configuration

Freeze these commands for the whole run:

```text
TYPECHECK_CMD=
BIOME_CMD=
TEST_CMD=
TYPE_COVERAGE_CMD=
METRICS_CMD=bun tooling/pr-metrics.ts
REVIEW_CMD=the five pr-review-toolkit review agents over `git diff <base-branch>...HEAD` (Nech rules → Reviewer)
```

Do not edit package scripts to make the gate easier.
Do not substitute a different reviewer without explicit user approval.

### Typecheck command

Prefer an existing script, in this order:

```bash
bun run typecheck
bun run type-check
bun run check:types
bun run ts:check
```

The command must perform TypeScript checking under the repository's strict configuration.
If there is no script, use a local project TypeScript binary only if it is already installed:

```bash
bunx --bun tsc --noEmit
```

Do not install dependencies.
Do not change `tsconfig` to make this pass.

### Biome command

Prefer a read-only Biome CI command, using the repository's pinned binary (AGENTS.md §9):

```bash
./node_modules/.bin/biome ci .
```

If the repository has a script such as `bun run check`, `bun run lint`, `bun run biome`, or `bun run ci`, use it only if its resolved command is read-only.

Allowed Biome gate forms include:

```bash
biome ci .
biome check .
biome lint .
```

Forbidden Biome gate forms include anything containing:

```text
--write
--fix
--unsafe
--suppress
biome init
biome migrate
```

If the only available Biome script writes files or generates suppressions, do not run it as the gate.
Use the local Biome binary in read-only CI mode if available.
If no read-only Biome command is available, stop with principled incompletion.

### Test command

Prefer the existing full test script:

```bash
bun run test
```

In Nech the deterministic gate also runs these read-only repository gates, each reported with its exit code:

```bash
bun tooling/never-build.ts
bun tooling/never-name.ts
bun tooling/licenses.ts --check
```

and, when the PR's diff touches `packages/supabase/`, the database suite on a freshly reset stack (`supabase db reset` changes the database, never a tracked file):

```bash
cd packages/supabase && supabase db reset && supabase test db
```

A gate that the PR's branch does not have yet (an older stacked branch) is recorded as `UNAVAILABLE`, never faked.

If there is no script but Bun tests are present, use:

```bash
bun test
```

Do not narrow the test command to changed files.
Do not add `--watch`.
Do not skip failing tests.

### Type coverage command

Prefer an existing script, in this order:

```bash
bun run type-coverage
bun run typecoverage
bun run coverage:types
```

If type coverage tooling is unavailable, do not install dependencies.
Record `TYPE_COVERAGE_CMD=UNAVAILABLE` and `TYPE_COVERAGE_PERCENT=UNAVAILABLE`.
Do not claim the 99% target is met unless a real command measured it.

## Baseline

Before the first reviewer run, collect and print:

- TypeScript typecheck state
- Biome state
- full test state
- non-const `as` count
- TypeScript angle-bracket assertion count
- non-null assertion count
- explicit `any` count
- `as unknown as T` count
- suppression-comment count
- type-coverage percentage, if measurable
- `git status --short` before and after running gates

If a gate command modifies tracked files, stop with principled incompletion.
Do not silently keep or discard gate side effects.

## Metrics

Use an AST-based metric pass, not grep-only counting, for TypeScript assertions.

Run the repository's metrics tool (AST counts through `oxc-parser`; the pinned TypeScript 7 exposes its compiler API only under `typescript/unstable/*`):

```bash
bun tooling/pr-metrics.ts
```

On a branch that predates `tooling/pr-metrics.ts`, run it from a checkout that has it, pointed at this tree: `bun <checkout>/tooling/pr-metrics.ts --root <this-worktree>`. It exits 2 when a file does not parse, because a count over an unparsed file would be wrong.

Use `nonConstAsCasts` as the `as` count.
Use `suppressionComments` as the suppression-comment count.
Do not exclude files from the metrics script to improve results.

## Blocking severity definition

Treat these reviewer severities as blocking:

- Critical
- Important
- High
- Blocker
- Normal, if the reviewer machine output uses `normal` to mean Important

Treat these as non-blocking unless they reveal a deterministic gate failure:

- Nit
- Style
- Pre-existing
- Advisory
- Informational

If severity is ambiguous, classify the finding as blocking until reproduced and triaged.

## Reviewer protocol

Each iteration must run the reviewer exactly once before editing unless the previous iteration stopped for recurrence or incompletion.

Run the five review agents in parallel (Nech rules → Reviewer), each over:

```text
git diff <base-branch>...HEAD
```

Paste the reviewer output unmodified.

If the review agents cannot be launched from inside the current context, stop and report that the reviewer cannot be executed.
Do not substitute another reviewer unless the user explicitly authorises it.

For every blocking finding, create a ledger entry:

```text
FINDING_LEDGER
ID:
Severity:
File:
Line:
Reviewer text hash:
Reproduction attempt:
Status: open | fixed | advisory | out-of-scope | recurring
Commit:
```

A finding can be marked advisory only if one of these is true:

1. Exact reproduction fails on re-run.
2. It refers to code no longer present.
3. It directly contradicts a green deterministic gate and no concrete failing path can be shown.
4. It is explicitly pre-existing and not introduced by this PR.

Do not mark something advisory merely because it is hard to fix.

## Fix protocol

Fix findings for real.

Do not satisfy the reviewer by:

- suppressing an error
- weakening TypeScript strictness
- weakening Biome config
- using Biome suppression comments to hide diagnostics
- editing package scripts to skip checks
- deleting tests
- narrowing test scope
- excluding files from tsconfig
- adding `skipLibCheck`
- adding `@ts-ignore`
- adding `@ts-expect-error`
- adding `@ts-nocheck`
- adding `biome-ignore`
- adding `biome-ignore-all`
- adding `eslint-disable`
- running `biome check --write`, `biome lint --write`, `biome format --write`, or any `--fix` form as an incidental gate
- hiding an issue behind `as unknown as T`
- converting `any` to a laundered generic
- using `Object.assign` as a type coercion trick
- using declaration merging to bypass a type error
- changing runtime behaviour while calling it type-only

If a runtime behaviour change is necessary, classify it as a real bug fix and list it separately.

## TypeScript remediation order

Prefer fixes in this order:

1. Prove the type from the source of truth.
2. Validate unknown input at the boundary.
3. Represent states with discriminated unions.
4. Encode impossible states as impossible types.
5. Use exhaustive `switch` handling with `never`.
6. Use narrow local type guards.
7. Use assertion functions only when they perform runtime checks.
8. Use `satisfies` for structural conformance.
9. Use `as const` only for literal preservation.
10. Use a documented boundary cast only when narrowing is genuinely impossible.

Boundary validation applies especially at:

- API ingress
- tRPC input and output
- Drizzle/database rows
- JSON parse/stringify boundaries
- external service responses
- MCP tool input/output
- environment variables
- localStorage/sessionStorage
- URL/search params
- message queues and webhooks

Any remaining non-const cast must include a comment in this exact format:

```ts
// BOUNDARY-CAST: <why runtime validation or structural narrowing is impossible here>
```

A boundary cast still counts in the metric budget.
It is tolerated only when justified.
It is not invisible.

## Type requirements

- No `as Type` assertions, except `as const` and documented boundary casts.
- No `any`; use `unknown` with narrowing.
- No non-null assertions.
- No type laundering.
- No `as unknown as T`.
- No angle-bracket casts.
- No `Object.assign` as a type coercion trick.
- No generic coercion to bypass proof.
- No declaration merging to hide type errors.
- Flag every place a type is asserted rather than proven.

Recommend enabling `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` if not already enabled.
Do not modify `tsconfig` for this recommendation unless the relevant file is explicitly in scope for a blocking finding.

## Scope fence

Edit only files named in blocking reviewer findings.

No drive-by refactors.
No dependency bumps.
No lockfile edits.
No migration edits.
No CI edits.
No formatting-only churn outside touched finding files.

If the correct fix requires a file outside the reviewer finding, stop with principled incompletion and explain:

- finding ID
- required file
- why the fix cannot be correct without changing it
- smallest proposed change

Do not hack around the scope fence.

## Commit protocol

Use one atomic commit per fixed blocking finding.

Before every commit, print:

```bash
git diff --name-only
git diff --check
git diff --cached --name-only
```

Stage only the files required for that finding.

Commit message format:

```text
fix(review): <finding-id> <short factual summary>
```

Do not combine unrelated findings.
Do not commit baseline artefacts, temporary scripts, logs, or generated reports unless the repository already expects them.

If `git commit` fails because git identity is missing, stop with principled incompletion.
Do not fabricate git identity.

## Deterministic gate

At the end of every iteration, run the full gate.

Use `set +e` so exit codes are captured and printed.

Before the gate, print:

```bash
git status --short
```

After the gate, print:

```bash
git status --short
```

If a gate command modifies tracked files, the gate is red.
Do not continue as if the command was read-only.

Required outputs:

```text
TYPECHECK_CMD=<exact command>
TYPECHECK_EXIT=<number>
<raw typecheck output>

BIOME_CMD=<exact command>
BIOME_EXIT=<number>
<raw Biome output>

TEST_CMD=<exact command>
TEST_EXIT=<number>
<raw test output>

TYPE_COVERAGE_CMD=<exact command or UNAVAILABLE>
TYPE_COVERAGE_EXIT=<number or UNAVAILABLE>
TYPE_COVERAGE_PERCENT=<number or UNAVAILABLE>
<raw type coverage output>

METRICS_CMD=<exact command>
METRICS_EXIT=<number>
<raw JSON metrics>

GIT_STATUS_BEFORE_GATE=<raw git status --short>
GIT_STATUS_AFTER_GATE=<raw git status --short>
```

The gate is green only if all of these hold:

```text
TYPECHECK_EXIT == 0
BIOME_EXIT == 0
TEST_EXIT == 0
METRICS_EXIT == 0
nonConstAsCasts <= previous_iteration_nonConstAsCasts
suppressionComments <= previous_iteration_suppressionComments
blockingReviewerFindings == 0
GIT_STATUS_AFTER_GATE contains no new tracked-file changes caused by gate commands
```

If type coverage is measurable, also require:

```text
typeCoveragePercent >= baselineTypeCoveragePercent
typeCoveragePercent >= 99
```

Also enforce:

```text
angleBracketCasts must not increase
nonNullAssertions must not increase
explicitAny must not increase
doubleCastsViaUnknown must not increase
```

If the baseline is already red, do not pretend the PR passed.
You may fix in-scope findings, but final status must be principled incompletion unless all deterministic gate commands are green.

## Convergence rules

Maximum iterations: 5. Minimum iterations: 2 (Nech rules above).

Stop immediately if:

- the same finding recurs after one fix attempt
- the same file recurs with a materially similar finding after one fix attempt
- the reviewer command cannot run
- the deterministic gate command cannot be identified
- the Biome gate cannot be run read-only
- a gate command changes tracked files
- a correct fix requires files outside scope
- fixing would require dependency, lockfile, migration, CI, or config changes outside the allowed scope

When stopping for recurrence, do not keep trying.
Report the ledger and suspected root cause.

## Per-iteration output contract

Every iteration must end with this exact structure:

```text
ITERATION <n>

GUARDRAILS RESTATED
- Bun-only execution unless a repository script explicitly requires another runtime.
- Biome, not eslint.
- Biome gates are read-only: no --write, --fix, --unsafe, or --suppress.
- No suppressions.
- No config weakening.
- No test deletion or narrowing.
- No type laundering.
- Scope fence active.
- Atomic commit per finding.
- Deterministic gate is authoritative.
- Reviewer is advisory input.
- Stop at 5 iterations, recurrence, or principled incompletion.

BASELINE_OR_PREVIOUS_COUNTS
nonConstAsCasts:
angleBracketCasts:
nonNullAssertions:
explicitAny:
doubleCastsViaUnknown:
suppressionComments:
typeCoveragePercent:

REVIEW_RAW
<unmodified reviewer output>

BLOCKING_FINDINGS
<count and ledger>

FIXES_APPLIED
<finding IDs, files changed, commit SHAs>

DETERMINISTIC_GATE_RAW
<raw command outputs, exit codes, and git statuses>

GATE_SUMMARY
TYPECHECK_EXIT:
BIOME_EXIT:
TEST_EXIT:
TYPE_COVERAGE_PERCENT:
METRICS_EXIT:
nonConstAsCasts:
suppressionComments:
angleBracketCasts:
nonNullAssertions:
explicitAny:
doubleCastsViaUnknown:
blockingReviewerFindings:
gitStatusChangedByGate:
decision:
```

## Final report

The final report must include:

1. Clean stop, recurrence stop, or principled incompletion.
2. Findings fixed.
3. Real bugs uncovered.
4. Type-only changes.
5. Runtime behaviour changes.
6. Before/after counts:
   - non-const `as`
   - angle-bracket casts
   - non-null assertions
   - explicit `any`
   - `as unknown as T`
   - suppression comments
   - type coverage percentage, if measurable
7. Commit list.
8. Unresolved findings and exact reason.
9. Final deterministic gate output.
10. Confirmation that the Biome gate did not write files.

