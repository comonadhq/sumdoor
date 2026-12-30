# Review loop and proof scope

The board owns the review paths and the proof scope of DZ-95.
Source: DZ-95, ADR 0027, `REVIEW.md` §0 and §6, and `.github/workflows/check.yml`.

[criterion:R-scope] A PR needs change proof when it changes a gate file, the proof record or a formal model. No other change needs it. A gate file is any file under `tooling/`, `.github/` or `.astack/`, any `package.json`, `turbo.json`, `biome.json`, `.oxlintrc.json` or `tsconfig*.json`, the root `bunfig.toml` or `lefthook.yml`, and any file under `packages/tsconfig/`.
[criterion:R-cover] `PROOF_PATHS` covers each script file that a CI step names by path. It covers each script file that a gate script of the root or the `tooling/` `package.json` names by path. It also covers each module that such a file imports by a relative path.

[criterion:R-base] A pull_request run measures the test merge commit against its first parent. A push run measures `HEAD` against the commit before the push. A merge_group run measures `HEAD` against the `base_sha` of the group. Any other run fails. The proof takes its diff from the same base (`formal/s0-ci-noise/contract.md`).
[criterion:R-step] The step passes and prints the reason when no changed path needs proof. It names the paths and runs the proof when one does. It fails when `HEAD` of a pull_request run is not a merge.
[criterion:R-log] DZ-95 follows DZ-94, with the decider `owner`.

`proofScope` is a pure arrow from `ChangedPaths` to `ProofScope`.
It does no I/O. The CLI of `tooling/proof-scope.ts` reads git and supplies the paths.
Equality means structural equality of the returned union.
This change adds no custom composition, functor or monad.
The typed witness is `tooling/proof-scope.test.ts`, compiled by the tooling typecheck.

`RunCI` abstracts the `change-proof` step of `check.yml`.
It runs the proof exactly when a changed class is a gate or the proof record.

`AddRecord` abstracts the review rule that a state machine in product code brings its proof record.
`Iterate` abstracts one hardening iteration of a product PR, and `Review` the one review of a docs PR.
`Fix` abstracts the fix commits, and `Recheck` the targeted re-check of those fixes.
A re-check confirms each fix, or a fixed finding recurs, or the re-check finds a new Important or Critical finding in a fix.
A new Important finding gets its own `Fix` and a new `Recheck`. A Critical finding blocks the merge.
`File` abstracts the ticket of a non-Critical finding that recurs after its fix.
`Merge` abstracts the merge conditions of `REVIEW.md` §6 on the final head.

`ProofHeld` requires the proof run of each merged gate or state machine change.
`OtherNone` requires a merged PR with no gate, record or state machine to carry no proof.
`CriticalBlocks` requires no open Critical finding at merge.
`ImportantResolved` requires no open Important finding at merge. `Recheck` closes a recurring Important finding, and `RecurringTicketed` requires its ticket.
`ProductPath` requires two hardening iterations before a product PR merges.
`DocsPath` forbids a hardening iteration on a docs PR.
`RecurringTicketed` requires a ticket for each recurring non-Critical finding at merge.

The model has two PR kinds, four change classes, one Critical finding and one Important finding.
A docs PR changes only the record class and the other class, which stands for its Markdown documents. Every other PR is a product PR.
TLC explores every order of the steps. The finite model has no fairness claim.

The merge paths have no code yet. Review holds them until B03/S5's `tree-gate.ts` reads the `## Hardening <n>` comments.
CI cannot see a state machine by path. The model takes the review rule as given.

The negative control makes `RunCI` skip the proof for every change.
It must violate `ProofHeld` with a counterexample.
The unchanged model must pass again with equal state counts.

The docs of record change their review text, and ADR 0027 amends ADR 0025 D4.
The decision-log header counts DZ-95. DZ-87 and DZ-88 change only their Recorded in cells. The DZ-92 row stays byte for byte, as the B03-domain control requires.
The review settings change later, through the agent tooling writer.
No model result grants readiness, Shipping or merge authority.
