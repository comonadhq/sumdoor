# 0027 — A product PR gets one targeted re-check after its two hardening iterations, a docs PR gets `docs:check`, one review and a re-check of its fixes, and only a change to a gate or a state machine carries change proof

- **Status:** Proposed · lands W0 spine
- **Date:** 2026-11-14
- **Deciders:** Alex (owner)
- **Implements:** DZ-95 (the lighter review loop), DZ-96 (the review settings keep the `change-proof` gate on every path)
- **Amends:** 0025 — ADR 0025 D4's rule that a run with no clean stop after two iterations is an unclean stop. The two-iteration limit, the stub, the profile and the W0 merge command of ADR 0025 D4 do not change.
- **Amended:** 2026-11-14 by DZ-96 — §D3, its Verified today row and Landed by: the review settings do not change and keep their `change-proof` gate on every path, and a Session that hardens a PR outside the proof scope records the CI `change-proof` result as its proof result
- **Builds on:** 0010 (D6 changing a decision), 0024 (the `## Hardening <n>` record), 0025 (D1 the agent tooling paths), 0026 (each candidate owns its evidence)
- **Context:** — (programme-wide)

## Context

**What:** which review path a PR takes before it merges, and which PRs carry change proof. **Why:** the review loop and the proof rule cost more time than they saved. On 2026-11-13 the owner measured the time since 2026-10-25. Approximately 57% was a wait for a board or owner decision after an unclean hardening run. Approximately 30% was the hardening loop. PR #388 had 32 runs and 0 clean stops. No PR stopped clean from 2026-11-03 to 2026-11-14. **How:** a product PR keeps its two hardening iterations and then gets one targeted re-check (§D1). A docs PR gets `docs:check`, one independent review and one targeted re-check (§D2). Only a change to a gate or to a state machine in product code carries change proof, and CI runs the proof only then (§D3).

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| Every PR runs `pr-review-hardening`, and a run with no clean stop after two iterations goes to the board | `REVIEW.md:15`, `:179`, `:182` and `AGENTS.md:122` at 1da436b | §D1 and §D2 replace these rules, and §6 of `REVIEW.md` stays the one place for the clean stop |
| ADR 0025 D4: "A run that does not stop clean by then is an unclean stop under `REVIEW.md` §6" | `docs/adr/0025-five-agent-tooling-paths-may-name-the-agent-plugins-and-never-name-skips-them.md:96` | §D1 amends this sentence |
| ADR 0025 has a `Landed:` line | `docs/adr/0025-five-agent-tooling-paths-may-name-the-agent-plugins-and-never-name-skips-them.md:10` | ADR 0010 D6 (`docs/adr/0010-adr-process.md`, `### D6 — Changing a decision`) puts the amendment in this new record, and ADR 0025 gets an `Amended by:` line |
| DZ-92: "Every change carries current domain and formal proof", with two bounded review iterations | `docs/product/decision-log.md:104` | §D3 narrows the proof to gates and state machines, and §D2 removes the iterations from a docs PR |
| The `change-proof` step of `check.yml` ran the proof action on every PR, and that action runs the proof with no path filter | `.github/workflows/check.yml:40-42` at 1da436b; `.astack/actions/proof/action.yml:23-26` | §D3 puts the path rule in front of the unchanged proof action |
| The proof checker needs a scope row for every path changed since the base of the proof record | `.astack/proof.json` (`scope`, `base`) | a PR that carries no proof record cannot pass the old step, so §D3 must skip it by path, not by the record |
| The `change-proof` gate of the review settings applies to every diff, and the agent tooling writer refuses a `when_changed` value on that gate | `.claude/pr-review-hardening.profile.md`, the gate `change-proof` with `when_changed: []`; the `## Hardening 3` comment of PR #459 | the settings do not change (DZ-96), so §D3 makes the CI `change-proof` result the proof result of a PR outside the proof scope |
| PRs #456 and #457 ran under this rule and merged on one review | the `## Hardening 1` comments of PR #456 and PR #457 | they changed files under `tooling/` and `formal/` and `.astack/proof.json`, and #457 also `check.yml`, so §D2 sends a PR like them to the product path from now on |
| The root `test` script runs `tooling/pg-tap.ts` through `tooling/gates.ts`, and the `test` step of `check.yml` runs that script. The `lint`, `typecheck` and `build` gates read every `package.json`, `turbo.json`, `.oxlintrc.json` and tsconfig file, and the root `bunfig.toml` | `package.json` (`test`); `.github/workflows/check.yml`; `tooling/turbo.json` | §D3 covers every file under `tooling/` and every such configuration file, and `P-cover` reads the files that CI and the gate scripts run |

