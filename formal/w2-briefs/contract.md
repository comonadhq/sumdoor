# W2 board document-admission contract

The board expands B14 through B19 while preserving their existing implementation boundaries.
The current base is `71e73e76335475fd6913a81ad2a0cd0486eb1cb8`.
The six briefs contain 56 existing Sessions, including B16/S8b, B19/S4b and B19/S5b.
Their placement, estimates, runtime completion state and committed milestone dates remain unchanged.
The new owner decisions are DS-187, DS-188 and DS-189 in the decision log.
ADR 0027 records the address policy as a Proposed output. It supplies no implemented allocator claim.
ADR 0028 records the staging cron allow-list as a Proposed output that amends ADR 0005 D4. It supplies no implemented `gatedCron` claim.

### Category composition

The context is Programme, with Access and Inbox policy records as document outputs.
`Docs` in `tooling/docs-check/read.ts` is the immutable map read by the existing document parser.
`inspectBoard` in `formal/w2-briefs/check.ts` maps `BoardInput` to `Diagnostics`.
`checkBriefShape(Docs, date)` returns strict diagnostic strings without I/O.
`inspectBoard(BoardInput { current, original, date })` adds preservation, issue-binding, owner-record and named-prerequisite checks.
Equality is exact ordered diagnostics and exact selected ledger projections.
Git, filesystem and console effects occur only at the executable control's edges.
The clock is supplied to the pure checks as a date.
No application wrapper, generic FP library, custom composition, functor or monad is introduced.
The eight standard custom-algebra laws are inapplicable because these are existing document arrows and ordinary array composition.

## Criteria

[criterion:W2-complete] All six briefs supply complete Scope, Files, Gate, Hand-off and checkpoint structure for their existing Sessions.

[criterion:W2-preserve] Existing Session identities, placement, estimates and runtime completion state remain. Real Session issue bindings are unique and complete.

[criterion:W2-policy] The independently reviewed eval baseline, permanent non-routing address reservation and first-matching-Rule decisions remain recorded.

[criterion:W2-prerequisite] Named future prerequisites remain declared. A document admission does not authorize implementation before those prerequisites hold.

### Formal claim

`Board.tla` chooses each of the 56 scoped Session handles.
Seven shapes cover complete structure, missing required fields, a missing checkpoint and a wrong admin layout.
Issue binding, preserved history, recorded policy, declared dependencies and completed prerequisites each have both Boolean values.
`Classify` computes exact documentation admission.
`Admit` cannot admit an incomplete, unbound, rewritten or unratified record.
`Start` separately requires the declared prerequisites to hold.
No fairness or liveness property is claimed.
The named negative removes completeness from `Classify` and must violate `AdmissionExact`.
The unchanged restored model must return the complete original state counts.

### Implementation correspondence

The executable `check.ts` calls the real `checkBriefShape` with current documents and the real London date.
It checks the selected BASE ledger projections, Session identities and actual issue numbers in the briefs.
The BASE control still returns the six overdue-stub diagnostics.
Removing one real Gate bullet gives its exact missing-Gate diagnostic.
Marking a future checkpoint complete gives the declared preservation refusal.
Removing DS-188 gives the declared missing-policy refusal.
Removing the eval and Rule decision rows gives their two independent missing-policy refusals.
Removing T42 from B19 gives the allocator-prerequisite refusal.
One combined altered-record control covers ledger cells, Session handles, issue bindings, duplicate issue ids, clock order, committed dates and document identity.
The object-path control rejects a singular retention field in either the Inbox brief or privacy schedule.
The canonical path-array field covers both an original document and its owned preview.
The document-event control rejects a message-only key that collapses two document deliveries.
Callback replay identity remains separate from per-document event identity.
The address-event control rejects the declared address fields in creation or rotation payloads.
The rotation event keeps its existing timestamp identity and locked security notice.
Every declared schema file has a separate handwritten replay migration inside its Session file fence.
Removing one declared Merchant migration makes the correspondence control refuse admission.
The checkpoint control derives required work classes from the Session file fences.
It rejects omitted migration, vocabulary, Door, Activity, job, UI, seed, test, screenshot, persona and documentation checkpoints.
Independent review still checks semantic applicability and the Service work that a path alone cannot classify.
The inherited-adapter control rejects removal of the env parser and adapter entrypoint from B16/S1.
B13 and ADR 0008 D1 own the future optional facade behavior. This document control does not execute that future adapter.
The page-fence control rejects missing locale or sidebar placement while preserving B06’s standalone gallery.
ADR 0023 D1, the existing proxyRoute and B06 own that route contract. Protocol callback paths retain their separate governing declarations.
Restoring the current document map returns an empty diagnostic list.
These controls supply the parsed facts represented by the model's Boolean projections.
They do not supply a universal natural-language interpretation.

