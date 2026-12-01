# Test cuts

The spine removes test cases that cannot fail for a real defect.
Source: the read-only test audit of 2026-11-13 at 71e73e7, and the review of each listed case in the PR body.

[criterion:CUT-caught] Each removed case can fail for no defect, or it fails only for a defect class that a named remaining test also catches.
[criterion:CUT-kept] A listed case stays when no other test fails for its plausible defect, or when a record of Sumdoor names it.
[criterion:CUT-log] DZ-98 records the owner's decision as a §1 row with the decider `owner`.

The largest removed class is the shape pins of the pgTAP files: `has_table`, `columns_are`, the column types, nullability, defaults and primary keys.
Check 2 of `schema:drift`, `pullCheck`, catches that class. It pulls the stack and compares it with `packages/db/src/schema` through `diffModels`.
It also compares each derived file byte for byte with a fresh derivation, which catches a changed default value.
Check 1 catches a difference between `schemas/` and the replayed migrations.
The other removed cases restate a constant or a fixture, read back what Postgres guarantees, or repeat a remaining case.

These listed cases stay: each positive control of a zero result, and each purpose pin that DS-84 requires.
The retention pins that `docs/PRIVACY.md` §3 names also stay.
A test that an ADR, a brief or a decision row names stays too.
The check 1 case "every statement belongs to exactly one planted kind" on the `schemas/` side stays.
It is the only test that fails when `splitStatements` cuts a multi-line function body into fragments.

`diffModels` is the existing pure arrow from the table models of the stack and of the derived files to ordered differences.
It does no I/O. `pullCheck` reads the stack and the files and supplies its inputs.
Equality means structural equality of the difference strings.
This change adds no custom composition, functor or monad.

The typed witness is `tooling/stack/schema-drift.test.ts`, compiled by the tooling typecheck.
Its controls run through `bun run test` against the local stack.

`Cut` abstracts the removal of one listed case.
Its guard asks that each defect class of the case has another catcher in the suite.
`Catches` maps a case to its defect classes. A case that can fail for no defect has none.
`Caught` requires each defect class of the suite to keep a catcher.
`NamedStay` requires each named remaining test to stay.

The model selects six listed classes and two named remaining tests. TLC explores every cut order.
The finite model has no fairness claim.
It assumes that the review gives each case its true defect classes.
The pgTAP and tooling runs check the remaining tests separately.

The negative control deletes the guard of `Cut`.
It must violate `Caught` with a counterexample.
The unchanged model must pass again with equal state counts.

The product change deletes test cases and the helpers that only they used.
The decision log adds DZ-98 and counts it in its header. DZ-95 belongs to another spine PR.
It corrects one comment in the header of `schema-drift.ts` that named a removed case.
It deletes three other edited comments, except the first two lines of the `schema-drift.test.ts` header, under the repo's comment rules.
Two test names gain a control marker. No product code changes.
No model result grants readiness, Shipping or merge authority.
