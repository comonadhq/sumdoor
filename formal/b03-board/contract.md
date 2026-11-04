# Board admission contract

The Programme context owns this board record. `Section` in `tooling/markdown.ts` is the existing document value.
The record changes scanner evidence requirements and permits one future review run.
It does not repair the scanner or start that run.

ADR 0005 D1 defines canonical job bodies. D3 limits their global writes.
ADR 0010 D4 ratifies those integrated decisions at the fixed base.
Both records retain their complete bytes. B10 retains its owning table grants.

### Formal claim

[criterion:BOARD-admission] Both merged prerequisites and retained history precede the single renewed run.
[criterion:BOARD-cap] The renewed run has exactly two reviews before a clean result and permits no second start.
`formal/b03-board/Board.tla` and `formal/b03-board/Board.cfg` check `Prerequisites`, `Evidence`, `History`, `Bounded`, and `Clean`.
The controls set represents the presence of permissive and refusal evidence for each family.
It assumes that semantic review establishes the truth of that evidence.
`Recur` stops the run without a clean result. `Repair` sets `dirty`; only `Review` clears it.
`Finish` refuses a dirty result, including a repair after the second review.
The iteration value counts completed configured reviews, not edits or green test runs.
The dirty bit abstracts review freshness; it does not authenticate a real reviewed commit.
A repair cannot produce a clean result without another configured review.
This abstracts the board procedure. It does not implement the review process.

### Category composition

`sectionAt` in `tooling/markdown.ts` maps brief text, a heading expression, and a diagnostic name to `Section`.
It rejects missing or duplicate headings with an exception at the document edge.
`tooling/ledger.ts` is the existing typed witness for `sectionAt` in the normal compiler gate.
`formal/b03-board/check.ts` invokes that same reader as a standalone document control.
The control performs file and Git reads outside the pure arrow.
Equality means equal section lines and preservation of the complete original brief prefix.
This change introduces no composition operator, functor, or monad.
All eight algebraic laws are inapplicable to this single existing arrow claim.
The abstraction hides fenced heading handling and section boundaries.
Deleting it would duplicate the existing document reader in each caller.

### Implementation correspondence

`Start` corresponds to the board record's prerequisite, evidence, and history admission rules.
`Review` and `Finish` correspond to the bounded renewed review described in that record.
`Recur` corresponds to the preserved unclean stop on recurrence.
The standalone document control resolves the actual board section and checks prerequisite, cap, and preservation instructions.
That control does not assess the five scanner families. Semantic review supplies that separate assessment.
A manual implementer walk and independent semantic prepass check the five syntax and writer families.
No finite model state represents TypeScript origin analysis, return ownership, SQL semantics, or database roles.
The model does not prove scanner completeness, runtime permissions, RLS, or review report truth.

### Verification

Run `bun formal/b03-board/check.ts` and `astack check spec-drift formal/b03-board/spec-drift.json`.
The reader must fail before the board record exists and pass after the append.
Remove the prerequisite or cap instruction in an owned fixture and require failure, then restore the fixture.
Run `astack check proof` for current positive, negative, and restored model evidence.
The named negative removes the two-prerequisite guard from `Start` and must violate `Prerequisites`.
Bounds include two prerequisite bits, five evidence bits, a history bit, one start, iterations zero through two, and a dirty bit.
There is no fairness or liveness claim. Stuttering leaves refused requests waiting.
Profile gates, current documentation checks, and fresh semantic reviews supply separate evidence.
No Shipping, readiness, or merge authority follows from this model.