The owner's words, with the name of the agent tooling replaced (ADR 0025 D1): "Lighter loop (Recommended): Product PRs keep 2 hardening iterations. Then fixes get one targeted re-check, and a recurring non-Critical finding becomes a ticket. Docs PRs get docs:check plus one review. TLA+ only for gate or state-machine changes. Amends DZ-87, the profile and the [agent tooling's] proof rule."

## Decisions

### D1 — A product PR keeps two hardening iterations, and then its fixes get one targeted re-check

Implements DZ-95. It amends DZ-87 and ADR 0025 D4. A product PR is every PR that is not a docs PR (§D2). For example, it changes code, tests, configuration, CI or tooling. It can be a Session PR (`B<nn>/S<n> — …`) or a spine PR.

- The hardening loop runs two iterations, as before. An iteration 2 with zero blocking findings is a clean stop, as before.
- If blocking findings remain after iteration 2, the Session fixes each Important finding in its own commit. One independent reviewer then re-checks only those fixes on the new head.
- A Critical finding still blocks the merge. The PR goes to draft with `hardening-blocked`, and the board decides it (`REVIEW.md` §6).
- A non-Critical finding that recurs after its fix becomes a ticket, a GitHub issue in this repository, instead of a board hold. The PR can merge.
- The re-check posts a `## Hardening <n>` comment. Its decision is `stop_clean` when no Critical finding remains and each Important finding is fixed and confirmed. A recurring Important finding with its ticket also allows `stop_clean`. The comment lists each recurring non-Critical finding with its ticket.
- When the re-check finds a new Important finding in a fix, its decision is `continue`. The Session fixes that finding in its own commit, and a new targeted re-check of that fix runs on the new head. A new Critical finding blocks the PR.
- The clean stop and the exact-tree rule of `REVIEW.md` §6 still apply to the final head. The re-check stands in for a fresh iteration. So a later commit, other than a clean merge of the base, needs a new re-check on the new head.

### D2 — A docs PR gets `docs:check`, one independent review and one targeted re-check of the fixes

Implements DZ-95. It amends DZ-87 and DZ-92 for docs PRs. A docs PR is a PR whose changed files are all Markdown documents or change proof records. These are the Markdown files under `docs/`, with the briefs and the decision log, and the Markdown files at the root of the repository. They are also `.astack/proof.json` and the files under `formal/`. Any other changed file, such as code, a test, configuration, CI or tooling, makes the PR a product PR (§D1).

The owner's words give a docs PR `docs:check` and one review. The board added the targeted re-check. It follows from the exact-tree rule of `REVIEW.md` §6, because each fix commit after the review needs a step on the new head.

- `bun run docs:check` passes on the head.
- One independent reviewer reviews the PR. The session fixes each non-Critical finding in its own commit. A Critical finding blocks the PR, as §D1 says.
- One targeted re-check of those fixes runs on the new head. It has the outcomes of §D1. A Critical finding blocks, and a non-Critical finding that recurs after its fix becomes a ticket.
- No full hardening run applies. The review and the re-check post their `## Hardening <n>` comments (`REVIEW.md` §0).

### D3 — Only a change to a gate or to a state machine in product code carries change proof, and CI runs the proof only then

Implements DZ-95 and DZ-96. It amends DZ-92.

A PR carries change proof only when it changes a gate file or a state machine in product code. Change proof is the TLA+ model and its contract under `formal/`, the spec-drift matrix and `.astack/proof.json`. A gate file is any file under `tooling/`, `.github/` or `.astack/`, any `package.json`, `turbo.json`, `biome.json`, `.oxlintrc.json` or `tsconfig*.json`, or the root `bunfig.toml` or `lefthook.yml`, and any file under `packages/tsconfig/`. These paths hold the `docs:check` legs, `tooling/gates.ts`, the CI workflows and the merge scripts. They also hold the scripts that the gate scripts run and the configuration of the toolchain. A gate also reads data outside these paths, such as the glossary table of the `forbidden-words` leg, `bun.lock` and `packages/supabase/supabase/config.toml`. A change to such a file carries no proof. Other PRs carry none. Each candidate that carries proof owns it (ADR 0026 D2).