The current approval records authorize the document changes. Independent semantic review checks the domain meaning and inherited contracts.
The model does not prove transfer scoring, Sankey arithmetic, Provider behavior, storage safety, Rule execution or address allocation.
Those future implementations retain their named direct tests and current proof obligations.
A declared dependency is distinct from a completed dependency.

## Governing records

The existing engineering ADRs remain byte-identical to their integrated BASE versions, except one added `Amended by: 0028` header line in ADR 0005 (ADR 0010 D6).
The board uses ADR 0010 D4's ratification process without changing Proposed status early.
ADR 0009 D5 governs field purpose and data minimisation.
ADR 0022 D1 governs retention declarations and the approved global reservation record.
The new ADRs 0027 and 0028 are scoped document outputs, not already implemented governing-record claims.
The board adds no authority to alter managed tools, gates, thresholds or proof deadlines.
The existing B03 preservation test keeps its historical baseline and all strict comparisons.
Its expected dependency projection adds only the exact W2 prerequisites that the briefs name: T43 for B14/S3, B18/S1 for B14/S4, B17/S1 and T43 for B15/S2, T45 for B16/S8b, T40 for B17/S3-S6, T44 for B17/S8, B14/S5, T33 and T43 for B18/S3, T46 for B18/S5, T45 for B18/S6, T33 for B19/S4, B11/S4, B16/S9 and T43 for B19/S5b, T42 for B19/S6-S7 and B16/S10 for B19/S7.
That verification-data correspondence is not a regenerated baseline or a weaker assertion.

### Verification

The proof artifacts are `formal/w2-briefs/Board.tla`, `formal/w2-briefs/Board.cfg`, `formal/w2-briefs/spec-drift.json` and `formal/w2-briefs/check.ts`.

Run `bun formal/w2-briefs/check.ts` as the explicit additional document-control gate at baseline and both review iterations.
Run its strict TypeScript check, current `astack check proof` and every normal profile/repository gate.
`spec-drift.json` binds each criterion to the executable controls.
Traceability proves links. It does not replace semantic review or runtime verification.
Independent Shipping covers the whole expanded specification with ALLOW/refusal walkthroughs and preservation evidence.
No hosted result, clean stop, readiness, merge or historical-resource recovery follows from this model alone.

B13/S3b and DS-169 assign canonical Ledger upsert extensions to B17/S3 and S4.
Their Files fences include the implementation and its existing behavior tests while Connections remains a caller of the published write contract.
The upsert-fence control rejects omission in either Session. It proves document correspondence, not future upsert behavior.

ADR 0009 D6 governs the independent Platform Admin route group.
An unonboarded AAL2 Platform Admin must not inherit B06’s personal sidebar redirect.
The path control checks the Platform Admin purpose before generic personal or gallery roots.
Its negative keeps the locale segment but moves admin routes beneath the onboarding sidebar.
Future B16/S8b and B18/S6 Gates verify the actual authority and no-redirect behavior.
The finite documentation model does not prove runtime authorization.

