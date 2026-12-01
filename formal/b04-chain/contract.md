# B04 first deployment chain

The spine owns the B04 run order and the edges of its *Depends on* cell (DZ-89, DZ-94).
Source: DZ-94, `docs/product/programme.md` §2, §5 and §6, and `docs/product/blocks/B04.md`.

[criterion:C-order] B04 runs S5, S5b, S1, S2, S2b, S4, S3, S4b and S6 in that order, and each Session waits for the Session before it.
[criterion:C-edges] T5 gates only S2b. T6 and T7 gate S1, S2, S2b, S3, S4, S4b and S6. B03/S3 gates only S4b and S6, so S4 waits only for S2b and B02.

[criterion:C-mirror] The B04 brief and programme §5 give the same estimate, 9 Sessions, and the same *Depends on* cell.
[criterion:C-inverse] The *Unblocks* of B03 lists B04/S4b and B04/S6, in §5 and in the B03 brief.
[criterion:C-shape] S4 and S4b each have Scope, Files, Gate and Hand-off bullets, and steps in the order of `sessions.md` §4.
[criterion:C-log] DZ-94 follows DZ-93, with the decider `owner`.
[criterion:C-preserve] Each *Depends on* cell other than the B04 cell gives the edges that it gave at the B03 base.

The change splits B04/S4 into S4 and a new S4b, and runs S3 after S4.
S1, S2, S2b and S4 are the first test deployment of DZ-94.
The owner signs in on `https://app.sumdoor.com`, `https://api.sumdoor.com/health` answers, and `profile.get` works.
B05/S2 and S2b supply `profile.get` on lane `a`. Their edges do not change.

`parseGraph` is the existing pure arrow from the programme, the briefs and `RULES` to a `Graph`.
It does no I/O. The tests read the files and supply the text.
Equality means structural equality of the parsed sessions, queues, milestones and tickets.
This change adds no custom composition, functor or monad.

The typed witness is `tooling/forecast/graph.test.ts`, compiled by the tooling typecheck.
Its controls and the docs-check controls run through `bun test ./tooling`.

`Merge` abstracts the start of one B04 Session in the order of `RULES.runOrder.B04`.
Its guard is the Session before it and the edges of the B04 cell.
`Resolve` abstracts the owner's work on T5, T6 and T7, and the merge of B03/S3.
`RunOrder` and `EdgesHeld` require each merged Session to have its guard.
`FirstDeploymentReady` requires S4 to be ready once S2b, T6 and T7 are done, whatever S3 and B03/S3 are.

The model selects the nine B04 Sessions and four gates. TLC explores every order of the gates.
The finite model has no fairness claim.
It assumes a correct parse of the B04 cell and of the brief's Sessions list.
The graph and docs-check controls check that parse separately.

The negative control deletes the edge guard of `Merge`.
It must violate `EdgesHeld` with a counterexample.
The unchanged model must pass again with equal state counts.

The B03 brief changes its *Unblocks* cell, the inverse of the changed B03/S3 edge, its contract row and two Hand-off references that now name B04/S4b.
The B01 brief changes two references that now name B04/S4b. One `check.yml` comment names B04/S4b. No workflow step changes.
The B05/S2b Gate adds the production read of `profile.get` after its squash deploys, if B04/S4 merged first.
Within B04, S4 also takes the `staging` branch, the database CA and the hosted owner mint, and S4b also takes `production.yml`.
These move work between Sessions and add no edge, so the model and its invariants do not change.
The decision-log header counts DZ-93 and DZ-94, and DZ-93 cites DZ-82 and ADR 0008 for the Salt Edge targets.
DZ-89 changes only its Recorded in cell, which now names DZ-94.
No model result grants readiness, Shipping or merge authority.