The `change-proof` step of `check.yml` stays one named step, and it calls `.github/actions/change-proof/action.yml`. That action runs `tooling/proof-scope.ts` first:

- A pull_request run measures the test merge commit against its first parent. A push run measures `HEAD` against the commit before the push. Any other event, or a pull_request run whose `HEAD` is not a merge, fails the step.
- When a changed path matches `PROOF_PATHS`, the step prints the paths and runs the unchanged proof action of `.astack/actions/proof/`. `PROOF_PATHS` holds the gate files above and `formal/**`. The proof record is under `.astack/`.
- Otherwise the step prints the reason and passes. It never passes after a skip for a path in that list.

> **Note 2026-12-30, S0, CI noise:** the proof action is no longer unchanged. The step gives it the base above, and the proof takes its diff from that base. Before, the proof used the base in the record, so a path that another PR merged first could fail a push run.
> Source: `formal/s0-ci-noise/contract.md` and `tooling/proof-scope.test.ts`.

A state machine has no path that CI can see. So review asks a product PR that changes one for a proof record, and the changed record makes the step run the proof. The `P-cover` control reads the script files that a CI step names by path. It also reads the script files that a gate script of the root or the `tooling/` `package.json` names by path. It fails when one of these files, or a module that it imports by a relative path, is outside `PROOF_PATHS`.

The review settings do not change (DZ-96). The `change-proof` gate of `.claude/pr-review-hardening.profile.md` stays on every path, because the agent tooling writer refuses a `when_changed` value on that gate (ADR 0025 D1). So a Session that hardens a PR outside `PROOF_PATHS` records the result of the CI `change-proof` step as its proof result.

## Consequences

- Easier: a recurring non-Critical finding no longer waits for the board. A docs PR merges after one review and one re-check. A PR that changes no gate and no state machine carries no TLA+ model.
- Harder: a re-check reads only the fixes, so a defect outside them waits for its ticket. A PR that changes a gate file carries change proof, and a dependency change in a `package.json` is such a change.
- Forbidden: a full hardening run as a merge condition of a docs PR. A board hold for a non-Critical finding that recurs after its fix. A merge with an open Critical finding. A proof record that a PR without a gate change or a state machine change must carry. A pass of the `change-proof` step after a skip for a path in `PROOF_PATHS`.
- Migrations: none.
- Tests that prove it: `tooling/proof-scope.test.ts` with the controls `P-scope`, `P-cover`, `P-base` and `P-step`. `formal/review-loop/ReviewLoop.tla` with `formal/review-loop/ReviewLoop.cfg` examines the merge paths and the proof scope. Review holds §D1, §D2 and the state machine rule of §D3 (`REVIEW.md` §0 and §6).
- Landed by: this record's PR, 2026-11-14, for §D1, §D2 and §D3 in `REVIEW.md`, `AGENTS.md`, `docs/product/sessions.md`, the `change-proof` step of `check.yml`, `.github/actions/change-proof/action.yml` and `tooling/proof-scope.ts`. The review settings do not change (DZ-96).

## Alternatives considered

- **Keep the board hold after two iterations.** Rejected: the owner measured it as approximately 57% of the elapsed time since 2026-10-25.
- **Run a third full hardening iteration.** Rejected: the owner kept the limit at two, and a full iteration reviews again what the first two reviewed.
- **Keep the proof on every PR.** Rejected: a product PR without a gate or a state machine has no model to prove, and its record only restates its diff.
- **Skip the `change-proof` step with an `if:` from a separate step.** Rejected: a skipped step reads as not red, and the owner asked for one named step that passes only after a decision.
- **Edit the generated proof action to read the paths.** Rejected: ADR 0025 D1 and ADR 0026 D2 keep it generated from its source outside this repository.

## Open questions

| Ticket | Question | Default until decided | Decide by |
|---|---|---|---|
| — | Does a state machine in product code get a path convention, so that the `change-proof` step sees it without review? | No. Review asks for the proof record (§D3). | owner · before B22b/S2, the card state machine |