B07 assigns creation of the Transfer reference to B14/S1.
The inherited-field control refuses a document that calls that reference an existing B07 column.
It checks document ownership, not a future SQL migration.

ADR 0019 D8 assigns the unsubscribe protocol to the Fly API.
The protocol-fence control refuses an omitted HTTP handler, explicit mount or API behavior test.
This control does not claim future token, delivery or HTTP behavior.

B07 assigns the later Ledger-band Attachment column to B19/S1.
The inherited-effect control requires its declaration before the existing migration-pair and checkpoint checks run.
The column migration precedes Inbox creation. The Inbox schema declares the same-Space foreign key after its target exists.
No board control executes those future migrations or proves their PostgreSQL behavior.

B13 Open question 62 and DS-190 own the explicit HTTP composition crossing.
The HTTP-fence check follows declared route or webhook files before generic Session checks.
Its controls refuse omitted mounts in both webhook Sessions and removal of the governing crossing row.
These are document correspondence checks, not live HTTP results.

B07 assigns the deferred Transaction Merchant provenance columns to B18/S1.
The inherited-effect check requires their later Ledger declaration before generic migration pairing and checkpoint checks.
The column migration precedes Merchant creation. The target schema adds the global foreign key after its target exists.
This control does not execute PostgreSQL or establish runtime migration safety.

B06 and DS-163 assign Home Widget registration to the inherited Widget registry.
The registry-fence control refuses its omission while the future Gate preserves unrelated lane rows.
The board implements no Widget or rendered UI behavior.


B16/S10 and B17/S2 explicitly own the first callers of notifications.send and connections.syncPage.
DS-161 assigns each internal procedure to its owning context router. ADR 0006 D4 requires the jobs-only exception with no public descriptor.
An independent contract inventory requires the router, composed registration, exception file, task wrappers and Door checkpoint.
The control removes those files and checkpoint while preserving each declared internal contract. It checks exact refusals, then restores admission.
This inventory is separate from the Files list, so an incomplete fence cannot hide its required Door work.
Future Gates exercise routed and inline callers and internal-key refusals. Document checks do not prove future transport or authorization behavior.

The first-use package inventory declares package manifests, strict configuration, normal lock updates and first consumer dependency manifests.
Its representative removal control rejects an omitted owned configuration path and restores admission.
This inventory covers the named four package bootstraps, two later first consumers and eight audited package-setup Sessions. It makes no package runtime claim.
The notice control removes the B18/S7 `NOTICE.md` permission and checks its exact refusal.
A package manifest is not UI work, so it adds no UI checkpoint. A planted UI path in B15/S7 still requires that checkpoint.

The declared Activity-registration Session inventory retains each owning lane tuple and its Vocabulary checkpoint independently of file-derived applicability.
The EULA control removes both permissions while retaining its semantic registration contract and checks exact refusals.
B07 owns plain Activity tuples. No SQL CHECK, vocabulary() registration or new Activity value follows from this board correction.
A declared Session with no new type has no tuple append. Its conditional checkpoint states that limit.

The Cash Category database read belongs to B14/S3 and the declared Enrichment published reader. S2 receives a Category id as pure input.
The ownership and missing-reader controls reject both contradictions without executing future banking or Transfer behavior.

B17/S8 extends the canonical B08 snapshot task for adjustments and its affected Ledger tests. Its removal control rejects a missing inherited body.
This adds no task, balance derivation or adjustment-policy value.

The mandated logo codec Session permits its API manifest. Dependency-changing Sessions permit their normal lock updates.
The codec-manifest and renderer-lock controls reject missing permissions. This does not require a lock edit when the installation graph stays unchanged.
The independent offline existing-lock experiment fails frozen installation for an added external package and passes after a normal lock update. Workspace-only probes that returned success remain advisory.

