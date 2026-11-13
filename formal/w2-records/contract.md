# W2 board records contract

The Programme context owns these board records.
The text maps of `RecordInput` in `formal/w2-records/check.ts` are the document values.
The records settle owner decisions, two ADRs and the spine tickets that W2 Sessions wait for.
They expand no brief, build no runtime and start no Session.

ADR 0010 D6 governs a change to the decision of a record with a `Landed:` line.
ADR 0022 D1 and ADR 0009 D5 govern the purpose and retention rows of the reservation table.
Those three records keep their complete bytes at the fixed base.

### Formal claim

[criterion:REC-shape] Each new ADR has the ADR 0010 D3 shape, cites facts that hold today and names the tests that prove it.
[criterion:REC-amend] An ADR that amends a record with a `Landed:` line carries a DZ row, and the amended record gains one `Amended by:` line.
[criterion:REC-decide] Each owner decision has one DS row from DS-187. The row quotes the owner, cites PR #450 and issue #391 and cites no W2 stub section.
[criterion:REC-tickets] Programme section 6 names T42 to T46 with their issues and the Sessions that each one gates.
Each gated Session has the matching edge in programme section 5 and in its brief cell (DS-96). The two owner edges of DS-194 and their Unblocks entries are there too.
[criterion:REC-rows] PRIVACY, the glossary, the context map and the events catalogue carry the ADR 0027 rows, and no other cell of those rows changes.
[criterion:REC-preserve] No settled decision row, estimate, Session list, wave cell, status cell or unrelated ADR changes.
`formal/w2-records/Records.tla` and `formal/w2-records/Records.cfg` check `AmendmentRecorded`, `ShapeRequired`, `RowsRecorded`, `TicketsBound`, `EdgesDeclared`, `Preserved`, `AdmittedOnlyAdmissible` and `AdmissionExact`.

`Classify` admits the records only when every obligation holds.
The model has five ticket identities, six Boolean record facts and three stages.
It abstracts each document control to one Boolean fact or one set of ticket identities.
It assumes that the controls read the actual files and that semantic review makes sure that each sentence is true.

### Category composition

`inspectRecords` in `formal/w2-records/check.ts` maps `RecordInput` to `Diagnostics` with no effects.
`RecordInput` holds the candidate texts and the texts at the fixed base.
`Diagnostics` is the ordered list of findings, each tagged with its control.
The module edge reads files and Git history, then calls the pure arrow once.

Equality is equal ordered findings for equal input texts.
The change introduces no composition operator, functor or monad.
All eight algebraic laws are not applicable to this single pure arrow.
`formal/w2-records/check.ts` is the typed witness under its own `tsconfig.json`.

### Implementation correspondence

`Classify` corresponds to one run of `inspectRecords` over the candidate tree.
`shaped` corresponds to the ADR controls, and `preserved` to the preservation control.
`tickets` corresponds to the ticket items of section 6, and `edges` to the ticket edges of section 5.
`tooling/b03-preservation.test.ts` holds the expected projection of every section 5 edge.
An empty `Diagnostics` value corresponds to `admissible`.
The model proves no database allocator, no cron gate and no Session result.

### Verification

Run `bun formal/w2-records/check.ts` and `astack check spec-drift formal/w2-records/spec-drift.json`.
Each control must fail before its record exists and pass after the repair.
Run `astack check proof` for the positive, negative and restored model runs.
The named negative drops the amendment guard from `Classify` and must violate `AmendmentRecorded`.
There is no fairness and no liveness claim.
No hardening, Shipping, readiness or merge authority follows from this model.
