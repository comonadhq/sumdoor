---
description: Run the proof-carrying Bun/Biome PR review hardening loop against a base branch.
argument-hint: [base-branch]
---

Use the PR Review Hardening Protocol in `.claude/skills/pr-review-hardening/SKILL.md`, including its Nech rules (DZ-87: at least two iterations; the toolkit's review agents in parallel over the PR's diff against its base; Nech's repository gates).

Base branch argument: `$ARGUMENTS`.
If `$ARGUMENTS` is empty, use `main`.

Reviewer: the five `pr-review-toolkit` review agents in parallel, each over

```text
git diff <base-branch>...HEAD
```

`/pr-review-toolkit:review-pr` takes review aspects, not a base branch, and scopes itself from the working tree, so the base branch is never passed to it.

Run the protocol exactly.
Do not shorten it.
Do not skip baseline, reviewer output, metrics, deterministic gate, commit discipline, recurrence checks, or final report.

Use Bun and Biome gates only.
Do not use eslint.
Do not run Biome with `--write`, `--fix`, `--unsafe`, or `--suppress` as a gate.

The required stop condition is transcript-visible proof that all of these are true:

```text
TYPECHECK_EXIT == 0
BIOME_EXIT == 0
TEST_EXIT == 0
METRICS_EXIT == 0
blockingReviewerFindings == 0
nonConstAsCasts <= previous_iteration_nonConstAsCasts
suppressionComments <= previous_iteration_suppressionComments
gitStatusChangedByGate == false
```

If type coverage is measurable, also require:

```text
typeCoveragePercent >= baselineTypeCoveragePercent
typeCoveragePercent >= 99
```

Stop after 5 iterations, on recurring findings, on a gate command changing tracked files, or on principled incompletion.