Catalogue Sessions permit only their required lane-owned typed namespace registration. The named first Rule and Merchant owners remain explicit independently of catalogue-path inference.
The Rule index-removal control checks the permission. It proves no present MessageKey compiler result or future rendering behavior.

B15/S4 extends the existing Category drill-down through B09's one Transaction parser, its affected consumer, and B07's exported filter object and existing list/search path.
The fence covers their owned tests and Transaction Door. It adds no second parser, filter signature or Category policy. The absent key retains no narrowing.
The parser-removal control refuses the missing canonical consumer permission. No current or future UI/query runtime is claimed.

B15/S5 permits its dashboard manifest and normal lock updates for the already-declared Home dependencies, including sortable use.
The semantic Home obligation remains when both file clues are removed. Its control expects both refusals.
An unchanged graph requires no lock edit. No dependency/version substitute or actual package installation occurs in this board.

B19/S6 publishes the Ledger creation export required by B08 before its Inbox UI consumes it.
The file-fence control requires that contract and its owned behavior test independently of file-derived applicability.
Its planted controls remove the creation permission or the recorded crossing and verify their exact refusals.
Restoration admits the current document map. This control executes no Transaction creation or future database behavior.

B18/S8 extends the canonical global-search Merchant consumer that B09 assigns to Enrichment's published reader.
The file-fence control requires its consumer, affected tests and additive result composition independently of the declared Files clues.
Its planted controls remove the consumer permission or the recorded crossing and check their exact refusals.
Restoration admits the current map. The document controls establish no future search, Scope, transport or UI runtime behavior.

B16/S4 extends the canonical field-persistence acceptance test assigned by B13/S6 and ADR 0008 D7.
Its independent file-fence check requires that existing test before the adapter Session can be admitted.
The control removes its permission, checks the exact diagnostic and restores admission.
This checks the implementation boundary. It executes no future adapter, upsert or database behavior.

The six W2 briefs share one class preamble before their Session fences. It names six file classes that inherited records assign.
The classes are exact listings, test homes, seed rows, docs-of-record rows, dependencies, and Door and surface registration.
Each class names its governing record. It limits the edit to the Session's own lane section, rows or listing lines.
The class-permission control removes one class bullet from each brief and checks the six exact refusals.
Without the test-home class, the B15/S5 and B15/S6 Gates have no test home. The control also checks those two refusals.
The seed-lane check reads the loader list of `tooling/stack/render.ts` at the module edge.
A fenced seed path must be the fragment of the Session's lane. B10's reference and market generator paths are the exception.
Its control replaces one lane fragment with a per-Session file and checks the exact refusal.
The ADR-named test inventory holds each test path that a cited ADR names for an audited Session.
Its control removes the committed Salt Edge snapshot directory from B16/S4 and checks the exact refusal.
The surface-registration inventory holds the router, route, registry, parser and copy files of each audited Session. It also holds the paths that the repair retired.
Its control moves B17/S8 back to the Spine platform router and checks both exact refusals.
These controls check document correspondence. They execute no future test, seed, package or route behavior.
A Files line lists each repository path once. A Session whose fence holds a `provider_routes` row migration must hold no connect code, as REVIEW.md Market routes requires. B16/S7 holds the disabled GB launch row for that reason.
DS-208 exempts only the disabled `GB → saltedge` launch row from the market-review citation. A B16/S7 duty row holds that citation in the Gate, and a check holds the owner row.

The recorded-crossing inventory holds each audited Session that publishes or calls a contract of another context.
Each row names every contract file that the Session fence must hold, with one refusal for each missing file. A crossing row also names the context-map section 7 line that records it.
DS-180 lets B16 and B17 add Ledger write contracts in its form, so the B17/S2 row needs no context-map line. The B18/S7 row is a same-lane service file.
Its control removes one fence file and one context-map line and checks both exact refusals. A second control removes the B14/S5 read contract and checks its exact refusal.
The retired-statement table holds the statements that the repair removed because they contradict a governing record.
Its control puts the B14/S6 Space-alias statement back and checks the exact refusal.
These controls check document correspondence. They execute no future contract, crossing or Rule behavior.

The session-duty table holds each hand-off that an inherited brief, ADR or DS row gives to a W2 Session.
Each row names its Session, a scope and an anchor. The scope is the Session section with its contract row, its Gate or its Files line.
Its control removes two anchors and checks both exact refusals. A second control removes the B17/S3 first-sync Gate sentence and checks its exact refusal. The retired-statement control also puts the B14 recompute statement back and checks that refusal.
DS-192 to DS-195 record the crossings and the board decisions that these duties apply. The Lands cell of DS-192 names T37 (#308), because DS-192 gives T37 a row and its keys. A B16/S9 duty row and a decision-log check hold the lane C `fx` file and its registration in `namespaces.ts`, as DS-192 names that crossing. A B14/S1 duty row requires DS-207, which accepts `fx_spread_currency` as a column of `transfers`. Two duty rows give the `ledger.enrich` skip record to the B17/S8 fan-out and state it in B18 C-S3. DS-209 states that the `not_enabled` record covers only the runs that a sync starts. A B18/S3 duty row holds its citation, and a check holds the row. The retired-statement table holds the `created_at` anchor of the delivery retention, because DF-48 starts it at a terminal status. Two B16/S9 duty rows hold the CHECK that sets `finished_at` at each terminal status and its pgTAP control. T43 and T44 are named prerequisites, not completed work.
These controls check document correspondence. They execute no future consumer, callback, notice or sync behavior.

The inherited-question table holds each open question of an earlier brief or DS row that this expansion must carry.
The brief must name each question with its answer or its recorded default. DS-196 to DS-201 record the board answers.
Each row names an answer anchor, a settling row or a default, that must stand on one line with the question.
Its control removes one question from B17 and checks the exact refusal. A second control removes the B18 DS-200 bullet and checks its exact refusal.
The table also holds the B18 question on the S9 re-point of a locked `merchant_id`, with its recorded default. That default is no, as B07 Locked fields requires, and a B18/S9 duty row holds its Gate proof.
This control checks document correspondence. It decides no open question beyond the recorded board rows.

The retired-statement table also holds the statements that contradicted ADR 0005 D7, B06's logo component, B10's Flow type owner and the Inbox blocklist purpose.
DS-202 records the alignment of B17 to ADR 0005 D7. It changes no policy.
The control puts a B18 path and a domain-model cell back and checks both exact refusals.
The table also holds the `transaction.posted` producer of `rule.applied`. DS-204 records the owner's answer "Backfill only".
It also holds the three B19 HEIC conversion statements. DS-205 records the owner's answer that the Inbox refuses HEIC.
It also holds the B16/S6 call to an unnamed staging API. Two session-duty rows require DS-206's staging cron exception in that Gate and the DEPLOYMENT permission in that fence.
ADR 0028 amends ADR 0005 D4 with the `NECH_CRONS_ALLOWLIST` variable. Two duty rows hold the `gated-cron.ts` permission in the B16/S6 fence and the variable in its Gate. The ADR-named test inventory holds `gated-cron.test.ts` in that fence. A check holds ADR 0028 and the variable in DS-206, the `Amends:` line of ADR 0028 and the `Amended by: 0028` line of ADR 0005.
It also holds each `T45 (#371)` form, because DS-203 names #453, the TOTP-only sub-issue, as T45.
It also holds the stored refund match of B14 and DS-196, because the pure refund rule derives the match again.
It also holds the B18/S3 claim condition on the `payee_hints` answer, because S3 builds the recorded default.
It also holds the B16/S9 wait for the T37 copy file. S9 writes only the Spine rows that `main` registers at S9's last merge of `main`, and a session-duty row holds that Gate. T37 writes the `base_currency_changed` row only when T37 lands after S9, and the retired-statement table holds the old start anchor.
It also holds the B18 Router home question and the DS-200 clause that kept it open. DS-210 names router `merchants` as the one exception to DS-99 (1), and a check holds the row.
It also holds the owner reading of the PDF-metadata answer. B09 Open question 20 gives that answer to the board before B19/S3, and a session-duty row holds the S3 Gate start. A second row holds the owner reading in the S3 Gate proof sentence. A third row holds the DS-201 sentence whose subject read as "This brief".
It also holds the B14 Tag-write sentence whose subject read as B18/S3. applyRuleChanges is the subject of that sentence and of the sentences after it.
It also holds the B18 sentence that gave B18/S3 the Merchant columns and `display_name`, because B14/S5 adds them to the update path. Its control puts that sentence back and checks the exact refusal.
It also holds the `rules` column purpose that named future classification, because DS-204 applies a Rule only by a previewed run.
It also holds each sentence of this repair that calls a Rule run a backfill, because the glossary lists that word as an alias to avoid.

The landing-citation check reads each ADR Status line in the current documents. An ADR whose Status line names a W2 Block must be cited in that brief's ADRs cell.
The check found ADR 0027 and ADR 0022 in B19 and ADR 0019 and ADR 0028 in B16. The preamble then gives each Session its own landing clauses of those ADRs.
Three more retired statements hold ADR 0027's bare `D2`, B14's bare `D4` and B19's bare `D3`.
Its control removes the ADR 0027 citation from B19 and checks the exact refusal. This control does not stamp or land any ADR.

The named-prerequisite table holds each ticket or Session edge that the repair adds. Each edge must stand in the brief's Depends on cell and in the programme section 5 row.
T43 (#451), T44 (#452), T45 (#453) and T46 (#454) have programme section 6 rows. DS-195, DS-194, DS-203 and DS-200 record them.
Each `DS` row of the decision log must lie in an id block of `docs/product/pending/README.md`. The board block DS-201 to DS-240 holds the rows of this repair. No `DS` row cites an audit item id of the form `A1.<n>`.
Its control removes `T44 for S8` from the B17 Depends on cell and from its programme section 5 row and checks both exact refusals in order. A declared prerequisite is not a completed prerequisite.
Each qualified clause after the first `;` of a programme section 5 cell follows DS-96 (2): the order of the first Session it gates, Block references before tickets. Its control moves one B19 clause out of order and checks the exact refusal.
The B14 cell gives B18/S1 to S4 for the refund rule. A B14/S5 duty row holds the Gate sentence that S5 takes the Merchant columns through the in-Block order after S4 (DS-96 (1)).
The P50 and P85 forecast of programme section 4 is not refreshed by this repair. The committed dates stay unchanged.

## Owned shutdown-test arrangement

[criterion:W2-fixture] The shutdown test prepares its own configuration and SQL links without probing unrelated live host ports or discovering Docker volumes.
The existing render(): void closure remains a test-only I/O edge over the owned StackRepo root. It writes configuration and symlinks or propagates a filesystem defect.
The pure Programme carrier and inspectBoard composition remain unchanged. There is no new application abstraction, custom algebra, functor or monad.
All shutdown, purge, failure-retention and refusal assertions remain. The purge case makes unrelated Docker discovery unavailable before arrangement.
Its control must fail if the old stack-creation setup returns. A separate owned-listener replay and purge mutation establish host independence and retained subject sensitivity.
PrepareFixture abstracts the arrangement outcome over hostBusy FALSE and TRUE in a disjoint finite mode. FixtureSetupSucceeds requires the attempted owned preparation to succeed in either host state.
The negative restores a dependency on hostBusy. Existing document invariants remain unchanged. The original Classify omission mutation calibration stays retained.
No production stack CLI, port refusal, database behavior, resource grant or product runtime is changed. CI's exact original refusal remains unknown because its setup output was discarded.
