# 0010 — ADRs carry a status legend, an index, an amend/supersede convention, Landed ledgers and a landing block

- **Status:** Accepted · docs PR
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D7 (the programme kit), D14 (full kit incl. ADRs + `docs:check`), D55 (PR conventions), D65 (everything logged, any agent can resume), D72 (records describe Sumdoor only)
- **Amended:** 2026-10-08 by DZ-72 — §D8 citation forms and the Context table cite only Sumdoor's own material and external specifications; §D2 and §D6 add the `Amended:` header line for an owner decision that rewrites an unbuilt record in place
- **Builds on:** none — establishes the process every ADR from 0001 follows from its first version
- **Landed:** in part · B03 — §D7's gate as `docs:check` legs in `tooling/docs-check.test.ts` (B03/S1). `adr index` examines the index against the files, both Status copies, the *Lands* column and the *Reserved numbers* sentence (§D1, §D7). `adr headers` examines §D2's fields and order, §D5's `Landed:` forms and §D6's `Amended:` line. `adr citations` examines §D8's `ADR NNNN Dn`, `§Dn` and `D<n>` forms. `adr landed` examines §D5's rule that a Proposed record whose *Lands* block merged a session has a `Landed:` clause for it, and that a `none yet` clause names a session. `forbidden-words` examines §D7's alias rule. B25/S8 (#751) applies §D4. `formal/b25-s8-chatgpt-handshake/Handshake.tla` and `formal/b25-s8-chatgpt-handshake/Handshake.cfg` model the callback, consent, tool list and return to onboarding. `formal/b25-s8-chatgpt-handshake/spec-drift.json` links the tests to `formal/b25-s8-chatgpt-handshake/contract.md`. The negative control lists tools for an unapproved Scope. B21/S6 (#731) applies §D4 to bulk review. `formal/b21-s6-bulk-review/BulkReview.tla` and `formal/b21-s6-bulk-review/BulkReview.cfg` cover the selection, confirmation, retry and Undo. `formal/b21-s6-bulk-review/spec-drift.json` links each criterion to its tests. B25/S9 (#752, DS-384) records the public inventory check under §D4 in `formal/b25-s9-developers-docs/Inventory.tla`. The negative control admits a portal-only procedure when the snapshots agree. B21/S7 (#732) applies §D4 to pending edits. `formal/b21-s7-pending-carry/PendingCarry.tla` and `formal/b21-s7-pending-carry/PendingCarry.cfg` cover I1 and I5. `formal/b21-s7-pending-carry/spec-drift.json` links the tests to the contract. B23/S2 (#779) applies §D4 to the dated projection in `netWorthOf`. `formal/b23-s2-net-worth-history/History.tla` and `formal/b23-s2-net-worth-history/History.cfg` check coverage, signed groups, the previous Base currency and Scope. `formal/b23-s2-net-worth-history/spec-drift.json` links the contract to the service and Door tests. The negative control reveals Account ids without `accounts.read`. B21/S8 (#733) applies §D4 to I4. `formal/b21-s8-canonical-replay/CanonicalReplay.tla` and `formal/b21-s8-canonical-replay/CanonicalReplay.cfg` check expiry, canonical changes and the Salt Edge decision. `formal/b21-s8-canonical-replay/spec-drift.json` links the tests to the contract. B21/S9 (#734) applies §D4 to review counts and statement checks in PR #790. `formal/b21-s9-reconciliation-doors/Reconciliation.tla` and `formal/b21-s9-reconciliation-doors/Reconciliation.cfg` cover counts, marks and retry. `formal/b21-s9-reconciliation-doors/spec-drift.json` links `formal/b21-s9-reconciliation-doors/contract.md` to the tests. The negative control marks a mismatch. B16b/S3 (#793) applies §D4 to notice access and read status. `formal/b16b-s3-notification-centre/Centre.tla` and `formal/b16b-s3-notification-centre/Centre.cfg` check each Scope, atomic reads, retries and settings. The negative control shows detail without permission. `formal/b16b-s3-notification-centre/spec-drift.json` links each criterion to its tests.
- **Context:** — (programme-wide)

## Context

**What:** the one format every Sumdoor decision record uses, how a record moves from planned to built, how a built record is corrected without rewriting history, and the gate that keeps the index honest. **Why:** the programme is delivered by three concurrent agent sessions (D53) that cannot re-derive intent; a decision that is not citable by number is re-argued, and a record that cannot say which block built it is trusted when it should not be. **How:** fix the format once, before 0001 is written — in-place corrections signed by the session that made them, plan decisions and GitHub issues as the things an ADR implements — and make the `docs:check` legs that police it a B03 deliverable.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| `comonadhq/sumdoor` is a fresh orphan `main` holding `README.md` and `.gitignore`; `docs/adr/` does not exist | `ls <repo-root>` (2026-10-08) | 0001–0016 are written by one docs PR; none predates this format |
| The register is GitHub issues only: map issue `wayfinder:map`, blocks = milestones, sessions = issues labelled `block:B<nn>` | D6, D55, `docs/product/programme.md` §6 | an ADR implements plan decisions (`D<n>`) and decision-log rows (`DZ-<n>`), never a ticket system of its own |
| A Status kept in two places (the ADR header and its index row) drifts unless a gate compares them, and a Proposed record whose landing block has delivered a session reads as unbuilt unless it says what landed | `docs/adr/README.md` (preamble: both Status copies, the *Lands* column) | the `adr index` leg compares both Status copies; the `adr landed` leg reads the *Lands* column block by block against `git log` (B03; §D5, §D7) |
| A correction that leaves a decision intact has no decision to record; signing it with a new ADR number mints records that decide nothing | §D6 below; `REVIEW.md` §2.6 | in-place corrections are signed by the block/session that made them from the first record, so no record is ever retro-fitted |
| Every doc opens **What/Why/How**, British English, glossary terms verbatim, forbidden aliases gated | plan §Programme format; `docs/product/glossary.md` | applies to ADRs; the forbidden-word leg scans `docs/adr/**` |

## Decisions

### D1 — Titles are claims, numbers are permanent

An ADR file is `docs/adr/NNNN-kebab-claim.md`. Its H1 is `# NNNN — <claim>`: a sentence that is true once the decision is in force ("A transfer is a pair of legs … never a transaction"), never a noun phrase ("Transfers"). Numbers are allocated once, in `docs/adr/README.md`, and never reused; the docs PR allocates 0001–0016; a session that needs a number takes the next free one from the README's *Reserved numbers* sentence and writes its index row in the same PR.

### D2 — Header fields

Every ADR starts with this list, in this order:

```
- **Status:** Proposed · lands B<nn> | Accepted · B<nn> | Accepted · docs PR | Superseded by NNNN
- **Date:** YYYY-MM-DD
- **Deciders:** Alex (owner)
- **Implements:** D<n>[, DZ-<n>, …]                  ← plan decisions / decision-log rows this record turns into code
- **Amends:** NNNN — <what exactly changes>          ← optional; the amended ADR gains an "Amended by" line
- **Amended:** YYYY-MM-DD by DZ-<n> — <what>         ← optional; §D6, an owner decision that rewrote an unbuilt record in place
- **Builds on:** NNNN[, …]                           ← optional
- **Needs:** Alex — <question>                       ← optional; an owner ruling outstanding, interim default recorded
- **Landed:** none yet · B<nn> | in part · B<nn> — … ← §D5; appears once the landing block has a delivered session
- **Context:** <bounded context name(s)>             ← from docs/product/domain/context-map.md, or — for programme-wide
```

`Proposed · lands B<nn>` names the block (or a wave spine such as `W0 spine`) that lands it; a parenthetical may name secondary blocks (`Proposed · lands B02 (ladder B05; admin doors B18)`); the first-named block is the index's *Lands* value. `Accepted · B<nn>` is stamped by the PR of the block's **last** session (`B<nn>/S<n>`), followed by a `> **Note <date>, B<nn>/S<n> — what is behind this stamp**` block naming the PRs and commits so the stamp is never vacuous. Decisions that touch nothing in code are `Accepted · docs PR`. An ADR with a `Needs: Alex` line stays `Proposed` for that item and records the interim default.

### D3 — Body sections

`## Context` opens with a bold **What:** / **Why:** / **How:** paragraph, then a *Verified today* table (`Fact | Where | Consequence`, every row a `file:line`, command or external-specification citation per §D8), then the decision sentences that drive the record → `## Decisions` (numbered `### Dn — <assertion>`, one decision each, citable as `ADR NNNN Dn`; each names the plan decision or invariant it implements) → `## Consequences` (easier / harder / forbidden / migrations / **tests that prove it** — named test files or pgTAP cases, never "will be tested") → `## Alternatives considered` (each with the reason it lost) → optional `## Open questions` (each with a default and a decide-by block, and either a wayfinder ticket `T<n>` / `R<n>` / `G<n>` / `P<n>` — G-tickets are mirrored in `docs/product/decision-log.md` §2 — or the landing brief's Open questions).

### D4 — A record is ratified on merge and accepted when its decisions are built

Engineering ADRs are ratified by Alex on merge of the docs PR that adds them; they are `Proposed` from that moment and may be built. `Accepted` means every `Dn` is on `main` and exercised by a suite, not that the last screen calling it exists; a brief's *Definition of done* names which session stamps it. Screens and later blocks that merely consume an accepted decision are recorded in the ledger (§D5) and do not move the status.

> **Note 2026-11-03, B03/S1 — preservation proof for the adoption procedure.**
> Source: the owner-approved installation transition of ADR 0026 and `formal/adoption/contract.md`.
> The decisions above and below remain unchanged. The following evidence checks the preservation procedure of §D6.

#### Formal claim

For B03, `formal/b03/B03.tla` and `formal/b03/B03.cfg` check ordered failure accumulation, independent clauses, dependency inversion, routing, and selected preservation.
`formal/b03/spec-drift.json` links the corresponding normal implementation controls.

For B06/S3, `formal/b06-gallery/GalleryGates.tla` and `formal/b06-gallery/GalleryGates.cfg` check `ProductionRequiresAdmin`, `GalleryTokenSetComplete`, and `ChartMotionGuarded`.
`formal/b06-gallery/spec-drift.json` links the corresponding implementation controls.

For B06/S4, `formal/b06-shell/ShellI18n.tla` and `formal/b06-shell/ShellI18n.cfg` check `StrictOutsideProduction`, `MissingMessageNeverShowsKey`, and `MfaRequiredRedirectsToVerify`.
`formal/b06-shell/spec-drift.json` links the corresponding implementation controls.

For B06/S4b, `formal/b06-tables/TableSettings.tla` and `formal/b06-tables/TableSettings.cfg` check `AmountFloorPreserved`, `StickyPrefixLocked`, and `DragNeverTriggersRowClick`.
`formal/b06-tables/spec-drift.json` links the corresponding implementation controls.

For B06/S5, `formal/b06-onboarding/OnboardingFlow.tla` and `formal/b06-onboarding/OnboardingFlow.cfg` check `UnonboardedAlwaysRedirected`, `UnsafeNextDropped`, `OnboardedRequiresCountryAndCurrency`, and `PrivateBroadcastIsolated`.
`formal/b06-onboarding/spec-drift.json` links the corresponding implementation controls.

For B05/S6, `formal/b05-developer/DeveloperCredentials.tla` and `formal/b05-developer/DeveloperCredentials.cfg` check `NoUnauditedCommit`, `RevokedNeverCached`, `SecretNeverVisibleWhenRevoked`, `NoForeignCredentialAccess`, and `Aal2RequiredForPrivilegedWrite`.
`formal/b05-developer/spec-drift.json` links the corresponding implementation controls.

For S0 — money module (P7), `formal/p7-money/MoneyKernel.tla` and `formal/p7-money/MoneyKernel.cfg` check `AllocationSumExact`, `ConversionWithinSafeBound`, `NoAmountInError`, and `DecimalRoundTripExact`.
`formal/p7-money/spec-drift.json` links the corresponding implementation controls.

For S0 — T28 Read<T> and Reason in `packages/permissions`, `formal/t28-read/ReadEnvelope.tla` and `formal/t28-read/ReadEnvelope.cfg` check `AbsenceCarriesNoData`, `NotEnabledReasonBounded`, `ReasonInCanonicalTuple`, and `TuplePreserved`.
`formal/t28-read/spec-drift.json` links the corresponding implementation controls.

`formal/adoption/Adoption.tla`, with `formal/adoption/Adoption.cfg`, checks `Admission`, `HistoryPreserved`, and `InstallationAuthorized`.
The bounded procedure represents one candidate and one authorised installation transition.
It preserves the existing review history and refuses a fresh run after evidence drift or damage.
The model abstracts actual file bytes into preservation comparisons and external checks into Boolean outcomes.
It does not prove the truth of those external checks or the complete ADR status lifecycle.

For T42 (#392), `formal/s0-t42-inbox-address-reservation/Reservation.tla` and `formal/s0-t42-inbox-address-reservation/Reservation.cfg` check `Exclusive`, `Permanent`, `Atomic`, `Bounded` and `PrivateEvents`.
`formal/s0-t42-inbox-address-reservation/spec-drift.json` links the controls.

For P8 (#170), `formal/s0-p8-transfer-dedup-goldens/TransferDedup.tla` and `formal/s0-p8-transfer-dedup-goldens/TransferDedup.cfg` test `Admissible`, `UniqueBest`, `BoundedCost` and `DuplicateScope`.
The control list is in `formal/s0-p8-transfer-dedup-goldens/spec-drift.json`.

For P10 (#172), `formal/s0-p10-sankey-balancing-proof/SankeyBalance.tla` and `formal/s0-p10-sankey-balancing-proof/SankeyBalance.cfg` check `GlobalBalance`, `Conservation`, `PositiveWidths` and `Acyclic`.
The tests link to the criteria in `formal/s0-p10-sankey-balancing-proof/spec-drift.json`.

For B16b/S1 (#658), `formal/b16b-s1-notification-core/Outbox.tla` and `formal/b16b-s1-notification-core/Outbox.cfg` check `AtomicNotice`, `CommitOrder`, `SingleLeader`, `SpaceChannel` and `TerminalTime`.
The tests link to the criteria in `formal/b16b-s1-notification-core/spec-drift.json`.

For B16b/S2 (#659), `formal/b16b-s2-email-channel/Delivery.tla` and `formal/b16b-s2-email-channel/Delivery.cfg` check `CommittedSend`, `SingleClaim`, `FrozenGroup`, `SameRequest`, `BeforeDeadline`, `BoundedRetries` and `TerminalTime`.
The tests link to the criteria in `formal/b16b-s2-email-channel/spec-drift.json`.

For B14/S1 (#393), `formal/b14-s1-transfer-pairs/TransferPairs.tla` and `formal/b14-s1-transfer-pairs/TransferPairs.cfg` check `TypeOK`, `SameSpace`, `ExactLinks`, `CanonicalLegs` and `SingleFee`.
The criteria and tests are in `formal/b14-s1-transfer-pairs/spec-drift.json`.

For S0 (#440), `formal/s0-provider-webhooks/Callbacks.tla` and `formal/s0-provider-webhooks/Callbacks.cfg` check `TypeOK`, `ServiceOnly`, `StoreOnce` and `ResendOnly`.
`formal/s0-provider-webhooks/spec-drift.json` links the criteria to the tests.

For B14/S3 (#395), `formal/b14-s3-transfer-detection/Detection.tla` and `formal/b14-s3-transfer-detection/Detection.cfg` check `TypeOK`, `ExactLinks`, `Canonical`, `KeptLeg`, `BalanceDelivery`, `SpreadOwnership` and `ReplaySafe`.
The criteria and tests are in `formal/b14-s3-transfer-detection/spec-drift.json`.

DS-408 (#391) updates the DS-407 model in `formal/s0-ci-shard-scaling/ShardScaling.tla` and `formal/s0-ci-shard-scaling/ShardScaling.cfg`.
The workflow and full plan must agree on four unit shards and eight DB shards.
Each file goes to one shard in its pool. `formal/s0-ci-shard-scaling/spec-drift.json` links the plan, workflow, inventory and budget tests.

For S0 (#439), `formal/s0-realtime-key-only/Broadcast.tla` and `formal/s0-realtime-key-only/Broadcast.cfg` check `SingleSource`, `FailClosed`, `KeyOnly` and `SpacePrivacy`.
The criteria and tests are in `formal/s0-realtime-key-only/spec-drift.json`.

For B14/S4 (#396), `formal/b14-s4-refunds/Refunds.tla` and `formal/b14-s4-refunds/Refunds.cfg` check `TypeOK`, `KindPolicy`, `SplitPolicy`, `RateOwnership`, `LockPreserved` and `ReplaySafe`.
The criteria and tests are in `formal/b14-s4-refunds/spec-drift.json`.

For B14/S5 (#397), `formal/b14-s5-rules/Rules.tla` and `formal/b14-s5-rules/Rules.cfg` check `TypeOK`, `FirstMatch`, `Protected`, `RevisionBound`, `AtomicRun` and `UndoSafe`.
The criteria and tests are in `formal/b14-s5-rules/spec-drift.json`.

For B19/S1 (#439), `formal/b19-s1-inbox-schema/Inbox.tla` and `formal/b19-s1-inbox-schema/Inbox.cfg` check `TypeOK`, `StableIdentity`, `SameSpace`, `SingleLink` and `ManualUndo`.
The matrix in `formal/b19-s1-inbox-schema/spec-drift.json` links each criterion to its tests.

For B19/S2 (#440), `formal/b19-s2-inbound-webhook/Inbound.tla` and `formal/b19-s2-inbound-webhook/Inbound.cfg` check `TypeOK`, `VerifyFirst`, `CurrentOnly`, `StoreOnce`, `Response` and `CallbackOnly`.
The matrix in `formal/b19-s2-inbound-webhook/spec-drift.json` links each criterion to its tests.

For B19/S3 (#441), `formal/b19-s3-inbox-ingest/Ingest.tla` and `formal/b19-s3-inbox-ingest/Ingest.cfg` check `TypeOK`, `CheckedFirst`, `Durable`, `Provenance` and `DistinctEvents`.
The matrix in `formal/b19-s3-inbox-ingest/spec-drift.json` links each criterion to its tests.

For B19/S4 (#442), `formal/b19-s4-documents-extract/Extraction.tla` and `formal/b19-s4-documents-extract/Extraction.cfg` check `TypeOK`, `OwnSpace`, `StopEarly`, `OneFallback`, `KeepOriginal` and `KnownScale`.
The matrix in `formal/b19-s4-documents-extract/spec-drift.json` links each criterion to its tests.

For B14/S6 (#398), `formal/b14-s6-transfers-similar/Review.tla` and `formal/b14-s6-transfers-similar/Review.cfg` check `TypeOK`, `PairVisible`, `RejectionRemembered`, `Estimate`, `ExactSelection` and `SpaceBound`.
The criteria and tests are in `formal/b14-s6-transfers-similar/spec-drift.json`.

For B19/S4b (#443), `formal/b19-s4b-extraction-cascade/ExtractionCascade.tla` and `formal/b19-s4b-extraction-cascade/ExtractionCascade.cfg` check `TypeOK`, `OwnSpace`, `Threshold`, `KeepValid`, `Selective` and `CommitOnce`.
The matrix in `formal/b19-s4b-extraction-cascade/spec-drift.json` links each criterion to its tests.

For B14/S7 (#399), `formal/b14-s7-parity/Parity.tla` and `formal/b14-s7-parity/Parity.cfg` check `TypeOK`, `PairVisibility`, `ConfirmOnce`, `SameDeletion` and `SpaceBound`.
The criteria and tests are in `formal/b14-s7-parity/spec-drift.json`.

For B19/S5 (#444), `formal/b19-s5-matching-scorer/InboxScorer.tla` and `formal/b19-s5-matching-scorer/InboxScorer.cfg` check `TypeOK`, `Bounded`, `WithholdMissing`, `Threshold` and `Reviewed`.
The matrix in `formal/b19-s5-matching-scorer/spec-drift.json` links each criterion to its tests.

For B19/S5b (#445), `formal/b19-s5b-matching/InboxMatching.tla` and `formal/b19-s5b-matching/InboxMatching.cfg` check `TypeOK`, `ExplicitLink`, `SingleLink`, `EligibleOnly`, `Bounded` and `Stable`.
The matrix in `formal/b19-s5b-matching/spec-drift.json` links each criterion to its tests.

For B15/S1 (#401), `formal/b15-s1-report-projections/ReportProjection.tla` and `formal/b15-s1-report-projections/ReportProjection.cfg` test `TypeOK`, `OwnSpace`, `EligibleOnly`, `Conservation`, `OneResidual` and `Exact`.
The matrix in `formal/b15-s1-report-projections/spec-drift.json` links each criterion to its tests.

For B19/S6 (#446), `formal/b19-s6-inbox-ui/InboxUI.tla` and `formal/b19-s6-inbox-ui/InboxUI.cfg` check `TypeOK`, `Authorised`, `Atomic`, `AfterCommit`, `OwnerOnly`, `PrivateRotation`, `SenderPrivacy` and `EmailOnly`.
The matrix in `formal/b19-s6-inbox-ui/spec-drift.json` links each criterion to its tests.

For B15/S2 (#402), `formal/b15-s2-rollups/Rollup.tla` and `formal/b15-s2-rollups/Rollup.cfg` check `TypeOK`, `OwnSpace`, `Fresh`, `Equivalent`, `Atomic` and `Retry`.
The matrix in `formal/b15-s2-rollups/spec-drift.json` links each criterion to its tests.

For B19/S7 (#447), `formal/b19-s7-retention/Retention.tla` and `formal/b19-s7-retention/Retention.cfg` check `TypeOK`, `ScopedRead`, `Confirmed`, `PreserveLink`, `FilesFirst`, `AuditOnce` and `OnlyPending`.
The matrix in `formal/b19-s7-retention/spec-drift.json` links each criterion to its tests.

For B15/S3 (#403), `formal/b15-s3-sankey/Chart.tla` and `formal/b15-s3-sankey/Chart.cfg` test `TypeOK`, `Privacy`, `Parity`, `Roving` and `Motion`.
The matrix in `formal/b15-s3-sankey/spec-drift.json` links each criterion to its tests.

For B15/S4 (#404), `formal/b15-s4-flow/Flow.tla` and `formal/b15-s4-flow/Flow.cfg` check `TypeOK`, `Privacy`, `Identity`, `ReadBack`, `Drill` and `Category`.
The matrix in `formal/b15-s4-flow/spec-drift.json` links each criterion to its tests.

For B21/S1 (#726), `formal/b21-s1-pure-scorer/DuplicateScorer.tla` and `formal/b21-s1-pure-scorer/DuplicateScorer.cfg` check `Isolation`, `Precedence`, `ReviewFloor`, `Symmetry` and `Separation`.
The matrix in `formal/b21-s1-pure-scorer/spec-drift.json` links each criterion to its tests.

For B21/S2 (#727), `formal/b21-s2-dedup-goldens/DuplicateEvaluation.tla` and `formal/b21-s2-dedup-goldens/DuplicateEvaluation.cfg` check `RejectInvalid`, `IndependentFloors`, `OnlyIds` and `ExitStatus`.
The matrix in `formal/b21-s2-dedup-goldens/spec-drift.json` links each criterion to its tests.

For B15/S5 (#405), `formal/b15-s5-home/Home.tla` and `formal/b15-s5-home/Home.cfg` cover the first render, device privacy and report isolation.
The matrix in `formal/b15-s5-home/spec-drift.json` links the criteria to tests.

For B15/S6 (#406), `formal/b15-s6-reports/Reports.tla` and `formal/b15-s6-reports/Reports.cfg` cover report access and graph balance.
The matrix in `formal/b15-s6-reports/spec-drift.json` links each criterion to its tests.

For B21/S3 (#728), `formal/b21-s3-duplicate-candidates/StatementOverlap.tla` and `formal/b21-s3-duplicate-candidates/StatementOverlap.cfg` check read access, current evidence, replay and history notices.
The matrix in `formal/b21-s3-duplicate-candidates/spec-drift.json` links each criterion to its tests.

For B15/S7 (#407), `formal/b15-s7-lane-smoke/Smoke.tla` and `formal/b15-s7-lane-smoke/Smoke.cfg` cover sign-in, replay, access, balance and cleanup.
The matrix in `formal/b15-s7-lane-smoke/spec-drift.json` links each criterion to its tests.

For B21/S4 (#729), `formal/b21-s4-confirmed-merge/ConfirmedMerge.tla` and `formal/b21-s4-confirmed-merge/ConfirmedMerge.cfg` cover access, the preview, the original receipt and one Undo.
The matrix in `formal/b21-s4-confirmed-merge/spec-drift.json` links each criterion to its tests.

For B25/S1 (#744), `formal/b25-s1-dcr-hardening/Dcr.tla` and `formal/b25-s1-dcr-hardening/Dcr.cfg` check registration, redirects and expiry.
Three IPs share two places per minute. Two IPs can reach call 11. One client can request consent, exchange a code and rotate once.
The model advances time between requests. Only a static client can use its registration at or after the cutoff.

For B20/S1 (#756), `formal/b20-s1-recurring-detector/Detector.tla` and `formal/b20-s1-recurring-detector/Detector.cfg` check I8.
The matrix in `formal/b20-s1-recurring-detector/spec-drift.json` links the rules to tests.

For B25/S2 (#745), `formal/b25-s2-api-keys-polish/KeyTools.tla` and `formal/b25-s2-api-keys-polish/KeyTools.cfg` check one key with two tools.
Only an owner with AAL2 can edit an active key in the same Space. Each MCP request uses the current selection.
Creation sends one security email. An edit cannot change the Scopes or send a second email.

For B25/S7 (#750), `formal/b25-s7-mcp-resources-prompts/Catalogue.tla` and `formal/b25-s7-mcp-resources-prompts/Catalogue.cfg` model two Spaces, two reads and one write.
A resource needs one read. A prompt needs both reads. Each request uses the current Scopes and disabled tools.

For B21/S5 (#730), `formal/b21-s5-review-queue/ReviewQueue.tla` and `formal/b21-s5-review-queue/ReviewQueue.cfg` cover counts, access, confirmation, dismissal and Undo.
The matrix in `formal/b21-s5-review-queue/spec-drift.json` links each criterion to its tests.

For B20/S2 (#757), `formal/b20-s2-events-tolerances/Lifecycle.tla` and `formal/b20-s2-events-tolerances/Lifecycle.cfg` check I8.
The matrix in `formal/b20-s2-events-tolerances/spec-drift.json` links the rules to tests.

For S0, CI noise, `formal/s0-ci-noise/CiNoise.tla` and `formal/s0-ci-noise/CiNoise.cfg` check `OnlyStepsFail`, `SlowStepFails` and `SlowRunWarns` for the duration budget.
They check `KeptReservations`, `StackPortsFree` and `SecondStackRefused` for the ports of the local stack.
They check `MainMoveIgnored` and `ScopeHoleFails` for the base of the proof.
The matrix in `formal/s0-ci-noise/spec-drift.json` links each criterion to its tests.

For S0, deploy build, `formal/s0-deploy-build/DeployBuild.tla` and `formal/s0-deploy-build/DeployBuild.cfg` check `DefectStops`, `UnknownDiffBuildsAll`, `UnreadPathBuildsNothing`, `SkippedJobPasses`, `SkippedBuildStops` and `CancelledJobStops`.
The matrix in `formal/s0-deploy-build/spec-drift.json` links each criterion to its tests.

For B20/S3 (#758), `formal/b20-s3-recurring-storage/Storage.tla` and `formal/b20-s3-recurring-storage/Storage.cfg` check replay.
The matrix in `formal/b20-s3-recurring-storage/spec-drift.json` links the checks to the Space, invoice and membership rules.

#### Category composition

For Session bookkeeping, `checkSessionLog` maps parsed documents and readonly commit history to ordered diagnostics without effects.
`tooling/ledger.test.ts` is its existing compiled typed witness.
It uses structural equality and introduces no custom composition, functor, or monad.

For B03, `checkHeaders` maps `Docs` to ordered diagnostics without effects.
The typed witness is `tooling/docs-check.test.ts`.
The selected model is `formal/b03/B03.tla` with `formal/b03/B03.cfg`.
`formal/b03/spec-drift.json` links the implementation controls.
This pure arrow uses structural equality and ordinary function composition.
It introduces no custom composition, functor, or monad.

`adoptionDecision` maps `AdoptionEvidence` to `AdoptionDecision` as a pure typed function.
It uses structural equality and has no I/O effects.
There is no custom composition or monadic carrier.
`tooling/proof-adoption.test.ts` supplies the typed witness and executable controls.
`proof.json` records which laws apply.

For the wave Windows, `checkBriefShape` maps `Docs` and a date to ordered diagnostics without effects.
`tooling/docs-check.test.ts` is its existing compiled typed witness.
It uses structural equality and introduces no custom composition, functor, or monad.

For the B04 chain of DZ-94, `parseGraph` maps the programme, the briefs and `RULES` to a `Graph` without effects.
`tooling/forecast/graph.test.ts` is its existing compiled typed witness.
It uses structural equality and introduces no custom composition, functor, or monad.

For the B05/S2 doors registry, `buildRegistry` maps a tRPC router to the ordered `Door` list without effects, or it throws one `Error` at boot.
`restInput` maps a `Door` and the `RestParts` of one request to a `RestInput` value without effects.
`apps/api/src/api/translate.test.ts` is their compiled typed witness.
They use structural equality and introduce no custom composition, functor, or monad.

For B05/S2b, `portalOnlyProblems` maps the `PortalOnlyRow` list to ordered problem strings without effects.
`postQueryPaths` maps the registry document to the tRPC paths of the Doors whose REST method is POST, without effects.
`packages/permissions/src/verify.test.ts` and `apps/dashboard/src/trpc/links.test.ts` are their compiled typed witnesses.
They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-14, S0 — the review loop of DZ-95.**
> Source: ADR 0027 D3, `formal/review-loop/contract.md` and PR #459.
> `proofScope` maps `ChangedPaths` to a `ProofScope` without effects.
> `tooling/proof-scope.test.ts` is its compiled typed witness.
> It uses structural equality and introduces no custom composition, functor, or monad.

For the test cuts, `diffModels` maps the table models of the stack and of the derived files to ordered differences without effects.
`tooling/stack/schema-drift.test.ts` is its existing compiled typed witness.
It uses structural equality and introduces no custom composition, functor, or monad.

For B06/S3, `canAccessDesignSystem` maps `DesignSystemAccessInput` to a gallery access decision without effects, and `shouldAnimateChart` maps `ChartMotionState` to a chart animation flag without effects.
`apps/dashboard/src/components/design-system/access.test.ts`, `apps/dashboard/src/components/design-system/token-set-diff.test.tsx`, and `packages/ui/src/charts/charts.test.tsx` are their compiled typed witnesses.
The selected model is `formal/b06-gallery/GalleryGates.tla` with `formal/b06-gallery/GalleryGates.cfg`, checking `ProductionRequiresAdmin`, `GalleryTokenSetComplete`, and `ChartMotionGuarded`.
`formal/b06-gallery/spec-drift.json` links the implementation controls.
They use structural equality and introduce no custom composition, functor, or monad.

For B06/S4, `messageStrictness` maps deployment environment input to a strict-mode flag without effects, `pageMessageHandlers` maps strictness configuration to message handlers without I/O effects, and `proxyRoute` maps request URLs and auth/MFA flags to a `ProxyRoute` decision without effects.
`packages/i18n/src/runtime.test.ts`, `packages/i18n/src/catalogue.test.ts`, `apps/dashboard/src/i18n/client-provider.test.tsx`, `tooling/lint/copy-literals.test.ts`, and `apps/dashboard/src/proxy.test.ts` are their compiled typed witnesses.
The selected model is `formal/b06-shell/ShellI18n.tla` with `formal/b06-shell/ShellI18n.cfg`, checking `StrictOutsideProduction`, `MissingMessageNeverShowsKey`, and `MfaRequiredRedirectsToVerify`.
`formal/b06-shell/spec-drift.json` links the implementation controls.
They use structural equality and introduce no custom composition, functor, or monad.

For B06/S4b, `readTableSettings`, `sanitizeTableSettings`, `computeStickyOffsets`, `reorderColumnOrder`, and `computeColumnScrollTarget` map table column settings, widths, orders, and scroll positions to validated layout values without effects.
`apps/dashboard/src/lib/table-settings.test.ts`, `apps/dashboard/src/hooks/use-sticky-columns.test.ts`, `apps/dashboard/src/hooks/use-table-dnd.test.ts`, and `apps/dashboard/src/hooks/use-table-scroll.test.ts` are their compiled typed witnesses.
The selected model is `formal/b06-tables/TableSettings.tla` with `formal/b06-tables/TableSettings.cfg`, checking `AmountFloorPreserved`, `StickyPrefixLocked`, and `DragNeverTriggersRowClick`.
`formal/b06-tables/spec-drift.json` links the implementation controls.
They use structural equality and introduce no custom composition, functor, or monad.

For B06/S5, `parseSpaceBroadcastEvent`, `sanitizeOnboardingNext`, `pickSuggestedCountry`, `deriveLocaleAndTimezone`, and `resolveOnboardingRedirect` map broadcast payloads, redirect parameters, country headers, and onboarding timestamps to validated outputs without effects.
`apps/dashboard/src/hooks/use-realtime.test.ts`, `apps/dashboard/src/lib/search-params/onboarding.test.ts`, `apps/dashboard/src/lib/onboarding/country-suggestions.test.ts`, and `apps/dashboard/src/lib/onboarding/require-onboarded.test.ts` are their compiled typed witnesses.
The selected model is `formal/b06-onboarding/OnboardingFlow.tla` with `formal/b06-onboarding/OnboardingFlow.cfg`, checking `UnonboardedAlwaysRedirected`, `UnsafeNextDropped`, `OnboardedRequiresCountryAndCurrency`, and `PrivateBroadcastIsolated`.
`formal/b06-onboarding/spec-drift.json` links the implementation controls.
They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-24, S0 — provider deferral and Notification core split (DZ-99).**
> Source: DZ-99, `formal/provider-deferral/contract.md` and PR #464.
> `parseGraph` maps the programme, the block briefs and `RULES` to a `Graph` without effects.
> `tooling/forecast/graph.test.ts` is its compiled typed witness.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-11-24, B06/S1b — financial presentation primitives.**
> Source: B06/S1b, #213 and `formal/ui-primitives/contract.md`.
> `formatAmount` maps `MoneyFormat` inputs to formatted parts without effects, and `ReadValue` maps `Read` inputs to state markup without financial I/O.
> `packages/ui/src/components/read.test.tsx` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-24, B05/S3 — OAuth 2.1 authorization server lifecycle.**
> Source: B05/S3, #198, PR #467 and `formal/b05-oauth/contract.md`.
> `isAllowedRedirectUri`, `matchesRegisteredRedirect`, and `isAllowedOAuthOrigin` map redirect strings and Origins to booleans without effects.
> `apps/api/src/__tests__/oauth-allowlist.test.ts` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-24, B05/S4 — MCP stateless handler, visibility guard, and destructive confirm tokens.**
> Source: B05/S4, #199 and `formal/b05-mcp/contract.md`.
> `truncateListResponse`, `sanitizeOutput`, and `resolveNameOrId` are pure functions without I/O effects.
> `apps/api/src/mcp/limits.test.ts` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-24, B06/S2 — brand assets, components, email mirror, and CLI banner.**
> Source: B06/S2, #202 and `formal/b06-brand/contract.md`.
> `formatBanner`, `Mark`, `Wordmark`, and `Lockup` are pure functions without I/O effects.
> `packages/cli/src/brand.test.ts` and `packages/ui/src/components/logo.test.tsx` are their compiled typed witnesses.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-25, B05/S6 — developer credentials and privileged audit refusal.**
> Source: B05/S6, #212, PR #484 and `formal/b05-developer/contract.md`.
> `classifyApiKey`, `scopesForSelection`, and `expiryIsoFromPreset` map `ScopePreset` and key metadata to `ApiKeyLifecycle` and scope lists without I/O effects.
> `apps/dashboard/src/components/developer/scope-presets.test.ts` is their compiled typed witness.
> The selected model is `formal/b05-developer/DeveloperCredentials.tla` with `formal/b05-developer/DeveloperCredentials.cfg`, checking `NoUnauditedCommit`, `RevokedNeverCached`, `SecretNeverVisibleWhenRevoked`, `NoForeignCredentialAccess`, and `Aal2RequiredForPrivilegedWrite`.
> `formal/b05-developer/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-25, S0 — money module (P7).**
> Source: P7, #169 and `formal/p7-money/contract.md`.
> `allocate`, `convert`, `roundHalfEven`, `decimalToMinor`, and `minorToDecimal` map integer minor units, weights, decimal rates, and currency exponents to exact integer or canonical decimal results, throwing `MoneyError` with `MoneyErrorCode` on invalid inputs without I/O effects.
> `packages/ledger/src/money/money.test.ts` is their compiled typed witness.
> The selected model is `formal/p7-money/MoneyKernel.tla` with `formal/p7-money/MoneyKernel.cfg`, checking `AllocationSumExact`, `ConversionWithinSafeBound`, `NoAmountInError`, and `DecimalRoundTripExact`.
> `formal/p7-money/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-25, S0 — T28 Read<T> and Reason.**
> Source: T28, #299 and `formal/t28-read/contract.md`.
> `ReadValue` maps `Read<T>` values backed by `READ_REASONS` and `NOT_ENABLED_REASONS` to pure JSX markup without I/O effects.
> `packages/permissions/src/read.test.ts` and `packages/ui/src/components/read.test.tsx` are their compiled typed witnesses.
> The selected model is `formal/t28-read/ReadEnvelope.tla` with `formal/t28-read/ReadEnvelope.cfg`, checking `AbsenceCarriesNoData`, `NotEnabledReasonBounded`, `ReasonInCanonicalTuple`, and `TuplePreserved`.
> `formal/t28-read/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-25, B04/S3 + T30 — Trigger jobs model, fx_rates, inline fx.daily, and explicit-transaction binding.**
> Source: B04/S3, #192, #301 and `formal/b04-jobs/contract.md`.
> `resolveDispatchMode`, `inspectPayloadSchema`, `isCronEnabled`, and `buildFxDailyRows` map task descriptors, Zod schemas, cron env flags, and ECB rate publications to validated dispatch modes, diagnostics, booleans, and `fx_rates` insert rows without I/O effects.
> `apps/api/src/services/jobs/dispatch.test.ts`, `packages/jobs/src/payloads.test.ts`, `apps/jobs/src/gated-cron.test.ts`, `apps/jobs/src/queues.test.ts`, and `apps/api/src/services/fx/__tests__/fx.daily.test.ts` are their compiled typed witnesses.
> The selected model is `formal/b04-jobs/JobsDispatch.tla` with `formal/b04-jobs/JobsDispatch.cfg`, checking `NoInlineRoutedInProdWithoutKey`, `NoCallApiInsideExplicitTx`, `NoDispatchBeforeCommit`, `CronRunsOnlyWhenExactTrue`, and `DbLimitBounded`.
> `formal/b04-jobs/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-25, B05/S5 — strict four-door parity, `@sumdoor/cli` stub, and MCP connector contract.**
> Source: B05/S5, #200 and `formal/b05-cli/contract.md`.
> `evaluateDoorParity` maps `ProcedureSummary` lists, `PORTAL_ONLY` rows, and `CLI_COMMANDS` entries to `ParityResult` verdicts, static I13 diagnostics, and Space-state opt-out sets without I/O effects.
> `tooling/parity/doors.test.ts` is its compiled typed witness.
> The selected model is `formal/b05-cli/CliAuthAndParity.tla` with `formal/b05-cli/CliAuthAndParity.cfg`, checking `NoTokenStoredOnInvalidCallback`, `NoExpiredTokenSent`, and `ParityVerdictSound`.
> `formal/b05-cli/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-11-26, B10/S1 — Categories, provider category mappings, multi-market schema, and `util.tax_year`.**
> Source: B10/S1, #287 and `formal/b10-categories-schema/contract.md`.
> `categories`, `categoryMappings`, `countryProfiles`, `accountKindLabels`, `accountWrappers`, and `taxRules` with `CategoryFlowTypeDefault` and `TaxRuleKind` map SQL catalog CHECK constraints and table shapes to pure Drizzle schema definitions without I/O effects.
> `packages/db/src/vocabularies.test.ts` is their compiled typed witness.
> The selected model is `formal/b10-categories-schema/CategoryLineageAndTaxYear.tla` with `formal/b10-categories-schema/CategoryLineageAndTaxYear.cfg`, checking `NoCrossSpaceOrGlobalToSpaceParent`, `NoCategoryCycle`, `MappingsTargetGlobalsOnly`, and `TaxRulePairingSound`.
> `formal/b10-categories-schema/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-27, S0 — Self-hosted GitHub Actions runner policy.**
> Source: `formal/self-hosted-runner/contract.md` and `tooling/workflow-runners.ts`.
> `inspectWorkflowFile` maps `(file, yamlText)` to `WorkflowInspection`, `hasSelfHostedLabel` maps `unknown` to `boolean`, and `checkWorkflowFiles` and `checkWorkflowRunners` map workflow inputs to `RunnerVerdict` without I/O effects.
> `tooling/toolchain.test.ts` is their compiled typed witness.
> The selected model is `formal/self-hosted-runner/SelfHostedRunner.tla` with `formal/self-hosted-runner/SelfHostedRunner.cfg`, checking `AdmittedJobIsSelfHosted` and `CleanAfterFinish`.
> `formal/self-hosted-runner/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-26, B07/S1 — Wallets, accounts, encrypted identifiers, daily balances, and valuations schema.**
> Source: B07/S1, #279 and `formal/b07-accounts-schema/contract.md`.
> `wallets`, `accounts`, `accountIdentifiersInPrivate`, `accountBalancesDaily`, and `valuations` with `AccountKind`, `AccountBalanceSource`, and `ValuationKind` map SQL catalog CHECK constraints and table shapes to pure Drizzle schema definitions without I/O effects.
> `packages/db/src/vocabularies.test.ts` is their compiled typed witness.
> The selected model is `formal/b07-accounts-schema/AccountCurrencyAndSpaceKeys.tla` with `formal/b07-accounts-schema/AccountCurrencyAndSpaceKeys.cfg`, checking `AccountCurrencyImmutableOnceKnown`, `ChildCurrencyMatchesAccount`, `ChildNeverXXX`, and `SameSpaceParentBinding`.
> `formal/b07-accounts-schema/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-27, S0 — Schema-drift CLI concurrency and timeout lifecycle.**
> Source: `formal/schema-drift-lifecycle/contract.md` and `tooling/stack/schema-drift.ts`.
> `validateDeclarativeTimings` maps `DeclarativeOptions` to `DeclarativeTimings`, and `formatDeclarativeFailure` maps `DeclarativeFailureInput` to `DeclarativeFailureMessage` without I/O effects.
> `tooling/stack/schema-drift.test.ts` is their compiled typed witness.
> The selected model is `formal/schema-drift-lifecycle/SchemaDriftLifecycle.tla` with `formal/schema-drift-lifecycle/SchemaDriftLifecycle.cfg`, checking `BoundedConcurrency`, `SlotCountMatchesActive`, `NoOrphanAfterSettle`, `ScratchKeptOnSpawnedFailure`, `NoScratchOnPreAbort`, and `ScratchRemovedOnSuccess`.
> `formal/schema-drift-lifecycle/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-27, B07/S2 — Transactions schema, generated effective date, Account currency FK, Category lineage, and search indexes.**
> Source: B07/S2, #280 and `formal/b07-transactions-schema/contract.md`.
> `transactions` with `TRANSACTION_STATUSES`, `TRANSACTION_KINDS`, `FLOW_TYPES`, `TRANSACTION_METHODS`, `TRANSACTION_PROVIDER_MODES`, and `TRANSACTION_COUNTRY_SOURCES` map SQL catalog CHECK constraints and table shapes to pure Drizzle schema definitions without I/O effects.
> `packages/db/src/vocabularies.test.ts` is their compiled typed witness.
> The selected model is `formal/b07-transactions-schema/TransactionsSchema.tla` with `formal/b07-transactions-schema/TransactionsSchema.cfg`, checking `EffectiveDateSound`, `CurrencyAndAccountBound`, `ProviderIdentityUnique`, `CategoryLineageValid`, `SelfAndCrossSpaceLinksRefused`, and `AuthRoleNeverDeletes`.
> `formal/b07-transactions-schema/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-29, B07/S3 — Transaction details, import batches, activities schema, query handle, and activity event registry.**
> Source: B07/S3, #281 and `formal/b07-details-activities/contract.md`.
> `transactionSplits`, `tags`, `transactionTags`, `attachments`, `importBatches`, `activities`, and `apps/api/src/services/notifications/{events,registry}.ts` map SQL catalog constraints, deferred split-sum checks, append-only audit guarantees, and tuple-typed event registrations to pure Drizzle descriptors and `emit()`/`emitNotice()` handlers.
> `packages/db/src/vocabularies.test.ts` and `apps/api/src/services/notifications/registry.test-d.ts` are their compiled typed witnesses.
> The selected model is `formal/b07-details-activities/DetailsActivities.tla` with `formal/b07-details-activities/DetailsActivities.cfg`, checking `SplitsSumAndCurrencySound`, `ActivityBandInvariants`, `ActivityDedupSound`, `AuditImmutableWhileSpaceAlive`, and `ImportBatchesLiveUntilSpaceErased`.
> `formal/b07-details-activities/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-29, B07/S4 — Derived Drizzle money columns, pure transaction fingerprint, and money/purity boundary rules.**
> Source: B07/S4, #282 and `formal/b07-derived-fingerprint/contract.md`.
> `normaliseFingerprintDescription`, `fingerprint`, `checkMoneyThroughMinorUnits`, and `checkPurePackageHasNoIo` map raw transaction descriptors, derived Drizzle schema definitions, and pure-package import graphs to deterministic SHA-256 digests and structural boundary checks.
> `packages/ledger/src/fingerprint.test.ts` is the compiled typed witness.
> The selected model is `formal/b07-derived-fingerprint/DerivedFingerprint.tla` with `formal/b07-derived-fingerprint/DerivedFingerprint.cfg`, checking `MoneyThroughMinorUnitsSound`, `PureLedgerHasNoIo`, `FingerprintDeterministic`, and `EmptyDescriptionYieldsNull`.
> `formal/b07-derived-fingerprint/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-29, S0 — UI SDK interactive primitive standardization and AST gate (DZ-101, ADR 0029).**
> Source: DZ-101, ADR 0029 and `formal/ui-sdk/contract.md`.
> `inspectManifestEntries`, `inspectSourceEntries`, `inspectAllowlistFiles`, and `inspectGlobalsCssText` map parsed manifest entries, source AST texts, component filename lists, and `globals.css` text to ordered `UiSdkFindings` without I/O effects; `inspectManifests`, `inspectSourceFiles`, `inspectGlobalsCss`, and `inspectUiSdk` provide the filesystem shell.
> `tooling/lint/ui-sdk.test.ts` is the compiled typed witness.
> The selected model is `formal/ui-sdk/UiSdkGate.tla` with `formal/ui-sdk/UiSdkGate.cfg`, checking `ManifestsClean`, `PrimitivesBacked`, `ControlsUsePrimitives`, and `LayerOrderValid`.
> `formal/ui-sdk/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-24, B04/S1 — Fly API packaging, health probes, redaction, and address rate limit.**
> Source: B04/S1, #190 and `formal/b04-fly-api/contract.md`.
> `scrubSensitiveText`, `scrubSensitiveValue`, `scrubSentryEvent`, and `shouldInitSentry` are pure functions without I/O effects.
> `apps/api/src/__tests__/logger-redaction.test.ts` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-29, B04/S2 — Vercel projects, website and Fumadocs shells, and privacy-preserving analytics.**
> Source: B04/S2, #191 and `formal/b04-vercel-docs/contract.md`.
> `proxyRoute`, `dashboardPostHogConfig`, and `websitePostHogConfig` are pure functions without I/O effects.
> `apps/dashboard/src/proxy.test.ts` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-29, B04/S2b — Hosted Supabase Auth templates, `push-hosted-auth.ts`, `mint-user.ts --platform-admin`, and `auth.sumdoor.com`.**
> Source: B04/S2b, #209 and `formal/b04-hosted-auth/contract.md`.
> `diffManagedAuth`, `checkSiteUrl`, `checkPostgrestSchemas`, and `parseMintArgs` are pure functions without I/O effects.
> `tooling/auth/push-hosted-auth.test.ts` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-30, S0 — Rollback to GitHub-hosted `ubuntu-latest` runners.**
> Source: `formal/github-hosted-runner/contract.md` and `tooling/workflow-runners.ts`.
> `checkHostedWorkflows` and `isGitHubHostedLinux` are pure functions without I/O effects that validate workflow runner targets against `ubuntu-latest`.
> `tooling/toolchain.test.ts` is their compiled typed witness.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-11-30, B04/S4 — Production release workflow, hosted migration runner, and Supabase CA TLS verification.**
> Source: B04/S4, #193 and `formal/b04-production-workflow/contract.md`.
> `compareMigrationVersions`, `parseMigrationList`, `buildVerifyFullDbUrl`, and `redactDbSecrets` are pure functions without I/O effects, while `resolveDatabaseSsl` loads the bundled CA file from disk on `verify-full` and `verify-ca` when no `sslCa` override is passed.
> `tooling/scripts/production-migrate.test.ts` is the compiled typed witness for the pure migration helpers, and `packages/db/src/client.test.ts` covers `resolveDatabaseSsl`.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-12-01, B07/S5 — Transactions list, get, search queries, owner test helper, and 50k timing fixture.**
> Source: B07/S5, #283 and `formal/b07-transactions-queries/contract.md`.
> `buildListTransactionsQuery` maps `ListTransactionsOptions` to `SQL` without I/O effects, reusing `visibleTransactionsWhere` so list, get, and search share one hiding predicate.
> `packages/db/src/queries/transactions.timing.test.ts` is the compiled typed witness.
> The selected model is `formal/b07-transactions-queries/TransactionsQueries.tla` with `formal/b07-transactions-queries/TransactionsQueries.cfg`, checking `SpaceIsolationSound`, `HidingRuleSound`, `SearchModeNeverMixes`, `KeysetStrictOrder`, and `OwnerHelperLoopbackOnly`.
> `formal/b07-transactions-queries/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-12-01, B07/S6 — Queries part 2 and `locked_fields` update path.**
> Source: B07/S6, #284 and `formal/b07-queries-part2/contract.md`.
> `planTransactionUpdateColumns` maps `locked_fields` (`readonly string[]`), patched `LockableTransactionColumn` lists, and `TransactionUpdateActor` to `TransactionUpdatePlan` without I/O effects.
> `packages/db/src/queries/transactions.test.ts` is the compiled typed witness.
> The selected model is `formal/b07-queries-part2/QueriesPart2.tla` with `formal/b07-queries-part2/QueriesPart2.cfg`, checking `SpaceIsolationSound`, `LockedFieldsSurvive`, `FxSnapshotAtomicLock`, `FingerprintCoupled`, and `SplitsSumExact`.
> `formal/b07-queries-part2/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-01, B07/S7 — Audit band, undo payloads, User-edit `locked_fields`, and `events-are-catalogued`.**
> Source: B07/S7, #285 and `formal/b07-audit-band/contract.md`.
> `joinTransactionUpdatedEvents` maps `readonly DomainEvent[]` to merged `readonly DomainEvent[]` without I/O effects.
> `packages/db/src/queries/events.test.ts` is its compiled typed witness.
> The selected model is `formal/b07-audit-band/AuditBand.tla` with `formal/b07-audit-band/AuditBand.cfg`, checking `AuditAfterCommitOnly`, `JoinedCommandSingleEvent`, `LockedFieldsFromCatalog`, `UndoMatchesPreState`, and `CatalogGateSound`.
> `formal/b07-audit-band/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, B10/S2: market reference files, generated seeds and the market literal gate.**
> Source: B10/S2, #288 and `formal/b10-market-seeds/contract.md`.
> `generate` maps `ReferenceInput` to `Generated` without I/O effects.
> `tooling/seed-reference.test.ts` is its compiled typed witness.
> The selected model is `formal/b10-market-seeds/MarketSeeds.tla` with `formal/b10-market-seeds/MarketSeeds.cfg`.
> It checks `AdmittedOutputsEqualReference`, `DeployedRowsEqualReference`, `ReloadChangesNoRow`, `UnverifiedNeverSeeded` and `SpaceRowUntouched`.
> `formal/b10-market-seeds/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor or monad.

> **Note 2026-12-24, B10/S3: the Flow type precedence and the refund hook.**
> Source: B10/S3, #289 and `formal/b10-flow-type/contract.md`.
> `deriveFlowType` maps `FlowTypeInput` to `FlowType` without I/O effects.
> `packages/categories/src/flow-type.test.ts` is its compiled typed witness.
> The selected model is `formal/b10-flow-type/FlowType.tla` with `formal/b10-flow-type/FlowType.cfg`.
> It checks `OverrideTerminal`, `TransferHidden`, `OnlyInstitutionFeeIsFee`, `RefundNeverIncome`, `DefaultOnOutflowOnly` and `HookOnInflowOnly`.
> `formal/b10-flow-type/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor or monad.

> **Note 2026-12-24, B10/S5: the Category Doors, the Confirm token and the two gates.**
> Source: B10/S5, #291 and `formal/b10-category-doors/contract.md`.
> `openConfirmation` maps `ConfirmCall` to `Confirmation` without I/O effects. The clock is read when a Door asks for the token.
> `apps/api/src/api/confirm.test.ts` is its compiled typed witness.
> The selected model is `formal/b10-category-doors/CategoryDoors.tla` with `formal/b10-category-doors/CategoryDoors.cfg`.
> It checks `UsedCategoryStays`, `NoTokenForRefusedDelete`, `DeleteNeedsToken`, `EachCommitIsAudited` and `GlobalsKeepTheirWriters`.
> `formal/b10-category-doors/spec-drift.json` links the implementation controls.
> It introduces no custom composition, functor or monad.

> **Note 2026-12-01, S0 — Parallel `check.yml` jobs and protected-branch concurrency.**
> Source: `formal/ci-parallel-check/contract.md` and `tooling/ci/check-workflow.ts`.
> `verifyCheckWorkflow` maps workflow YAML text to `CheckWorkflowVerdict` without I/O effects.
> `tooling/ci/check-workflow.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-parallel-check/CheckWorkflow.tla` with `formal/ci-parallel-check/CheckWorkflow.cfg`, checking `ProtectedEventsNeverCancel` and `AggregatorRequiresAllSuccess`.
> `formal/ci-parallel-check/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-01, S0 — Shared CI setup actions, blobless clones, and secret-free caches.**
> Source: `formal/ci-caches/contract.md` and `tooling/ci/cache-config.ts`.
> `verifyCachePolicy` maps `readonly CacheDocument[]` to `CachePolicyVerdict` without I/O effects.
> `tooling/ci/cache-config.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-caches/CachePolicy.tla` with `formal/ci-caches/CachePolicy.cfg`, checking `AdmittedCacheIsSafe`.
> `formal/ci-caches/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-01, S0 — Duration-balanced test sharding and slow test splitting.**
> Source: `formal/ci-sharding/contract.md` and `tooling/ci/shard-tests.ts`.
> `verifyShardCompleteness` maps `ShardPlan` outputs to `CompletenessVerdict` without I/O effects.
> `tooling/ci/shard-tests.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-sharding/ShardCompleteness.tla` with `formal/ci-sharding/ShardCompleteness.cfg`, checking `AdmittedShardsAreComplete`.
> `formal/ci-sharding/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-01, S0 — Affected-only pull request test selection with fail-safe guards.**
> Source: `formal/ci-affected/contract.md` and `tooling/ci/select-affected.ts`.
> `selectAffectedTests` maps `SelectionInput` to `SelectionVerdict` without I/O effects.
> `tooling/ci/select-affected.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-affected/AffectedSelection.tla` with `formal/ci-affected/AffectedSelection.cfg`, checking `ProtectedEventsRunFull` and `UncoveredSourceNeverPasses`.
> `formal/ci-affected/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-02, S0 — Single-pass Biome lint parity (Change 5).**
> Source: `formal/ci-tooling/contract.md` and `tooling/ci/lint-parity.ts`.
> `checkLintConfig` maps `LintConfigInput` to `LintConfigVerdict` without I/O effects.
> `tooling/ci/lint-parity.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-tooling/ToolingParity.tla` with `formal/ci-tooling/ToolingParity.cfg`, checking `SinglePassPreservesRules` and `WarningsDenied`.
> `formal/ci-tooling/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-02, S0 — Production deploy pipeline graph filtering and caching (Change 6).**
> Source: `formal/ci-deploy/contract.md` and `tooling/ci/deploy-filters.ts`.
> `verifyDeployPipeline` maps `DeployPipelineInput` to `DeployPipelineVerdict` without I/O effects.
> `tooling/ci/deploy-filters.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-deploy/DeployPipeline.tla` with `formal/ci-deploy/DeployPipeline.cfg`, checking `AdmittedPipelineCoversDeps` and `AdmittedPipelineSafeDeploy`.
> `formal/ci-deploy/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-02, S0 — Local git hooks for staged formatting and pre-push checks (Change 7).**
> Source: `formal/ci-hooks/contract.md` and `tooling/ci/hooks-config.ts`.
> `verifyHooksConfig` maps `HooksConfigInput` to `HooksConfigVerdict` without I/O effects.
> `tooling/ci/hooks-config.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-hooks/LocalHooks.tla` with `formal/ci-hooks/LocalHooks.cfg`, checking `AdmittedHooksAreSafe` and `AdmittedHooksMatchCi`.
> `formal/ci-hooks/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-02, S0 — CI duration budget enforcement (Change 9).**
> Source: `formal/ci-budgets/contract.md` and `tooling/ci/check-budgets.ts`.
> `evaluateRunBudgets` maps `BudgetEvaluationInput` to `BudgetEvaluationVerdict` without I/O effects.
> `tooling/ci/check-budgets.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-budgets/CiBudgets.tla` with `formal/ci-budgets/CiBudgets.cfg`, checking `AdmittedRunWithinBudgets` and `AdmittedRunNonEmpty`.
> Since 2026-12-30 only a step over its hard limit fails (DS-408), so the model checks `AdmittedRunWithinStepLimits`, `AdmittedRunNonEmpty` and `SlowJobOrWallAdmitted`.
> `formal/ci-budgets/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-02, S0 — Bun 1.4.5 upgrade and native `bun check` / `bun fmt` adoption.**
> Source: `formal/ci-bun-upgrade/contract.md` and `tooling/ci/lint-parity.ts`.
> `checkLintConfig` maps `LintConfigInput` to `LintConfigVerdict` without I/O effects.
> `tooling/ci/lint-parity.test.ts` is its compiled typed witness.
> The selected model is `formal/ci-bun-upgrade/BunToolchain.tla` with `formal/ci-bun-upgrade/BunToolchain.cfg`, checking `AdmittedToolchainSingleFormatter` and `AdmittedToolchainStrictChecks`.
> `formal/ci-bun-upgrade/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, B07/S8 — Invariant suite, ledger seed, and `cross-context-via-contracts-only`.**
> Source: B07/S8, #286 and `formal/b07-invariants-seed/contract.md`.
> `judgeServiceImport` maps one `ServiceImport` to its `ServiceImportVerdict` without I/O effects.
> `tooling/boundaries.test.ts` is its compiled typed witness.
> The selected model is `formal/b07-invariants-seed/InvariantsSeed.tla` with `formal/b07-invariants-seed/InvariantsSeed.cfg`, checking `CrossingsAreContracts`, `BreachesAreReported`, and `ReplayKeepsStoredRows`.
> `formal/b07-invariants-seed/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, S0 — The clock of the API, the pinned day and Access's time zone (T31).**
> Source: T31, #302, DS-162 and `formal/t31-today-clock/contract.md`.
> `verifyPinnedDay` maps `PinnedDaySources` to `PinnedDayVerdict` without I/O effects.
> `tooling/ci/pinned-day.test.ts` is its compiled typed witness.
> The selected model is `formal/t31-today-clock/PinnedDay.tla` with `formal/t31-today-clock/PinnedDay.cfg`, checking `ProductionReadsClock`, `MalformedPinNeverAnswers`, and `IgnoredPinReportedOnce`.
> `formal/t31-today-clock/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, S0 — Lane A status catalogue exemption for `excluded`.**
> Source: #612 and `formal/s0-612-excluded-status/contract.md`.
> `parseRules` maps glossary text to `Rule[]` without effects.
> `checkForbiddenWords` maps `Docs` to ordered findings without effects.
> `tooling/docs-check.test.ts` is their compiled typed witness.
> The selected model is `formal/s0-612-excluded-status/ExcludedStatus.tla` with `formal/s0-612-excluded-status/ExcludedStatus.cfg`, checking `StatusAExcludedPasses`, `OtherCatalogueExcludedFails`, `DocsExcludedFails`, and `StatusAInternalFails`.
> `formal/s0-612-excluded-status/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, S0 — CI setup action omits cross-branch `.next/cache`.**
> Source: #615 and `formal/s0-615-ci-build-cache/contract.md`.
> `verifyBuildCache` maps setup action YAML to `BuildCacheVerdict` without I/O effects.
> `tooling/ci/setup-action.test.ts` is its compiled typed witness.
> The selected model is `formal/s0-615-ci-build-cache/BuildCache.tla` with `formal/s0-615-ci-build-cache/BuildCache.cfg`, checking `AdmittedBuildCacheIsSafe`, `NextCacheNeverAdmitted`, `OldKeyNeverAdmitted`, and `RestoreKeysNeverAdmitted`.
> `formal/s0-615-ci-build-cache/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **S0 audit calls on Space mutations (#553, 2026-12-27)**
> DS-281 and `formal/s0-553-after-mutation-gate/contract.md` define the rule.
> `inspectMutations` takes the path and text of a `WorkspaceSourceFile` and returns a `MutationInspection` without I/O.
> `tooling/after-mutation-gate.test.ts` is its compiled typed witness.
> The function uses structural equality and defines no custom composition, functor or monad.
> The model uses `formal/s0-553-after-mutation-gate/MutationAudit.tla` and `formal/s0-553-after-mutation-gate/MutationAudit.cfg`.
> `formal/s0-553-after-mutation-gate/spec-drift.json` links the controls to the contract.

> **Note 2026-12-27, S0: Move `zod` to `@sumdoor/i18n` dependencies and verify runtime imports of packages.**
> Source: #621 and `formal/s0-621-runtime-deps/contract.md`.
> `verifyWorkspaceRuntimeDeps` maps `WorkspaceRuntimeInput` arrays to `RuntimeDepsVerdict` without I/O effects.
> `tooling/runtime-deps.test.ts` is its compiled typed witness.
> The selected model is `formal/s0-621-runtime-deps/RuntimeDeps.tla` with `formal/s0-621-runtime-deps/RuntimeDeps.cfg`.
> It examines `DevOnlyRuntimeImportNeverAdmitted`, `UndeclaredRuntimeImportNeverAdmitted`, `UnresolvableDynamicImportNeverAdmitted`, `ParseFailureNeverAdmitted`, and `AdmittedRuntimeImportDeclared`.
> `formal/s0-621-runtime-deps/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **S0 market defaults (#546, 2026-12-27)**
> The function `literalsIn` reads a string and returns an ordered list of matches without I/O.
> `tooling/market-defaults.test.ts` supplies the typed witness. Two lists agree when each match has the same value and position.
> The scan defines no custom composition, functor or monad.
> `formal/s0-546-market-defaults/MarketDefaults.tla` and `formal/s0-546-market-defaults/MarketDefaults.cfg` check `RefusesLiterals`, `RefusesPaddedDate`, `RequiresEmptyBaseline` and `AllowsClean`.
> `formal/s0-546-market-defaults/spec-drift.json` links each criterion to its tests.

> **Note 2026-12-27, S0: Stack test ports (#579).**
> `blockPorts` maps a `PortBlock` to the ordered list of its ports, including both ends, without I/O.
> `tooling/stack/new.test.ts` is its compiled typed witness.
> The function uses structural equality and introduces no custom composition, functor or monad.
> `formal/s0-579-stack-test-ports/StackTestPorts.tla` and `formal/s0-579-stack-test-ports/StackTestPorts.cfg` check `BelowEphemeralRange`, `OutsideReservedBlocks` and `FailureSurfacesDiagnostics`.
> `formal/s0-579-stack-test-ports/spec-drift.json` links the controls in both Stack test suites.

> **Note 2026-12-24, S0: an encryption key in each local stack `.env` (#572).**
> Source: `formal/stack-encryption-key/contract.md` and `tooling/stack/render.ts`.
> `renderEnv` maps the example text, the lane, its ports and a key generator to `Rendered`.
> `bootstrapEntries` maps the `.env` text, the minted entries and a key generator to the entries to write.
> Neither function has I/O effects for a pure generator.
> `tooling/stack/encryption-key.test.ts` is their compiled typed witness.
> The selected model is `formal/stack-encryption-key/StackEncryptionKey.tla` with `formal/stack-encryption-key/StackEncryptionKey.cfg`.
> It examines `ToolAlwaysLeavesKey`, `RenderTakesFreshKey`, and `BootstrapKeepsHeldKey`.
> `formal/stack-encryption-key/spec-drift.json` links the implementation controls.
> They use structural equality and introduce no custom composition, functor, or monad.

> **Note 2026-12-24, S0 (T33) — Model seam and the `model-ids` gate.**
> Source: `formal/t33-model-seam/contract.md` and `tooling/model-ids.ts`.
> `checkModelIds` maps `readonly Source[]` to `ModelIdsReport` without I/O effects.
> `tooling/model-ids.test.ts` is its compiled typed witness.
> The selected model is `formal/t33-model-seam/ModelSeam.tla` with `formal/t33-model-seam/ModelSeam.cfg`, checking `SentWithZeroRetention`, `UnconfiguredSendsNothing`, and `AnswerMeetsSchema`.
> `formal/t33-model-seam/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, S0 (T27) — `services/emission.ts` in `cross-context-via-contracts-only`.**
> Source: DS-284, #277 and `formal/t27-emission-boundary/contract.md`.
> `judgeServiceImport` maps one `ServiceImport` to its `ServiceImportVerdict` without I/O effects.
> `tooling/boundaries.test.ts` is its compiled typed witness.
> The selected model is `formal/t27-emission-boundary/EmissionBoundary.tla` with `formal/t27-emission-boundary/EmissionBoundary.cfg`, checking `HubImportsOnlyEvents`, `CrossingsAreContracts`, and `BreachesAreReported`.
> `formal/t27-emission-boundary/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, S0 — The Storage API in the gate jobs (T39).**
> Source: T39, #356, DS-295 and `formal/t39-storage-ci/contract.md`.
> `verifyStorageApi` maps `StorageApiSources` to `StorageApiVerdict` without I/O effects.
> `tooling/ci/storage-api.test.ts` is its compiled typed witness.
> The selected model is `formal/t39-storage-ci/StorageCi.tla` with `formal/t39-storage-ci/StorageCi.cfg`, checking `GreenJobHadStorage` and `FailedSetupNeverGreen`.
> `formal/t39-storage-ci/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, B12/S1 — The history of FX rates.**
> Source: B12/S1, #340 and `formal/b12-fx-rates-history/contract.md`.
> `rateDaysToWrite` maps `Publication` lists, the date of a run and a start date for each currency to `RateDay` lists without I/O effects. It replaces `buildFxDailyRows` of B04/S3.
> `packages/ledger/src/fx/fx.test.ts` is its compiled typed witness.
> The selected model is `formal/b12-fx-rates-history/FxRatesHistory.tla` with `formal/b12-fx-rates-history/FxRatesHistory.cfg`, checking `LoadReachesEachCurrency`, `WholeHistoryHasNoGap`, and `NoRateAfterItsDay`.
> `formal/b12-fx-rates-history/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, B08/S1, Account and Wallet Doors, their audit rows and the emission module.**
> Source: B08/S1, #320 and `formal/b08-account-doors/contract.md`.
> `judgeAccountChange` maps one `AccountState` and `AccountChange` to its `AccountChangeVerdict` without I/O effects.
> `packages/ledger/src/accounts.test.ts` is its compiled typed witness.
> TLC examines `RowsFixClassification`, `EachCommitIsAudited` and `EmissionReadsEventsOnly` in `formal/b08-account-doors/AccountDoors.tla` with `formal/b08-account-doors/AccountDoors.cfg`.
> `formal/b08-account-doors/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, B12/S2, the FX snapshot of a Transaction.**
> Source: B12/S2, #341 and `formal/b12-fx-snapshot/contract.md`.
> `snapshotAtEffectiveDate` maps a `DatedRate`, or none, and the amount, the currency and the Effective date of a row to an `FxSnapshot` without I/O effects.
> `packages/ledger/src/fx/snapshot.test.ts` is its compiled typed witness.
> The model `formal/b12-fx-snapshot/FxSnapshot.tla` with `formal/b12-fx-snapshot/FxSnapshot.cfg` tests `SnapshotMatchesRow`, `NoSnapshotWithoutRate`, and `LockKeepsSnapshot`.
> `formal/b12-fx-snapshot/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, B12/S3 — The switch of the Base currency.**
> Source: B12/S3, #342 and `formal/b12-base-recompute/contract.md`.
> `baseCurrencyRead` maps the `BaseCurrencyRows` of an aggregate, its figure and the run of the Space to a `Read` without I/O effects.
> `apps/api/src/services/fx/__tests__/read-contracts.test.ts` is its compiled typed witness.
> The selected model is `formal/b12-base-recompute/BaseRecompute.tla` with `formal/b12-base-recompute/BaseRecompute.cfg`, checking `RowsFollowSwitch`, `SnapshotMatchesRow`, `LockKeepsSnapshot`, `SwitchOnlyAtEnd`, `FailedRunStaysFailed`, and `NoLateChild`.
> `formal/b12-base-recompute/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-24, B08/S2 — Valuations, Account kind names and the accounts page.**
> Source: B08/S2, #321 and `formal/b08-valuations/contract.md`.
> `judgeValuation` maps one Account, one Valuation input and the day to its first refusal, or to null, without I/O effects.
> `apps/api/src/services/ledger/__tests__/valuations.test.ts` is its compiled typed witness.
> The selected model is `formal/b08-valuations/Valuations.tla` with `formal/b08-valuations/Valuations.cfg`, checking `HistoryMovesEarlierOnly`, `CurrentFollowsLatest`, `UndoKeepsAnAnchor`, and `EachWriteIsAudited`.
> `formal/b08-valuations/spec-drift.json` links the implementation controls.
> `undeclaredImports` of `tooling/runtime-imports.test.ts` maps one package and its module files to the ordered imports that `packages/i18n/package.json`, or the manifest of another package, does not declare. Its one effect is the file read.
> `REPO_INVARIANT_TESTS` of `tooling/ci/select-affected.ts` is a constant list, so CI selects that test on each change.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, B12/S4 — The Doors of the FX rates.**
> Source: B12/S4, #343 and `formal/b12-fx-doors/contract.md`.
> `rateDaysToWrite` maps the two `Publication` values around the Easter weekend to `RateDay` lists without I/O effects.
> `packages/ledger/src/fx/easter-weekend.test.ts` is its compiled typed witness.
> The selected model is `formal/b12-fx-doors/FxDoors.tla` with `formal/b12-fx-doors/FxDoors.cfg`, checking `NoFigureWithoutRate`, `OneOnlyIntoItself`, `ScopeBeforeRate`, and `NoRateAfterItsDay`.
> `formal/b12-fx-doors/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, B08/S3 — The snapshot of the Daily balances and its two Doors.**
> Source: B08/S3, #322 and `formal/b08-snapshots/contract.md`.
> `rollAccount` maps one Account, its anchors, its flows and the end day to its current balance and its Daily balances, without I/O effects.
> `packages/ledger/src/balances.test.ts` is its compiled typed witness.
> No custom composition, functor, or monad is claimed. The transaction, the lock and the event stay outside this pure arrow.
> The selected model is `formal/b08-snapshots/Snapshots.tla` with `formal/b08-snapshots/Snapshots.cfg`, checking `OneRunRollsASpace`, `LatestDayStays`, `LastWriteIsRolled`, and `EachWritingRunIsRecorded`.
> `formal/b08-snapshots/spec-drift.json` links each criterion to its implementation controls.
> ADR 0010 D4 governs this proof record.

> **Note 2026-12-25, B08/S4 — Net worth now and `reports.netWorth`.**
> Source: B08/S4, #323 and `formal/b08-net-worth/contract.md`.
> `netWorthOf` maps the parts of one Space, its Base currency and one range to its `NetWorthRead`, without I/O effects.
> `apps/api/src/services/insights/__tests__/net-worth.test.ts` is its compiled typed witness.
> The selected model is `formal/b08-net-worth/NetWorth.tla` with `formal/b08-net-worth/NetWorth.cfg`, checking `MissingIsNeverCounted`, `NoTotalOfAnEmptySum`, `ReadyHidesNothing`, `ReasonStandsWithItsState`, and `InsightsReadsContractsOnly`.
> `formal/b08-net-worth/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, B08/S5 — The null amount, the one insert and the I7 fixtures.**
> Source: B08/S5, #324 and `formal/b08-needs-review/contract.md`.
> `fingerprint` maps one Account, amount, currency and description to a hash or to null, without I/O effects.
> `packages/ledger/src/fingerprint.test.ts` is its compiled typed witness.
> The selected model is `formal/b08-needs-review/NeedsReview.tla` with `formal/b08-needs-review/NeedsReview.cfg`, checking `UnknownIsHeld`, `NoSplitOfAnUnknownAmount`, `BatchLandsWhole`, and `PostedIsRegisteredOnce`.
> `formal/b08-needs-review/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-25, B09/S1 — The transactions list query and coverage.**
> Source: B09/S1, #325 and `formal/b09-transactions-table/contract.md`.
> `transactionsQuery` maps `TransactionsParams` to `TransactionsQuery` without I/O effects.
> `coverageOf` maps the listed Accounts and a date filter to coverage without I/O effects.
> `apps/dashboard/src/lib/search-params/transactions.test.ts` is the compiled typed witness of `transactionsQuery`.
> The selected model is `formal/b09-transactions-table/TransactionsList.tla` with `formal/b09-transactions-table/TransactionsList.cfg`, checking `NoFilterNeverPartial`, `PartialNeverNoData`, `UnknownAmountHidesBaseRate`, and `MissingRateNeverReady`.
> `formal/b09-transactions-table/spec-drift.json` links the implementation controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-27, B09/S2: Filters, search chips, shortcuts, `transactions_search` and `tags_list`.**
> Source: B09/S2, #326 and `formal/b09-transactions-table/contract.md`.
> `transactionsQuery` extends the pure mapping with `flowType` and `synthetic`, and `stepPeriod` steps calendar ranges without reading the wall clock.
> `readTransactionsSearch` shares `coverageOf` and `assembleTransactionsRead` with `readTransactions`, preserving `NoFilterNeverPartial`, `UnknownAmountHidesBaseRate` and `MissingRateNeverReady`.
> `apps/dashboard/src/lib/search-params/transactions.test.ts` remains the compiled typed witness, and `formal/b09-transactions-table/spec-drift.json` links the B09/S2 controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-27, B09/S3: Bulk bar, `bulk_action` place, confirm dialog, ceiling guard, and `transactions_update_bulk`, `transactions_exclude` and `transactions_delete`.**
> Source: B09/S3, #327 and `formal/b09-transactions-table/contract.md`.
> `isRemovableTransaction` maps a Transaction row to a boolean under G20's interim soft-removal rule without I/O effects, while `updateTransactionsBulk`, `excludeTransactions` and `deleteTransactions` compose `updateTransactions`, `removeTransactions`, `deriveFlowType`, `afterMutation` and `triggerSnapshot`.
> `apps/dashboard/src/lib/search-params/transactions.test.ts` remains the compiled typed witness, and `formal/b09-transactions-table/spec-drift.json` links the B09/S3 query, Door and surface controls.
> It uses structural equality and introduces no custom composition, functor, or monad.

> **Note 2026-12-27, B09/S8: Onboarding progress.**
> Source: B09/S8, #332 and `formal/b09-onboarding/contract.md`.
> `progressOf` maps `StepFacts` to `Progress` with structural equality.
> The typed witness in `apps/api/src/__tests__/onboarding.test.ts` covers all 16 combinations.
> The function defines no custom composition, functor or monad.

> **Note 2026-12-27, B09/S7: Export task and Doors.**
> Source: B09/S7, #331 and `formal/b09-s7-export-doors/contract.md`.
> `exportAvailability` maps an `ExportClock` to a status and a duration without I/O.
> The function takes the read time and uses structural equality.
> `apps/api/src/services/ledger/export-contract.test.ts` tests the typed result at both deadlines.
> The function defines no custom composition, functor or monad.

> **Note 2026-12-27, S0, Database imports in API services (#551).**
> `judgeServiceImport` maps a `ServiceImport` to a `ServiceImportVerdict` without I/O.
> `tooling/boundaries.test.ts` is the compiled typed witness.
> The function uses structural equality. It defines no custom composition, functor or monad.

> **Note 2026-12-27, S0, local TOTP (#453).**
> Source: `formal/s0-453-t45-local-totp/contract.md` and RFC 6238.
> `generateTotpCode` maps a Base32 secret and a time in milliseconds to a six-digit string without I/O.
> Two codes agree when all six digits match. The function defines no custom composition, functor or monad.
> `apps/api/src/__tests__/local-totp.test.ts` supplies the typed witness.

> **Note 2026-12-28, S0, T10 anonymiser (#134).**
> Source: B11 Open question 9 and `formal/s0-t10-anonymiser/contract.md`.
> `anonymiseCsv` maps the input bytes, options and key to copy bytes and a summary without I/O.
> Equality compares the bytes and each summary field. The function defines no custom composition, functor or monad.
> `tooling/fixtures/anonymise.test.ts` supplies the typed witness.

> **Note 2026-12-28, S0, B11 package goldens (#334).**
> `scanned` maps a path to a Boolean without I/O. Equality compares the Boolean values.
> The function defines no custom composition, functor or monad.
> `tooling/market-defaults.test.ts` supplies the typed witness.

> **Note 2026-12-28, B18/S1, Merchant ownership (#430).**
> B18/S1 and `formal/b18-s1-merchant-schema/contract.md` define which writes require Platform.
> In `tooling/boundaries.test.ts`, `globalWriteProblem` takes a table and a write statement. It returns a reason or null.
> Equality compares the result for the same input. The function defines no custom composition, functor or monad.
> The same file supplies the typed witness for both forms of the Space key.

> **Note 2026-12-28, B11/S1, CSV presets (#334).**
> `readCsv` maps bytes and presets to a selected header and records or a refusal.
> Equality compares the returned data. This function defines no custom composition, functor or monad.
> `packages/import/src/parser.test.ts` supplies the typed witness.

> **B18/S2 Merchant resolution (#431), 2026-12-28**
> In `packages/merchants/src/resolve.ts`, `resolveMerchant` maps a Transaction and candidates to a match or a descriptor.
> Equality compares all result fields. The function defines no custom composition, functor or monad.
> The typed witness in `packages/merchants/src/__tests__/resolve.test.ts` reverses the candidate order.

> **Note 2026-12-28, B11/S2, CSV mapping (#335).**
> `mappingRequest` takes the selected header and records. It returns a masked request or a refusal.
> Equality compares the instructions and text or the refusal reason. The function defines no custom composition, functor or monad.
> `packages/import/src/mapping-request.test.ts` supplies the typed witness.

> **T42 Inbox address reservation (#392), 2026-12-28**
> In `apps/api/src/services/access/write-contracts.ts`, `rotationEvent` maps a Space ID and time to an event.
> Equality compares the event name, key and payload. The function defines no custom composition, functor or monad.
> The typed witness in `apps/api/src/services/access/inbox-address-reservations.test.ts` compares the complete event.

> **B18/S3 Enrichment (#432), 2026-12-28**
> In `packages/db/src/queries/transactions.ts`, `planTransactionUpdateColumns` maps locks, patch fields and actor to a write plan.
> Equality compares each list in order. The function defines no custom composition, functor or monad.
> The typed witness in `packages/db/src/queries/transactions-merchants.test.ts` locks each part of both evidence groups.

> **P8 Transfer and duplicate candidates (#170), 2026-12-28**
> `scoreTransferCandidates` maps a set of `TransferPair` values to ordered `TransferVerdict` values.
> `packages/ledger/src/transfers.test.ts` compares the complete results after reversal.
> The function defines no custom composition, functor or monad.

> **B18/S4 Merchant logos (#433), 2026-12-28**
> In `apps/api/src/services/enrichment/logos.ts`, `privateLogoPath` maps a Space ID and Merchant ID to one Vault path.
> Equal ID pairs give the same path. The helper defines no custom composition, functor or monad.
> The typed witness in `apps/api/src/services/enrichment/__tests__/takedown-rendering.test.ts` compares the paths that Storage signs with the expected paths.

> **Note 2026-12-28, B11/S3, CSV import (#336).**
> `replayCsv` takes file bytes, the stored format and a chunk size. It yields records in file order.
> Equality compares each record and its line number. The function defines no custom composition, functor or monad.
> `apps/api/src/services/ledger/__tests__/import-job.test.ts` compares the chunks with the preview.

> **P10 Sankey allocation (#172), 2026-12-28**
> `projectSankeyReport` maps a `SankeyQuery` to a `SankeyReport`.
> `packages/ledger/src/sankey.test.ts` compares the complete reports after reversal of the rows and pairs.
> The function defines no custom composition, functor or monad.

> **B18/S5 Merchant corrections (#434), 2026-12-28**
> In `packages/merchants/src/governance.ts`, `registrableDomain` maps a host name to its registrable domain or no result.
> Equal inputs give the same result with the same Public Suffix List. The helper defines no custom composition, functor or monad.
> The typed witness in `packages/merchants/src/governance.test.ts` compares ASCII and international names and rejects invalid hosts.

> **B16b/S1 notification core (#658), 2026-12-28**
> For a given matrix row, `deliveryPlans` maps a `DeliveryContext` to one `DeliveryPlan` per eligible channel.
> `packages/notifications/src/policy.test.ts` compares the channels and release times for fixed inputs.
> The function defines no custom composition, functor or monad.

> **Note 2026-12-28, B11/S4, Import undo (#338).**
> `reviewImportRows` separates the IDs that the write marked from the rows kept for review.
> Equal input rows give the same ordered IDs and reasons. The function defines no custom composition, functor or monad.
> The typed witness in `apps/api/src/services/ledger/__tests__/import-undo.test.ts` checks the partition and rejects an unknown reason.

> **B16b/S2 email delivery (#659), 2026-12-28**
> In `apps/api/src/services/notifications/send.ts`, `settleAttempt` maps an `AttemptResult` to an `Outcome`.
> The same attempt number and transport response give the same result. The function defines no custom composition, functor or monad.
> The typed witness in `apps/api/src/services/notifications/__tests__/delivery-internal.test.ts` checks the retry boundary and acceptance on the last attempt.

> **B18/S6 Merchant governance (#435), 2026-12-28**
> In `apps/api/src/services/platform/merchant-review.ts`, `privateCount` maps a `DistinctSpaceCount` to a `VisibleCount`.
> The same count and catalogue give the same number or the same privacy message. The function defines no custom composition, functor or monad.
> The typed witness in `apps/api/src/services/platform/__tests__/merchants.test.ts` examines both sides of the threshold and repeat proposals from one Space.

> **B14/S1 Transfer pairs (#393), 2026-12-28**
> In `tooling/boundaries.test.ts`, `databaseTargets` maps schema imports to names and owners. Equal inputs give the same ordered results.
> The typed witness checks that every schema export has one owner. The lookup defines no custom composition, functor or monad.

> **B18/S7 Merchant Doors (#436), 2026-12-28**
> In `packages/merchants/src/governance.ts`, `submissionQuota` maps a `SubmissionHistory` to a refusal or permission to submit.
> Equal times and histories give the same result. The function defines no custom composition, functor or monad.
> The typed witness in `packages/merchants/src/governance.test.ts` checks the rejection window and pause expiry.

> **S0 — Programme preservation after DZ-104 (#391), 2026-12-28**
> For fixed block briefs, `outsideAmended` maps the programme to its ordered list of protected dependency rows.
> Equality compares block identifiers and parsed dependencies in order. The filter defines no custom composition, functor or monad.
> `tooling/b03-preservation.test.ts` supplies the typed witness.

> **S0 — Connections callback store (#440), 2026-12-28**
> In `apps/api/src/services/connections/write-contracts.ts`, `providerCallbackKey` maps a sender and its verified key to one idempotency key.
> Equality compares the complete key. The function defines no custom composition, functor or monad.
> `apps/api/src/services/connections/__tests__/write-contracts.test.ts` supplies the typed witness.

> **B14/S3 Detection (#395), 2026-12-28**
> In `apps/api/src/services/ledger/read-contracts.ts`, `snapshotOf` maps a Ledger row to a complete or absent snapshot.
> Equal snapshot fields give equal results. The typed projection defines no custom composition, functor or monad.

> **S0 broadcasts for a Space (#439), 2026-12-29**
> In `tooling/supabase-layout.test.ts`, `realtimeAmendments` maps migration statements to replacements for the function and its comment.
> Equal statements in the same order give equal replacements or the same refusal. The function defines no custom composition, functor or monad.

> **B14/S4 Refunds (#396), 2026-12-29**
> In `packages/ledger/src/refunds.ts`, `refundHistory` maps a credit and Merchant history to the age of the last outflow and a purchase.
> Equal inputs in any order give the same age and purchase ID. The function defines no custom composition, functor or monad.
> The typed witness is `packages/ledger/src/refunds.test.ts`.

> **B14/S5 Rules (#397), 2026-12-29**
> In `packages/categories/src/rules.ts`, `evaluateRule` maps ordered Rules and canonical values to changes and skips.
> Equal inputs give the same result. The function defines no custom composition, functor or monad.
> The typed witness is `packages/categories/src/rules.test.ts`.

> **Note 2026-12-29, B19/S1, Inbox Attachments (#439)**
> In `packages/db/src/queries/attachments.ts`, `toAttachmentSnapshot` maps an Attachment row to its ID, path and kind.
> Equality compares those three fields. This pure projection defines no custom composition, functor or monad.
> The typed witness in `apps/api/src/services/ledger/__tests__/inbox-attachments.test.ts` checks the change and the manual inverse.

> **Note 2026-12-29, B19/S2, Inbox callbacks (#440)**
> In `apps/api/src/services/inbox/inbound.ts`, `parseInbound` maps verified bytes to metadata or a refusal.
> Equal bytes give equal results. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/inbox/__tests__/inbound.test.ts`.

> **Note 2026-12-29, B19/S3, document identity (#441)**
> In `apps/api/src/services/inbox/upload.ts`, `originalPath` maps a Space and checked bytes to the first Vault path.
> Equal inputs give equal paths. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/inbox/__tests__/ingest.test.ts`.

> **Note 2026-12-29, B19/S4, document amounts (#442)**
> In `packages/documents/src/extract.ts`, `amountMinor` maps a decimal and an exponent to minor units or a missing value.
> Equal inputs give equal results. The function defines no custom composition, functor or monad.
> The typed witness is `packages/documents/src/extract.test.ts`.

> **B14/S6 Transfer review (#398), 2026-12-29**
> In `packages/ledger/src/transfers.ts`, `classifyTransferKind` maps the signed legs to a Kind.
> Equal ordered legs give the same result. The classifier defines no custom composition, functor or monad.
> The typed witness is `packages/ledger/src/transfers.test.ts`.

> **Note 2026-12-29, B19/S4b, field score (#443)**
> In `packages/documents/src/quality.ts`, `quality` maps a typed answer and currency exponents to a score.
> Equal inputs give equal scores. The function defines no custom composition, functor or monad.
> The typed witness is `packages/documents/src/cascade.test.ts`.

> **B14/S7 Door parity (#399), 2026-12-29**
> All four Doors use `classifyTransferKind` in `packages/ledger/src/transfers.ts`. The same ordered legs give the same Kind.
> The function defines no custom composition, functor or monad. The typed witness is `packages/ledger/src/transfers.test.ts`.

> **Note 2026-12-29, B19/S5, Inbox score (#444)**
> In `packages/inbox/src/score.ts`, `scoreMatch` maps a pair and its history to four signals, confidence, evidence and a decision.
> Equal inputs yield equal results. The function defines no custom composition, functor or monad.
> The typed witness is `packages/inbox/src/score.test.ts`.

> **Note 2026-12-29, B19/S5b, proposal floors (#445)**
> In `packages/inbox/src/calibration.ts`, `calibrate` maps an ordered window and its previous checkpoint to the two floors.
> Equal inputs give equal floors and the same last decision ID. The function defines no custom composition, functor or monad.
> The typed witness is `packages/inbox/src/calibration.test.ts`.

> **Note 2026-12-29, B15/S1, report projections (#401)**
> In `apps/api/src/services/insights/sankey.ts`, `buildSankey` maps the facts for one period to a graph and its coverage.
> Equal inputs give equal results. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/insights/sankey.test.ts`.

> **Note 2026-12-29, B19/S6, onboarding facts (#446)**
> In `apps/api/src/services/access/onboarding.ts`, `progressOf` maps `StepFacts` to `Progress`.
> Equal facts give equal steps in the same order. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/__tests__/onboarding.test.ts`.

> **Note 2026-12-29, B15/S2, monthly contributions (#402)**
> In `apps/api/src/services/insights/monthly.ts`, `monthGroups` maps the ordered Ledger facts for one month and basis to signed groups.
> Equal inputs give equal groups. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/insights/__tests__/rollup.test.ts`.

> **Note 2026-12-29, B19/S7, document paths (#447)**
> In `apps/api/src/services/inbox/read-contracts.ts`, `ownsDocumentPath` maps `SpacePath` to `Ownership`.
> The same Space and path give the same result. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/__tests__/inbox-doors.test.ts`.

> **Note 2026-12-29, B15/S3, Sankey rows (#403)**
> In `packages/ui/src/sankey/view.ts`, `flowSeries` maps report data and display choices to ordered rows.
> Equal inputs give equal rows. The function defines no custom composition, functor or monad.
> The typed witness is `packages/ui/src/sankey.test.tsx`.

> **Note 2026-12-29, B15/S4, report query (#404)**
> In `apps/dashboard/src/lib/search-params/flow.ts`, `flowQuery` maps `FlowParams` to a `ReportQuery` without effects.
> The same period and basis give the same query. The function defines no custom composition, functor or monad.
> The typed witness is `apps/dashboard/src/lib/search-params/flow.test.ts`.

> **Note 2026-12-29, B21/S1, duplicate scoring (#726)**
> In `packages/matching/src/dedup.ts`, `scoreDuplicateCandidate` maps two rows, rules and optional dismissed pairs to one `DuplicateOutcome`.
> Swapping rows preserves each proposal and its evidence. The function defines no custom composition, functor or monad.
> The typed witness is `packages/matching/src/dedup.test.ts`.

> **Note 2026-12-29, B21/S2, duplicate evaluation (#727)**
> In `tooling/eval/duplicates.ts`, `measureTier` maps predictions and floors to counts, precision, recall and a verdict for one tier.
> The result is independent of pair order. The function has no effects and defines no custom composition, functor or monad.
> The typed witness is `tooling/eval/duplicates.test.ts`.

> **Note 2026-12-29, B15/S5, Home display choices (#405)**
> In `apps/dashboard/src/lib/home-layout.ts`, `parseHomeLayout` maps device cookies and registered Widgets to display choices.
> Equal inputs give the same order, widths, periods and visibility. The function defines no custom composition, functor or monad.
> The typed witness is `apps/dashboard/src/lib/home-layout.test.ts`.

> **Note 2026-12-29, B15/S6, report figures (#406)**
> In `apps/api/src/services/insights/reports.ts`, `reportFigures` maps an allocation and a report choice to a breakdown.
> The same inputs give the same figures and coverage. The projection defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/insights/sankey.test.ts`.

> **Note 2026-12-29, B21/S3, statement evidence (#728)**
> In `apps/api/src/services/ledger/duplicates.ts`, `scoreOverlaps` maps a list of rows and their neighbours to proposals in input order.
> The same rows and rules give the same evidence. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/ledger/__tests__/duplicates.test.ts`.

> **Note 2026-12-29, B15/S7, allocation check (#407)**
> In `packages/e2e/sankey.spec.ts`, `assertAllocation` checks the nodes and links against the October totals.
> It gives the same verdict for equal graphs and defines no custom composition, functor or monad.
> The typed witness is `packages/e2e/sankey.test.ts`.

> **Note 2026-12-29, B21/S4, merge precedence (#729)**
> In `packages/matching/src/merge.ts`, `planMerge` maps two rows and the User's choice to a plan or a refusal.
> The same inputs give the same survivor, conflicts and links. The function defines no custom composition, functor or monad.
> The typed witness is `packages/matching/src/merge-precedence.test.ts`.

> **Note 2026-12-30, B25/S1, callback matching (#744)**
> In `apps/api/src/services/access/oauth.ts`, `matchesRegisteredRedirect` maps registered URIs and one requested URI to a boolean.
> Equal inputs give the same result. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/__tests__/oauth-allowlist.test.ts`.

> **Note 2026-12-30, B20/S1, payment history (#756)**
> `detect` in `packages/recurring/src/detect.ts` maps history and an explicit date to Recurring series.
> The tests in `packages/recurring/src/detect.test.ts` check the same result after a replay or a change in input order.
> The function defines no custom composition, functor or monad.

> **Note 2026-12-30, B25/S2, tool selection (#745)**
> In `apps/api/src/services/access/api-keys.ts`, `validateDisabledTools` checks names against the registry and keeps the first occurrence of each name.
> Equal inputs give the same list or the same refusal. This function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/access/api-keys.test.ts`.

> **Note 2026-12-30, B25/S7, read dependencies (#750)**
> In `packages/mcp/src/resources.ts`, `catalogueDependencies` maps a request and the report registry to the names of the required reads.
> Equal inputs give the same ordered names. The function defines no custom composition, functor or monad.
> The typed witness is `packages/mcp/conformance.test.ts`.

> **Note 2026-12-30, B21/S5, review counts (#730)**
> In `apps/api/src/services/ledger/review.ts`, `reviewSummary` counts all open cards and finds the earliest time.
> The order of the cards does not affect the result. The function defines no custom composition, functor or monad.
> The typed witness is `apps/api/src/services/ledger/__tests__/review-summary.test.ts`.

> **Note 2026-12-30, B20/S2, series changes (#757)**
> `detect` in `packages/recurring/src/detect.ts` maps dated history to series with rules and events.
> The typed witness in `packages/recurring/src/detect.test.ts` checks the order and the dates on replay.
> The function defines no custom composition, functor or monad.

> **Landed:** B25/S9 (#752, DS-384) checks the public inventory before publication.
> `readInventory` in `apps/docs/src/lib/inventory.ts` maps the three snapshots to ordered rows or a rejection.
> Equal inputs give the same result. The function defines no custom composition, functor or monad.
> `Inspect` in `formal/b25-s9-developers-docs/Inventory.tla` models this check with `formal/b25-s9-developers-docs/Inventory.cfg`.
> `formal/b25-s9-developers-docs/spec-drift.json` links the criteria to the tests in `apps/docs/src/lib/inventory.test.ts` and the browser checks.

> **Note 2026-12-30, B20/S3, canonical membership (#758)**
> `members` in `apps/api/src/services/recurring/series.ts` maps original IDs and current Ledger facts to distinct visible members.
> The typed witness in `apps/api/src/__tests__/recurring-storage.test.ts` checks replay after Undo.
> The function defines no custom composition, functor or monad.

> **Landed:** B20/S4 (#759) checks reminders three calendar days before payment.
> `reminderDate` in `apps/api/src/services/recurring/reminders.ts` maps the Space date to the due date without effects.
> Equal dates give the same result. The function defines no custom composition, functor or monad.
> `Enqueue` in `formal/b20-s4-detection-reminders/Reminders.tla` checks the date. `Deliver` checks the remaining payments after quiet hours.
> `formal/b20-s4-detection-reminders/Reminders.cfg` selects the invariants. Sending a cancelled payment violates `Current`.
> `formal/b20-s4-detection-reminders/spec-drift.json` links the contract to the typed witness in `apps/api/src/__tests__/recurring-reminders.test.ts`.

> **Note 2026-12-30, B23/S1, Net worth (#778, DS-385)**
> `decomposeNetWorth` in `packages/ledger/src/net-worth.ts` maps Daily balances to four signed changes or a gap.
> `Observe` in `formal/b23-s1-net-worth-decomposition/NetWorth.tla` models the two daily changes.
> `formal/b23-s1-net-worth-decomposition/NetWorth.cfg` selects the I7 and I10 invariants.
> The model subtracts the FX change in the negative control. This must violate `SignedChange`.
> `formal/b23-s1-net-worth-decomposition/spec-drift.json` links `formal/b23-s1-net-worth-decomposition/contract.md` to `packages/ledger/src/net-worth.test.ts`.

> **B21/S7 Pending links (#732)**
> In `packages/matching/src/dedup.ts`, `assignPendingLinks` maps Provider rows to links and cases for review.
> The typed witness in `packages/matching/src/dedup.test.ts` compares both orders and checks a prior claim.
> The function defines no custom composition, functor or monad.

> **Note 2026-12-30, S0, CI noise**
> `evaluateRunBudgets` in `tooling/ci/check-budgets.ts` maps recorded jobs and the budget file to a verdict with warnings.
> The typed witness is `tooling/ci/check-budgets.test.ts`. The function defines no custom composition, functor or monad.

> **Landed:** B21/S8 (#733) checks the Salt Edge flag under §D4.
> `eligibleForSaltEdgeDuplicate` maps a decision and an ordered pair of Transactions to a Boolean without effects.
> The typed witness in `apps/api/src/services/ledger/__tests__/canonical-replay.test.ts` compares both directions after a confirmed merge.
> Equal inputs give the same answer. The function defines no custom composition, functor or monad.

> **Landed:** B21/S10 (#735) checks replay and Reconciliation under §D4.
> `assignOverlaps` maps scored pairs to links. The witness in `packages/ledger/relink-merge.test.ts` checks ties, repeats and reverse order.
> `formal/b21-s10-replay-reconciliation/Replay.tla` and `formal/b21-s10-replay-reconciliation/Replay.cfg` check both replay orders and the first mark.
> `formal/b21-s10-replay-reconciliation/spec-drift.json` links the contract to the tests. The negative control reopens a refused pair.

> **Landed:** B23/S3 (#788) applies §D4 to the Net worth chart and table on Accounts and Home.
> `datedSeries` maps each day in the report to a plot point. A gap keeps its date and has no amount.
> `Render` in `formal/b23-s3-accounts-home-net-worth/Display.tla` models two dates in one authorised report.
> `formal/b23-s3-accounts-home-net-worth/Display.cfg` checks the summaries, gaps, masking and access terms.
> `formal/b23-s3-accounts-home-net-worth/spec-drift.json` links these checks to the component and browser tests.

> **B16b/S3 Notification centre (#660, DS-274)**
> `visibleGroups` selects all notices or only unread notices in their original order. It omits empty groups.
> The typed witness in `apps/dashboard/src/components/notification-center/notices.test.ts` shows that a second filter gives the same groups.
> `formal/b16b-s3-notification-centre/Centre.tla` and `formal/b16b-s3-notification-centre/Centre.cfg` check the Scope of each notice in a group.
> `formal/b16b-s3-notification-centre/spec-drift.json` links the contract to the Door and browser tests. The negative control shows detail without the required Scope.

> **Note 2026-12-30, S0, deploy build**
> `selectDeployBuilds` in `tooling/ci/deploy-filters.ts` maps the path filters and the changed paths to the builds of a run.
> The typed witness is `tooling/ci/deploy-inputs.test.ts`. The function defines no custom composition, functor or monad.

> **Landed:** B20/S5 (#760) checks one debit per target, cadence and due date in a Space.
> `projectBills` in `packages/recurring/src/projection.ts` maps `ProjectionInput` to a dated projection without effects.
> Repeated sources and a change of order give the same rows and totals. The function defines no custom composition, functor or monad.
> `Collect` in `formal/b20-s5-obligation-projection/Obligations.tla` counts the target. `Project` separates cash from committed spend.
> `formal/b20-s5-obligation-projection/Obligations.cfg` checks the invariants. A count per source violates `OneDebit`.
> `formal/b20-s5-obligation-projection/spec-drift.json` links these rules to `packages/recurring/src/projection.test.ts` and the database tests.

#### Implementation correspondence

For B03, `checkHeaders` corresponds to `CheckClause`.
`main` corresponds to `RunLeg` and `Finish`, `inverseOf` to `InvertEdge`, and `workdir` to `RoutePgTAP`.
`formal/b03/B03.tla`, `formal/b03/B03.cfg`, and `formal/b03/spec-drift.json` record the finite correspondence and controls.

For the wave Windows, the stub window branch of `checkBriefShape` corresponds to `Validate`.
`formal/wave-windows/WaveWindows.tla`, `formal/wave-windows/WaveWindows.cfg`, and `formal/wave-windows/spec-drift.json` record the finite correspondence and controls.

For the B04 chain, the B04 session order, deps and ticket gates of `parseGraph` correspond to the guard of `Merge`.
`formal/b04-chain/B04Chain.tla`, `formal/b04-chain/B04Chain.cfg`, and `formal/b04-chain/spec-drift.json` record the finite correspondence and controls.

For the B05/S2 doors registry, the scope, procedure type, and exposure checks of `buildRegistry` correspond to `Build`.
`formal/b05-registry/Registry.tla`, `formal/b05-registry/Registry.cfg`, and `formal/b05-registry/spec-drift.json` record the finite correspondence and controls.
ADR 0006 D1 and D2 govern the registry. §D4 above ratified ADR 0006, which stays Proposed.

For the B05/S2b onboarding gate, `requireOnboarded` on the ladder corresponds to `Gated`, and `updateProfile` with its stamp of `onboarded_at` corresponds to `Update`.
`formal/b05-onboarding/Onboarding.tla`, `formal/b05-onboarding/Onboarding.cfg`, and `formal/b05-onboarding/spec-drift.json` record the finite correspondence and controls.
ADR 0006 D1 and D7 and DZ-77 govern the gate. §D4 above ratified ADR 0006, which stays Proposed.

> **Note 2026-11-14, S0 — the review loop of DZ-95.**
> Source: ADR 0027 D3, `formal/review-loop/contract.md` and PR #459.
> `proofScope` corresponds to the proof guard of `RunCI`, and the merge rules of `REVIEW.md` §6 correspond to the guard of `Merge`.
> `formal/review-loop/ReviewLoop.tla`, `formal/review-loop/ReviewLoop.cfg`, and `formal/review-loop/spec-drift.json` record the finite correspondence and controls.

For the test cuts, the review of one listed case corresponds to the guard of `Cut`.
Check 2 of `schema:drift`, `pullCheck`, is its catcher of the shape class.
`formal/test-cuts/TestCuts.tla`, `formal/test-cuts/TestCuts.cfg`, and `formal/test-cuts/spec-drift.json` record the finite correspondence and controls.

> **Note 2026-11-24, S0 — provider deferral and Notification core split (DZ-99).**
> Source: DZ-99, `formal/provider-deferral/contract.md` and PR #464.
> The W1–W4 core isolation, `B16b` Notification core split and W5 provider-after-core ordering in `parseGraph` and `simulate` correspond to `Complete` and the invariants `EdgesHeld`, `CoreNeverWaitsOnProviders`, `ProvidersWaitOnNotifCore` and `ProvidersAfterCore`.
> `formal/provider-deferral/ProviderDeferral.tla`, `formal/provider-deferral/ProviderDeferral.cfg`, and `formal/provider-deferral/spec-drift.json` record the finite correspondence and controls.

> **Note 2026-11-24, B06/S1b — financial presentation primitives.**
> Source: B06/S1b, #213 and `formal/ui-primitives/contract.md`.
> `formatAmount`, `ReadValue`, and `ReadDetails` correspond to `Render`, `FocusTrigger`, `OpenDetail`, `DismissDetail`, `ReturnFocus`, and `Retry`, and preserve `MissingDistinct`, `ExactMoney`, `StableUpdating`, `MaskPrivate`, `DetailAvailable`, `PopupFocus`, `FocusReturned`, `NoFormSubmission`, and `DetailIsolated`.
> `formal/ui-primitives/Primitives.tla`, `formal/ui-primitives/Primitives.cfg`, and `formal/ui-primitives/spec-drift.json` record the finite correspondence and controls.
> ADR 0007 D1–D5 and D7 govern the primitives; §D4 above ratified ADR 0007, which stays Proposed.

> **Note 2026-11-24, B05/S3 — OAuth 2.1 authorization server lifecycle.**
> Source: B05/S3, #198, PR #467 and `formal/b05-oauth/contract.md`.
> `decideAuthorization`, `exchangeAuthorizationCode`, `exchangeRefreshToken`, and `revokeOAuthToken` correspond to `Allow`, `ExchangeCode`, `ReplayCode`, `RotateRefresh`, `ReuseRefresh`, and `RevokeToken`, and preserve `CodeRequiresOnboarding`, `CodeConcreteScopes`, `ActiveTokenRequiresUsedCode`, `SingleActiveToken`, `CompromiseRevokesAll`, and `CacheNeverHoldsRevoked`.
> `formal/b05-oauth/OAuthLifecycle.tla`, `formal/b05-oauth/OAuthLifecycle.cfg`, and `formal/b05-oauth/spec-drift.json` record the finite correspondence and controls.
> ADR 0011 D3 and D4 and ADR 0009 D2 govern the OAuth lifecycle; §D4 above ratified ADR 0011, which stays Proposed.

> **Note 2026-11-24, B05/S4 — MCP stateless handler, visibility guard, and destructive confirm tokens.**
> Source: B05/S4, #199 and `formal/b05-mcp/contract.md`.
> `createSumdoorMcpServer`, `guardToolRegistration`, `mcpRouter`, and `checkDestructiveConfirmation` correspond to `BeginRequest`, `CallVisibleRead`, `CallHiddenTool`, `CallDestructiveWithoutConfirm`, and `CallDestructiveWithConfirm`, and preserve `DisabledNeverRegistered`, `UnscopedNeverRegistered`, `HiddenNever404`, and `DestructiveRequiresConfirm`.
> `formal/b05-mcp/McpGuard.tla`, `formal/b05-mcp/McpGuard.cfg`, and `formal/b05-mcp/spec-drift.json` record the finite correspondence and controls.
> ADR 0011 D1, D2, D4, and D5 and ADR 0006 D6 govern the MCP server; §D4 above ratified ADR 0011 and ADR 0006, which stay Proposed.

> **Note 2026-11-24, B06/S2 — brand assets, components, email mirror, and CLI banner.**
> Source: B06/S2, #202 and `formal/b06-brand/contract.md`.
> `Mark`, `formatBanner`, and `buildBrandAssets` correspond to `RenderMark`, `RunCli`, and `SyncBrandAssets`, and preserve `MarkNeverBelowMin`, `BannerSuppressedOnJsonOrNonTty`, and `AppsAndEmailParity`.
> `formal/b06-brand/BrandParity.tla`, `formal/b06-brand/BrandParity.cfg`, and `formal/b06-brand/spec-drift.json` record the finite correspondence and controls.
> ADR 0007 D1, D6, and D7 govern the brand assets and mirrors; §D4 above ratified ADR 0007, which stays Proposed.

> **Note 2026-11-25, B05/S6 — developer credentials and privileged audit refusal.**
> Source: B05/S6, #212, PR #484 and `formal/b05-developer/contract.md`.
> `afterMutation`, `createApiKey`, and `revokeApiKey` correspond to `RecordAfterMutation`, `BeginCreateKey`, and `RevokeKey`, and preserve `NoUnauditedCommit`, `RevokedNeverCached`, `SecretNeverVisibleWhenRevoked`, `NoForeignCredentialAccess`, and `Aal2RequiredForPrivilegedWrite`.
> `formal/b05-developer/DeveloperCredentials.tla`, `formal/b05-developer/DeveloperCredentials.cfg`, and `formal/b05-developer/spec-drift.json` record the finite correspondence and controls.
> ADR 0006 D4, ADR 0006 D5, ADR 0009 D2, and ADR 0011 D4 govern developer credentials and privileged audit refusal; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-25, S0 — money module (P7).**
> Source: P7, #169 and `formal/p7-money/contract.md`.
> `allocate`, `convert`, and `decimalToMinor` correspond to `Allocate`, `Convert`, and `ParseDecimal`, and preserve `AllocationSumExact`, `ConversionWithinSafeBound`, `NoAmountInError`, and `DecimalRoundTripExact`.
> `formal/p7-money/MoneyKernel.tla`, `formal/p7-money/MoneyKernel.cfg`, and `formal/p7-money/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D2, ADR 0003 D4, and ADR 0022 D8 govern the money module; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-25, S0 — T28 Read<T> and Reason.**
> Source: T28, #299 and `formal/t28-read/contract.md`.
> `READ_REASONS`, `NOT_ENABLED_REASONS`, and `ReadValue` correspond to `CheckTuple`, `EmitServer`, and `RenderUi`, and preserve `AbsenceCarriesNoData`, `NotEnabledReasonBounded`, `ReasonInCanonicalTuple`, and `TuplePreserved`.
> `formal/t28-read/ReadEnvelope.tla`, `formal/t28-read/ReadEnvelope.cfg`, and `formal/t28-read/spec-drift.json` record the finite correspondence and controls.
> ADR 0006 D1 and ADR 0007 D4 govern the read discriminant and its UI states; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-26, B10/S1 — Categories, provider category mappings, multi-market schema, and `util.tax_year`.**
> Source: B10/S1, #287 and `formal/b10-categories-schema/contract.md`.
> `categories`, `categoryMappings`, and `taxRules` correspond to `SetParent`, `AttachMapping`, and `WriteTaxRule`, and preserve `NoCrossSpaceOrGlobalToSpaceParent`, `NoCategoryCycle`, `MappingsTargetGlobalsOnly`, and `TaxRulePairingSound`.
> `formal/b10-categories-schema/CategoryLineageAndTaxYear.tla`, `formal/b10-categories-schema/CategoryLineageAndTaxYear.cfg`, and `formal/b10-categories-schema/spec-drift.json` record the finite correspondence and controls.
> ADR 0012 D1, ADR 0012 D7, ADR 0012 D8, ADR 0013 D3, ADR 0009 D8, and ADR 0005 D3 govern the Categories and multi-market schema; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-27, S0 — Self-hosted GitHub Actions runner policy.**
> Source: `formal/self-hosted-runner/contract.md` and `tooling/workflow-runners.ts`.
> `checkWorkflowFiles` and `checkWorkflowRunners` correspond to `AdmitJob`, and the `supabase stop` `if: always()` step in `.github/workflows/check.yml` corresponds to `Teardown`, preserving `AdmittedJobIsSelfHosted` and `CleanAfterFinish`.
> `formal/self-hosted-runner/SelfHostedRunner.tla`, `formal/self-hosted-runner/SelfHostedRunner.cfg`, and `formal/self-hosted-runner/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-11-26, B07/S1 — Wallets, accounts, encrypted identifiers, daily balances, and valuations schema.**
> Source: B07/S1, #279 and `formal/b07-accounts-schema/contract.md`.
> `accounts`, `wallets`, `accountBalancesDaily`, and `valuations` correspond to `ChangeAccountCurrency`, `AttachWallet`, `WriteDailyBalance`, and `WriteValuation`, and preserve `AccountCurrencyImmutableOnceKnown`, `ChildCurrencyMatchesAccount`, `ChildNeverXXX`, and `SameSpaceParentBinding`.
> `formal/b07-accounts-schema/AccountCurrencyAndSpaceKeys.tla`, `formal/b07-accounts-schema/AccountCurrencyAndSpaceKeys.cfg`, and `formal/b07-accounts-schema/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D1, ADR 0004 D3, ADR 0009 D1, ADR 0009 D8, and ADR 0014 D1 govern the Wallets, Accounts, encrypted identifiers, Daily balances, and Valuations schema; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-27, S0 — Schema-drift CLI concurrency and timeout lifecycle.**
> Source: `formal/schema-drift-lifecycle/contract.md`, `tooling/stack/schema-drift.ts`, and `tooling/stack/schema-drift.test.ts`.
> `limited` corresponds to `AcquireAndSpawn`, `declarativeCheck` corresponds to `FinishOk`, `FinishErr`, and `AbortBeforeSpawn`, `waitForCli` corresponds to `BeginTerminate`, and `terminateCli` corresponds to `FinishTimedOut` and `FinishAborted`, preserving `BoundedConcurrency`, `SlotCountMatchesActive`, `NoOrphanAfterSettle`, `ScratchKeptOnSpawnedFailure`, `NoScratchOnPreAbort`, and `ScratchRemovedOnSuccess`.
> `formal/schema-drift-lifecycle/SchemaDriftLifecycle.tla`, `formal/schema-drift-lifecycle/SchemaDriftLifecycle.cfg`, and `formal/schema-drift-lifecycle/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D5 governs `schema:drift` (§D4 above ratified that record, which stays Proposed), and ADR 0010 D4 governs the gate proof record.

> **Note 2026-11-27, B07/S2 — Transactions schema, generated effective date, Account currency FK, Category lineage, and search indexes.**
> Source: B07/S2, #280 and `formal/b07-transactions-schema/contract.md`.
> `transactions`, `private.transactions_category_lineage()`, `12_transactions.sql`, and `12_transactions_indexes.sql` correspond to `InsertTxn`, `LinkMerged`, `LinkSuperseded`, `DeleteTxn`, and `ChangeAccountCurrency`, and preserve `EffectiveDateSound`, `CurrencyAndAccountBound`, `ProviderIdentityUnique`, `CategoryLineageValid`, `SelfAndCrossSpaceLinksRefused`, and `AuthRoleNeverDeletes`.
> `formal/b07-transactions-schema/TransactionsSchema.tla`, `formal/b07-transactions-schema/TransactionsSchema.cfg`, and `formal/b07-transactions-schema/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D1, ADR 0003 D4, ADR 0004 D3, ADR 0009 D1, ADR 0012 D3, and ADR 0014 D1 govern the Transactions schema, FX snapshot columns, generated effective date, Category lineage, and search indexes; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-29, B07/S3 — Transaction details, import batches, activities schema, query handle, and activity event registry.**
> Source: B07/S3, #281 and `formal/b07-details-activities/contract.md`.
> `transactionSplits`, `importBatches`, `activities`, `private.transaction_splits_sum_guard()`, `private.activities_append_only()`, `emit()`, and `emitNotice()` correspond to `CommitSplits`, `ClearSplits`, `UpdateTxnAmount`, `CreateBatch`, `EmitNotify`, `EmitAudit`, `MarkNotifyRead`, and `EraseSpace`, and preserve `SplitsSumAndCurrencySound`, `ActivityBandInvariants`, `ActivityDedupSound`, `AuditImmutableWhileSpaceAlive`, and `ImportBatchesLiveUntilSpaceErased`.
> `formal/b07-details-activities/DetailsActivities.tla`, `formal/b07-details-activities/DetailsActivities.cfg`, and `formal/b07-details-activities/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D2, ADR 0004 D3, ADR 0005 D3, ADR 0006 D6, ADR 0009 D1, ADR 0014 D5, ADR 0014 D6, ADR 0019 D1, ADR 0019 D5, and ADR 0022 D1 govern these tables, grants, retention clauses, and the activity handler registry; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-29, B07/S4 — Derived Drizzle money columns, pure transaction fingerprint, and money/purity boundary rules.**
> Source: B07/S4, #282 and `formal/b07-derived-fingerprint/contract.md`.
> `checkMoneyThroughMinorUnits`, `checkPurePackageHasNoIo`, and `fingerprint` correspond to `VerifyMoneyColumn`, `AddLedgerImport`, and `ComputeFingerprint`, and preserve `MoneyThroughMinorUnitsSound`, `PureLedgerHasNoIo`, `FingerprintDeterministic`, and `EmptyDescriptionYieldsNull`.
> `formal/b07-derived-fingerprint/DerivedFingerprint.tla`, `formal/b07-derived-fingerprint/DerivedFingerprint.cfg`, and `formal/b07-derived-fingerprint/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D1, ADR 0003 D2, ADR 0003 D5, and ADR 0014 D3 govern minor-unit column derivation, tier-4 transaction fingerprinting, and pure-package boundaries; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-29, S0 — UI SDK interactive primitive standardization and AST gate (DZ-101, ADR 0029).**
> Source: DZ-101, ADR 0029 and `formal/ui-sdk/contract.md`.
> `inspectManifestEntries`, `inspectSourceEntries`, and `inspectGlobalsCssText` correspond to `AddManifestPackage`, `UpdatePrimitive`, `UpdateCallerControl`, and `UpdateGlobalsLayer`, and preserve `ManifestsClean`, `PrimitivesBacked`, `ControlsUsePrimitives`, and `LayerOrderValid`.
> `formal/ui-sdk/UiSdkGate.tla`, `formal/ui-sdk/UiSdkGate.cfg`, and `formal/ui-sdk/spec-drift.json` record the finite correspondence and controls.
> ADR 0007 D1, ADR 0007 D3, ADR 0007 D7, and ADR 0029 D1–D3 govern UI SDK adoption, stylesheet layering, and the AST gate; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-24, B04/S1 — Fly API packaging, health probes, redaction, and address rate limit.**
> Source: B04/S1, #190 and `formal/b04-fly-api/contract.md`.
> `addressRateLimit`, `createHealthRouter`, `createApiLogger`, and `scrubSentryEvent` correspond to `CallWithoutFlyIp`, `CallWithinLimit`, `CallOverLimit`, `AdvanceWindow`, and `ProbeReady`, and preserve `MissingFlyIpUncounted`, `OverLimitNeverResolvesBearer`, `DbDownNeverReady`, and `NoSensitiveLeak`.
> `formal/b04-fly-api/FlyApiGuard.tla`, `formal/b04-fly-api/FlyApiGuard.cfg`, and `formal/b04-fly-api/spec-drift.json` record the finite correspondence and controls.
> ADR 0028 D3, ADR 0005 D1, D5, and D8, and ADR 0022 D8 govern the address rate limit, Fly packaging, health probes, and telemetry redaction; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-29, B04/S2 — Vercel projects, website and Fumadocs shells, and privacy-preserving analytics.**
> Source: B04/S2, #191 and `formal/b04-vercel-docs/contract.md`.
> `proxyRoute`, `dashboardPostHogConfig`, `websitePostHogConfig`, and `writeWebsiteOptOut` correspond to `RequestRelayUnauthenticated`, `RequestRelayMfaPending`, `RequestRelayAuthenticated`, `LoadDashboardFresh`, `LoadWebsiteFresh`, and `OptOutWebsite`, and preserve `AnonymousRelayNeverPasses`, `MfaPendingRelayNeverPasses`, `FreshDashboardWritesNoStorage`, `FreshWebsiteWritesNoStorage`, and `OptedOutWebsiteNeverEmits`.
> `formal/b04-vercel-docs/VercelDocsGuard.tla`, `formal/b04-vercel-docs/VercelDocsGuard.cfg`, and `formal/b04-vercel-docs/spec-drift.json` record the finite correspondence and controls.
> ADR 0022 D6 and ADR 0005 D6 govern browser analytics posture and Vercel per-runtime secrets; §D4 above ratified those records, which stay Proposed.

> **Note 2026-11-29, B04/S2b — Hosted Supabase Auth templates, `push-hosted-auth.ts`, `mint-user.ts --platform-admin`, and `auth.sumdoor.com`.**
> Source: B04/S2b, #209 and `formal/b04-hosted-auth/contract.md`.
> `runPushHostedAuth` corresponds to `RunDryRunOk`, `RunDryRunPostgrestMismatch`, `ApplyRefusedWrongSiteUrl`, `ApplyOk`, `ApplyReadbackMismatch`, and `ApplyApiFailure`, and preserves `DryRunNeverPatches`, `WrongSiteUrlNeverPatches`, `ReadbackMismatchNeverExitsZero`, and `SecretsNeverLeak`.
> `formal/b04-hosted-auth/HostedAuthPush.tla`, `formal/b04-hosted-auth/HostedAuthPush.cfg`, and `formal/b04-hosted-auth/spec-drift.json` record the finite correspondence and controls.
> ADR 0009 D6 governs `private.platform_admin` and `private.record_platform_operation`; §D4 above ratified that record, which stays Proposed.

> **Note 2026-11-30, S0 — Rollback to GitHub-hosted `ubuntu-latest` runners (supersedes the 2026-11-27 self-hosted runner note).**
> Source: `formal/github-hosted-runner/contract.md` and `tooling/workflow-runners.ts`.
> `checkHostedWorkflows` corresponds to `AdmitHosted` and `RejectOther`. The rollback preserves `AdmittedJobIsHosted`. Both `.github/workflows/check.yml` and its proof action run on GitHub-hosted `ubuntu-latest` runners.
> `formal/github-hosted-runner/HostedRunner.tla`, `formal/github-hosted-runner/HostedRunner.cfg`, and `formal/github-hosted-runner/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-11-30, B04/S4 — Production release workflow, hosted migration runner, and Supabase CA TLS verification.**
> Source: B04/S4, #193 and `formal/b04-production-workflow/contract.md`.
> `compareMigrationVersions` and `resolveDatabaseSsl` correspond to `PushMigrateStagingFails`, `PushMigrateAndDeployOk`, `DispatchMigratePrOk`, and `PushCodeNoMigrationDeployOk`, and preserve `DocsOnlyNeverDeploys`, `ProdNeverMigratesWithoutStagingReadback`, `DispatchNeverDeploys`, `DeployRequiresGreenGatesAndMain`, and `SecretsNeverLeak`.
> `formal/b04-production-workflow/ProductionPipeline.tla`, `formal/b04-production-workflow/ProductionPipeline.cfg`, and `formal/b04-production-workflow/spec-drift.json` record the finite correspondence and controls.
> ADR 0005 D5 and D8 govern the single CI migration runner, release order, and direct IPv6 TLS database verification; §D4 above ratified that record, which stays Proposed.

> **Note 2026-12-01, B07/S5 — Transactions list, get, search queries, owner test helper, and 50k timing fixture.**
> Source: B07/S5, #283 and `formal/b07-transactions-queries/contract.md`.
> `listTransactions`, `getTransactionById`, `searchTransactions`, and `deriveOwnerDatabaseUrl` correspond to `ListPage`, `GetById`, `SearchPage`, and `OpenOwnerHelper`, and preserve `SpaceIsolationSound`, `HidingRuleSound`, `SearchModeNeverMixes`, `KeysetStrictOrder`, and `OwnerHelperLoopbackOnly`.
> `formal/b07-transactions-queries/TransactionsQueries.tla`, `formal/b07-transactions-queries/TransactionsQueries.cfg`, and `formal/b07-transactions-queries/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D2, ADR 0004 D2, ADR 0009 D1, ADR 0012 D3, ADR 0014 D3, ADR 0014 D4, and ADR 0014 D7 govern minor-unit decoding, Space isolation, keyset ordering, hiding visibility, and search fallback; §D4 above ratified those records, which stay Proposed.

> **Note 2026-12-01, B07/S6 — Queries part 2 and `locked_fields` update path.**
> Source: B07/S6, #284 and `formal/b07-queries-part2/contract.md`.
> `updateTransactions`, `replaceTransactionSplits`, `updateAccount`, `updateWallet`, `setTransactionTags`, `deleteAttachment`, and `updateImportBatch` correspond to `UpdateTransaction`, `ReplaceSplits`, and `MutateEntity`, and preserve `SpaceIsolationSound`, `LockedFieldsSurvive`, `FxSnapshotAtomicLock`, `FingerprintCoupled`, and `SplitsSumExact`.
> `formal/b07-queries-part2/QueriesPart2.tla`, `formal/b07-queries-part2/QueriesPart2.cfg`, and `formal/b07-queries-part2/spec-drift.json` record the finite correspondence and controls.
> ADR 0003 D1, ADR 0003 D2, ADR 0003 D4, ADR 0004 D2, ADR 0009 D1, ADR 0012 D2, ADR 0014 D3, ADR 0014 D6, and ADR 0014 D7 govern minor-unit safe integers, liability sign preservation, Space isolation, pre-commit Split sums, atomic FX snapshot locking, and `locked_fields` preservation; §D4 above ratified those records, which stay Proposed.

> **Note 2026-12-01, B07/S7 — Audit band, undo payloads, User-edit `locked_fields`, and `events-are-catalogued`.**
> Source: B07/S7, #285 and `formal/b07-audit-band/contract.md`.
> `updateTransactions`, `joinTransactionUpdatedEvents`, and `checkEventsCatalogued` correspond to `RunTransactionCommand` and `CheckCatalogGate`, and preserve `AuditAfterCommitOnly`, `JoinedCommandSingleEvent`, `LockedFieldsFromCatalog`, `UndoMatchesPreState`, and `CatalogGateSound`.
> `formal/b07-audit-band/AuditBand.tla`, `formal/b07-audit-band/AuditBand.cfg`, and `formal/b07-audit-band/spec-drift.json` record the finite correspondence and controls.
> ADR 0006 D6, ADR 0014 D7, ADR 0019 D1, and `docs/product/domain/context-map.md` §5 govern post-commit audit-band emission, reversible `undo` payloads, User-edit `locked_fields`, activity-type separation, and the `events-are-catalogued` gate; §D4 above ratified those ADR records, which stay Proposed.

> **Note 2026-12-24, B10/S2: market reference files, generated seeds and the market literal gate.**
> Source: B10/S2, #288 and `formal/b10-market-seeds/contract.md`.
> `writeSeed` corresponds to `WriteSeed`, `seedDrift` to `CheckDrift`, and `statement` to `ApplyMigration`.
> `formal/b10-market-seeds/MarketSeeds.tla`, `formal/b10-market-seeds/MarketSeeds.cfg` and `formal/b10-market-seeds/spec-drift.json` record the finite correspondence and controls.
> ADR 0012 D1, ADR 0012 D7 and ADR 0012 D8 govern the reference files and their rows. §D4 above ratified that record, which stays Proposed.

> **Note 2026-12-24, B10/S3: the Flow type precedence and the refund hook.**
> Source: B10/S3, #289 and `formal/b10-flow-type/contract.md`.
> `deriveFlowType` corresponds to `Derive`, and `isRefund` to `AssignRefund`.
> `formal/b10-flow-type/FlowType.tla`, `formal/b10-flow-type/FlowType.cfg` and `formal/b10-flow-type/spec-drift.json` record the finite correspondence and controls.
> ADR 0013 D3, ADR 0013 D4 and ADR 0013 D5 govern the precedence and the refund rule. §D4 above ratified that record, which stays Proposed.

> **Note 2026-12-24, B10/S5: the Category Doors, the Confirm token and the two gates.**
> Source: B10/S5, #291 and `formal/b10-category-doors/contract.md`.
> `deleteCategory` corresponds to `DeleteWithToken`, `openConfirmation` to `AskForToken`, `undoCategoryDeleted` to `Restore`, and `checkGlobalsWrittenByPlatformOrJobs` to `AdmitWrite`.
> `formal/b10-category-doors/CategoryDoors.tla`, `formal/b10-category-doors/CategoryDoors.cfg` and `formal/b10-category-doors/spec-drift.json` record the finite correspondence and controls.
> ADR 0006 D6 and ADR 0012 D1 govern the Confirm token and the Category tree. §D4 above ratified those records, which stay Proposed.

> **Note 2026-12-01, S0 — Parallel `check.yml` jobs and protected-branch concurrency.**
> Source: `formal/ci-parallel-check/contract.md` and `tooling/ci/check-workflow.ts`.
> `verifyCheckWorkflow` corresponds to `CompleteAllPass`, `CompleteWithFailure`, and `CancelSupersededPr`, preserving `ProtectedEventsNeverCancel` and `AggregatorRequiresAllSuccess` across the five parallel jobs and aggregating `check` job of `.github/workflows/check.yml`.
> `formal/ci-parallel-check/CheckWorkflow.tla`, `formal/ci-parallel-check/CheckWorkflow.cfg`, and `formal/ci-parallel-check/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-01, S0 — Shared CI setup actions, blobless clones, and secret-free caches.**
> Source: `formal/ci-caches/contract.md` and `tooling/ci/cache-config.ts`.
> `verifyCachePolicy` corresponds to `AdmitSafeCache`, `RejectSecretCache`, and `RejectUnpinnedOrShallow`, preserving `AdmittedCacheIsSafe` across `.github/workflows/check.yml`, `.github/actions/setup/action.yml`, and `.github/actions/setup-supabase/action.yml`.
> `formal/ci-caches/CachePolicy.tla`, `formal/ci-caches/CachePolicy.cfg`, and `formal/ci-caches/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-01, S0 — Duration-balanced test sharding and slow test splitting.**
> Source: `formal/ci-sharding/contract.md` and `tooling/ci/shard-tests.ts`.
> `verifyShardCompleteness` corresponds to `AdmitCompleteShards`, `RejectMissingFile`, and `RejectDuplicateOrExtra`, preserving `AdmittedShardsAreComplete` across `tooling/ci/shard-tests.ts`, `tooling/ci/test-timings.json`, and `.github/workflows/check.yml`.
> `formal/ci-sharding/ShardCompleteness.tla`, `formal/ci-sharding/ShardCompleteness.cfg`, and `formal/ci-sharding/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-01, S0 — Affected-only pull request test selection with fail-safe guards.**
> Source: `formal/ci-affected/contract.md` and `tooling/ci/select-affected.ts`.
> `selectAffectedTests` corresponds to `RunProtectedEvent`, `RunFullInputPr`, `RunAffectedPr`, and `RejectUncoveredSourcePr`, preserving `ProtectedEventsRunFull` and `UncoveredSourceNeverPasses` across `tooling/ci/select-affected.ts`, `tooling/ci/full-run-inputs.json`, and `.github/workflows/check.yml`.
> `formal/ci-affected/AffectedSelection.tla`, `formal/ci-affected/AffectedSelection.cfg`, and `formal/ci-affected/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-02, S0 — Single-pass Biome lint parity (Change 5).**
> Source: `formal/ci-tooling/contract.md` and `tooling/ci/lint-parity.ts`.
> `checkLintConfig` corresponds to `AdmitValidConfig` and `RejectRelaxedOrNonBiome`, preserving `SinglePassPreservesRules` and `WarningsDenied` across `package.json`, `biome.json`, `apps/jobs/biome.json`, and `tooling/ci/lint-parity.ts`.
> `formal/ci-tooling/ToolingParity.tla`, `formal/ci-tooling/ToolingParity.cfg`, and `formal/ci-tooling/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-02, S0 — Production deploy pipeline graph filtering and caching (Change 6).**
> Source: `formal/ci-deploy/contract.md` and `tooling/ci/deploy-filters.ts`.
> `verifyDeployPipeline` corresponds to `AdmitSafePipeline` and `RejectUnsafePipeline`, preserving `AdmittedPipelineCoversDeps` and `AdmittedPipelineSafeDeploy` across `.github/workflows/production.yml`, `apps/api/Dockerfile`, and `tooling/ci/deploy-filters.ts`.
> `formal/ci-deploy/DeployPipeline.tla`, `formal/ci-deploy/DeployPipeline.cfg`, and `formal/ci-deploy/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-02, S0 — Local git hooks for staged formatting and pre-push checks (Change 7).**
> Source: `formal/ci-hooks/contract.md` and `tooling/ci/hooks-config.ts`.
> `verifyHooksConfig` corresponds to `AdmitSafeHooks` and `RejectUnsafeHooks`, preserving `AdmittedHooksAreSafe` and `AdmittedHooksMatchCi` across `package.json`, `.githooks/pre-commit`, `.githooks/pre-push`, `.github/workflows/check.yml`, and `tooling/ci/hooks-config.ts`.
> `formal/ci-hooks/LocalHooks.tla`, `formal/ci-hooks/LocalHooks.cfg`, and `formal/ci-hooks/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-02, S0 — CI duration budget enforcement (Change 9).**
> Source: `formal/ci-budgets/contract.md` and `tooling/ci/check-budgets.ts`.
> `evaluateRunBudgets` corresponds to `AdmitWithinBudget` and `RejectBudgetViolation`, preserving `AdmittedRunWithinBudgets` and `AdmittedRunNonEmpty` across `.github/workflows/check.yml`, `tooling/ci/budgets.json`, and `tooling/ci/check-budgets.ts`.
> Since 2026-12-30 `AdmittedRunWithinStepLimits` replaces `AdmittedRunWithinBudgets`, and `SlowJobOrWallAdmitted` admits a slow job or critical path.
> `formal/ci-budgets/CiBudgets.tla`, `formal/ci-budgets/CiBudgets.cfg`, and `formal/ci-budgets/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-02, S0 — Bun 1.4.5 upgrade and native `bun check` / `bun fmt` adoption.**
> Source: `formal/ci-bun-upgrade/contract.md` and `tooling/ci/lint-parity.ts`.
> `checkLintConfig` corresponds to `AdmitBunToolchain` and `RejectSplitOrWeakToolchain`, preserving `AdmittedToolchainSingleFormatter` and `AdmittedToolchainStrictChecks` across `package.json`, `bunfig.toml`, `biome.json`, `.githooks/*`, and package manifests.
> `formal/ci-bun-upgrade/BunToolchain.tla`, `formal/ci-bun-upgrade/BunToolchain.cfg`, and `formal/ci-bun-upgrade/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-02, S0 — Oxlint 1.96.0, Bun fmt `sortImports`, Lefthook 2.2.4, and React Doctor 0.9.23 adoption.**
> Source: `formal/ci-oxlint-hooks/contract.md`, `tooling/ci/lint-parity.ts`, and `tooling/ci/hooks-config.ts`.
> `checkLintConfig` and `verifyHooksConfig` correspond to `AdmitOxlintToolchain` and `RejectIncompleteToolchain`, preserving `AdmittedSingleLinterAndFormatter` and `AdmittedNestedAndHooksParity` across `package.json`, `bunfig.toml`, `.oxlintrc.json`, `apps/jobs/.oxlintrc.json`, `lefthook.yml`, and `tooling/ci/pre-push.sh`.
> `formal/ci-oxlint-hooks/OxlintHooks.tla`, `formal/ci-oxlint-hooks/OxlintHooks.cfg`, and `formal/ci-oxlint-hooks/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, B07/S8 — Invariant suite, ledger seed, and `cross-context-via-contracts-only`.**
> Source: B07/S8, #286 and `formal/b07-invariants-seed/contract.md`.
> `judgeServiceImport` corresponds to `AdmitImport` and `ReportBreach`, and preserves `CrossingsAreContracts` and `BreachesAreReported`.
> The replay of `seed/lanes/a.sql` corresponds to `RunSeed`, and preserves `ReplayKeepsStoredRows`.
> `formal/b07-invariants-seed/InvariantsSeed.tla`, `formal/b07-invariants-seed/InvariantsSeed.cfg`, and `formal/b07-invariants-seed/spec-drift.json` record the finite correspondence and controls.
> `docs/product/domain/context-map.md` §5 governs the rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, S0 — The clock of the API, the pinned day and Access's time zone (T31).**
> Source: T31, #302, DS-162 and `formal/t31-today-clock/contract.md`.
> `createToday` corresponds to `AnswerPinned`, `RefuseMalformedPin`, `IgnorePin`, and `AnswerFromClock`, and preserves `ProductionReadsClock`, `MalformedPinNeverAnswers`, and `IgnoredPinReportedOnce`.
> `verifyPinnedDay` holds the pins of `.env.example`, `.github/workflows/check.yml`, and `.github/workflows/production.yml` equal to `SEEDED_TODAY`.
> `formal/t31-today-clock/PinnedDay.tla`, `formal/t31-today-clock/PinnedDay.cfg`, and `formal/t31-today-clock/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, S0 — Lane A status catalogue exemption for `excluded`.**
> Source: #612 and `formal/s0-612-excluded-status/contract.md`.
> `checkForbiddenWords` corresponds to `Check`, and preserves `StatusAExcludedPasses`, `OtherCatalogueExcludedFails`, `DocsExcludedFails`, and `StatusAInternalFails`.
> `formal/s0-612-excluded-status/ExcludedStatus.tla`, `formal/s0-612-excluded-status/ExcludedStatus.cfg`, and `formal/s0-612-excluded-status/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, S0 — CI setup action omits cross-branch `.next/cache`.**
> Source: #615 and `formal/s0-615-ci-build-cache/contract.md`.
> `verifyBuildCache` corresponds to `AdmitSafeBuildCache`, `RejectNextCache`, `RejectOldKey`, `RejectBadRestoreKeys`, and `RejectDroppedCache`, and preserves `AdmittedBuildCacheIsSafe`, `NextCacheNeverAdmitted`, `OldKeyNeverAdmitted`, and `RestoreKeysNeverAdmitted`.
> `formal/s0-615-ci-build-cache/BuildCache.tla`, `formal/s0-615-ci-build-cache/BuildCache.cfg`, and `formal/s0-615-ci-build-cache/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **S0 audit calls on Space mutations (#553, 2026-12-27)**
> DS-281 and `formal/s0-553-after-mutation-gate/contract.md` define the rule.
> `Decide` models the decision of `inspectMutations` for two paths.
> `EveryCommitAudited` requires the call on each path that can commit.
> `RejectionHasWitness` requires a path that can commit without the call.
> An early return without the call violates `EveryCommitAudited` in the negative control.

> **Note 2026-12-27, S0: Move `zod` to `@sumdoor/i18n` dependencies and verify runtime imports of packages.**
> Source: #621 and `formal/s0-621-runtime-deps/contract.md`.
> `verifyWorkspaceRuntimeDeps` corresponds to `AdmitSafeRuntimeImport`, `AdmitNonRuntimeOrLocal`, `RejectDevOnlyImport`, `RejectUndeclaredImport`, `RejectUnresolvableDynamicImport`, and `RejectParseOrManifestFailure`, and preserves `DevOnlyRuntimeImportNeverAdmitted`, `UndeclaredRuntimeImportNeverAdmitted`, `UnresolvableDynamicImportNeverAdmitted`, `ParseFailureNeverAdmitted`, and `AdmittedRuntimeImportDeclared`.
> `formal/s0-621-runtime-deps/RuntimeDeps.tla`, `formal/s0-621-runtime-deps/RuntimeDeps.cfg`, and `formal/s0-621-runtime-deps/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **S0 market defaults (#546, 2026-12-27)**
> `Check` represents `scanned`, `literalsIn` and `violations` in `tooling/market-defaults.test.ts`.
> `formal/s0-546-market-defaults/contract.md` gives the bounds of the model under DZ-95.
> `formal/s0-546-market-defaults/MarketDefaultsNegative.cfg` restores the missed date and violates `RefusesPaddedDate`.

> **Note 2026-12-27, S0: Stack test ports (#579).**
> `Render` uses the blocks selected by `STACK_ARGS` in `tooling/stack/fixture.ts`.
> `CheckRender` models the full result assertions in `tooling/stack/new.test.ts` and `tooling/stack/down.test.ts`.
> `formal/s0-579-stack-test-ports/contract.md` states the bounds and the negative control under DZ-95.

> **Note 2026-12-24, S0: an encryption key in each local stack `.env` (#572).**
> Source: `formal/stack-encryption-key/contract.md` and `tooling/stack/render.ts`.
> `renderEnv` corresponds to `RenderLane`, and `bootstrapEntries` corresponds to `BootstrapFill` and `BootstrapKeep`.
> They preserve `ToolAlwaysLeavesKey`, `RenderTakesFreshKey`, and `BootstrapKeepsHeldKey`.
> `formal/stack-encryption-key/StackEncryptionKey.tla`, `formal/stack-encryption-key/StackEncryptionKey.cfg`, and `formal/stack-encryption-key/spec-drift.json` record the finite correspondence and controls.
> ADR 0005 D6 governs the per-worktree value and stays Proposed. ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, S0 (T27) — `services/emission.ts` in `cross-context-via-contracts-only`.**
> Source: DS-284, #277 and `formal/t27-emission-boundary/contract.md`.
> `judgeServiceImport` corresponds to `AdmitImport` and `ReportBreach`, and preserves `HubImportsOnlyEvents`, `CrossingsAreContracts`, and `BreachesAreReported`.
> `formal/t27-emission-boundary/EmissionBoundary.tla`, `formal/t27-emission-boundary/EmissionBoundary.cfg`, and `formal/t27-emission-boundary/spec-drift.json` record the finite correspondence and controls.
> `docs/product/domain/context-map.md` §5 governs the rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, S0 — The Storage API in the gate jobs (T39).**
> Source: T39, #356, DS-295 and `formal/t39-storage-ci/contract.md`.
> `verifyStorageApi` corresponds to `StartStack`, `ResetDatabase`, `ConfirmStorage`, `RefuseStorage`, `RunTests`, and `FinishJob`, and preserves `GreenJobHadStorage` and `FailedSetupNeverGreen` across `.github/actions/setup-supabase/action.yml`, `.github/workflows/check.yml`, and `.github/workflows/production.yml`.
> `formal/t39-storage-ci/StorageCi.tla`, `formal/t39-storage-ci/StorageCi.cfg`, and `formal/t39-storage-ci/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, B12/S1 — The history of FX rates.**
> Source: B12/S1, #340 and `formal/b12-fx-rates-history/contract.md`.
> `backfillHistory` corresponds to `BackfillCurrency`, `readStoredSpans` to `ReadFrontiers`, `loadPublications` to `WriteLaterDay`, and the error of `runFxDaily` to `FailLoad`.
> They preserve `LoadReachesEachCurrency`, `WholeHistoryHasNoGap`, and `NoRateAfterItsDay`.
> `formal/b12-fx-rates-history/FxRatesHistory.tla`, `formal/b12-fx-rates-history/FxRatesHistory.cfg`, and `formal/b12-fx-rates-history/spec-drift.json` record the finite correspondence and controls.
> ADR 0012 D4 governs the rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, B08/S1, Account and Wallet Doors, their audit rows and the emission module.**
> Source: B08/S1, #320 and `formal/b08-account-doors/contract.md`.
> `lockAccount` corresponds to `LockAccount`, `changeAccount` to `CommitChange` and `RollBack`, and they preserve `RowsFixClassification`.
> `afterMutation` corresponds to `EmitActivity`, and preserves `EachCommitIsAudited`.
> `judgeServiceImport` corresponds to `AdmitImport`, and preserves `EmissionReadsEventsOnly`.

> The model counts `services/jobs` and each module outside `services` as `outside`, which a context can import and `emission.ts` cannot.
> `formal/b08-account-doors/AccountDoors.tla`, `formal/b08-account-doors/AccountDoors.cfg`, and `formal/b08-account-doors/spec-drift.json` record the finite correspondence and controls.
> `docs/product/domain/context-map.md` §5 governs the import rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, B12/S2, the FX snapshot of a Transaction.**
> Source: B12/S2, #341 and `formal/b12-fx-snapshot/contract.md`.
> `absentSnapshotIds` corresponds to `ListAbsentRow`, `lockSnapshotInputs` to `LockRowAndRead`, `fillAbsentSnapshots` to `FillRow`, and `resnapshotTransactions` to `ChangeAndResnapshot`.
> The last two write through `updateTransactionSnapshot`, which holds the lock rule of `LockKeepsSnapshot` for a hidden row too.

> They preserve `SnapshotMatchesRow`, `NoSnapshotWithoutRate`, and `LockKeepsSnapshot`.
> `formal/b12-fx-snapshot/FxSnapshot.tla`, `formal/b12-fx-snapshot/FxSnapshot.cfg`, and `formal/b12-fx-snapshot/spec-drift.json` record the finite correspondence and controls.
> ADR 0012 D3 and D4 govern the rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, B12/S3 — The switch of the Base currency.**
> Source: B12/S3, #342 and `formal/b12-base-recompute/contract.md`.
> `lockSnapshotInputs` corresponds to `ChildLockRow`, `recomputeSnapshots` to `ChildConvert`, `holdBaseCurrency` to `WriterHoldSpace`, `resnapshotTransactions` to `WriterChangeRow`, `writeSpaceBaseCurrency` to `SwitchSpace`, `endUnfinishedRun` to `FailRun`, `recordBaseCurrencyRunProgress` to `RecordProgress`, and `latestBaseCurrencyRun` to `ReadRun`.
> They preserve `RowsFollowSwitch`, `SnapshotMatchesRow`, `LockKeepsSnapshot`, `SwitchOnlyAtEnd`, `FailedRunStaysFailed`, and `NoLateChild`.
> `formal/b12-base-recompute/BaseRecompute.tla`, `formal/b12-base-recompute/BaseRecompute.cfg`, and `formal/b12-base-recompute/spec-drift.json` record the finite correspondence and controls.
> ADR 0012 D2 governs the rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-24, B08/S2 — Valuations, Account kind names and the accounts page.**
> Source: B08/S2, #321 and `formal/b08-valuations/contract.md`.
> `setValuation` corresponds to `SetValuation`, and preserves `HistoryMovesEarlierOnly` and `CurrentFollowsLatest`.
> `revertValuation` corresponds to `RevertValuation`, and preserves `UndoKeepsAnAnchor`.
> `afterMutation` corresponds to `EmitActivity`, and preserves `EachWriteIsAudited`.
> `formal/b08-valuations/Valuations.tla`, `formal/b08-valuations/Valuations.cfg`, and `formal/b08-valuations/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, B12/S4 — The Doors of the FX rates.**
> Source: B12/S4, #343 and `formal/b12-fx-doors/contract.md`.
> `readFxRate` corresponds to `ResolveDay`, `convertOn` to `AnswerRate`, `rateOn` to `AnswerMissing`, `lookupRate` to `AnswerItself`, and `requireScope` to `RefuseScope`.
> They preserve `NoFigureWithoutRate`, `OneOnlyIntoItself`, `ScopeBeforeRate`, and `NoRateAfterItsDay`.
> `formal/b12-fx-doors/FxDoors.tla`, `formal/b12-fx-doors/FxDoors.cfg`, and `formal/b12-fx-doors/spec-drift.json` record the finite correspondence and controls.
> ADR 0012 D4 governs the rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, B08/S4 — Net worth now and `reports.netWorth`.**
> Source: B08/S4, #323 and `formal/b08-net-worth/contract.md`.
> `readNetWorth` corresponds to `ReadNetWorth`, and preserves `MissingIsNeverCounted`, `NoTotalOfAnEmptySum`, `ReadyHidesNothing`, and `ReasonStandsWithItsState`.
> `changeAccount`, `setValuation` and the load of a rate correspond to `ChangeFact`.
> `judgeServiceImport` corresponds to `AdmitImport`, and preserves `InsightsReadsContractsOnly`.
> `formal/b08-net-worth/NetWorth.tla`, `formal/b08-net-worth/NetWorth.cfg`, and `formal/b08-net-worth/spec-drift.json` record the finite correspondence and controls.
> `docs/product/domain/context-map.md` §5 governs the import rule, and ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, B08/S5 — The null amount, the one insert and the I7 fixtures.**
> Source: B08/S5, #324 and `formal/b08-needs-review/contract.md`.
> `insertTransactions` corresponds to `RunStatement`, `RefuseStatement` and `CommitInsert`, and preserves `BatchLandsWhole`.
> `private.transactions_unknown_amount_guard()` corresponds to `JudgeClear` and `JudgeSplit`, and preserves `NoSplitOfAnUnknownAmount`.
> `createActivityRegistry` corresponds to `RegisterPosted`, and preserves `PostedIsRegisteredOnce`.
> `formal/b08-needs-review/NeedsReview.tla`, `formal/b08-needs-review/NeedsReview.cfg`, and `formal/b08-needs-review/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-25, B09/S1 — The transactions list query and coverage.**
> Source: B09/S1, #325 and `formal/b09-transactions-table/contract.md`.
> `readTransactions` corresponds to `ReadList`, and preserves `NoFilterNeverPartial`.
> `TransactionsView` corresponds to `RenderSurface`, and preserves `PartialNeverNoData`.
> `formal/b09-transactions-table/TransactionsList.tla`, `formal/b09-transactions-table/TransactionsList.cfg`, and `formal/b09-transactions-table/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-27, B09/S2: Filters, search chips, shortcuts, `transactions_search` and `tags_list`.**
> Source: B09/S2, #326 and `formal/b09-transactions-table/contract.md`.
> `readTransactions` and `readTransactionsSearch` correspond to `ReadList`, and preserve `NoFilterNeverPartial`, `UnknownAmountHidesBaseRate` and `MissingRateNeverReady`.
> `TransactionsView` (with `SearchFilter` and `TableShortcutsFooter`) corresponds to `RenderSurface`, and preserves `PartialNeverNoData`.
> `formal/b09-transactions-table/TransactionsList.tla`, `formal/b09-transactions-table/TransactionsList.cfg`, and `formal/b09-transactions-table/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-27, B09/S3: Bulk bar, `bulk_action` place, confirm dialog, ceiling guard, and `transactions_update_bulk`, `transactions_exclude` and `transactions_delete`.**
> Source: B09/S3, #327 and `formal/b09-transactions-table/contract.md`.
> `readTransactions` and `readTransactionsSearch` correspond to `ReadList`, and preserve `NoFilterNeverPartial`, `UnknownAmountHidesBaseRate` and `MissingRateNeverReady`.
> `TransactionsView` (with `useTransactionsBulkBar`, `MobileBulkBar` and `bulk_action` places) corresponds to `RenderSurface`, and preserves `PartialNeverNoData`.
> `formal/b09-transactions-table/TransactionsList.tla`, `formal/b09-transactions-table/TransactionsList.cfg`, and `formal/b09-transactions-table/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-27, B09/S8: Onboarding and dismissal.**
> Source: B09/S8, #332 and `formal/b09-onboarding/contract.md`.
> `readOnboarding` and `progressOf` implement `Read`. The checklist and `EmptyView` use that result.
> `dismissChecklist` implements `Dismiss`. Only the caller can change this preference.
> `formal/b09-onboarding/Onboarding.tla` covers `RequiredOnly`, `DerivedSteps`, `CallerOnly` and `Surface`.
> `formal/b09-onboarding/Onboarding.cfg` lists the invariants. `formal/b09-onboarding/spec-drift.json` links the tests.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-27, B09/S7: Export task and Doors.**
> Source: B09/S7, #331 and `formal/b09-s7-export-doors/contract.md`.
> `requestExport`, `startExport`, `completeExport` and `failExport` correspond to `Request`, `Start`, `Complete` and `Fail`.
> `readJob` and `exportAvailability` correspond to `Read`. The model tests `PrivateLink`, `BoundedLink`, `OneNotice` and `TerminalState`.
> `formal/b09-s7-export-doors/ExportDoors.tla`, `formal/b09-s7-export-doors/ExportDoors.cfg` and `formal/b09-s7-export-doors/spec-drift.json` record the model and controls.

The candidate and input comparisons represent evidence drift.
The before and after inventories represent the preservation duty of §D6.
The prerequisite flags represent independent owner, source, installation, proof, and gate results.
The witness permits only a fresh review run. It grants no installation, acceptance, or merge authority.
`formal/adoption/spec-drift.json` links the proposed procedure criteria to its controls.
ADR 0026 remains Proposed. Its planned procedure is a checked candidate rather than an effective accepted decision.

> **Note 2026-12-25, B08/S3 — The snapshot of the Daily balances and its two Doors.**
> Source: B08/S3, #322 and `formal/b08-snapshots/contract.md`.
> `lockSpaceRoll` corresponds to `TakeLock`, and preserves `OneRunRollsASpace`.
> `snapshotSpace` corresponds to `CommitRoll`, and preserves `LastWriteIsRolled` and `LatestDayStays`.
> `triggerSnapshot` corresponds to `CommitWrite`. `createRecordedTransaction` corresponds to `EmitEvent`, and preserves `EachWritingRunIsRecorded`.
> `formal/b08-snapshots/Snapshots.tla`, `formal/b08-snapshots/Snapshots.cfg`, and `formal/b08-snapshots/spec-drift.json` record the finite correspondence and controls.
> ADR 0010 D4 governs the gate proof record.

> **Note 2026-12-27, S0, Database imports in API services (#551).**
> The rule in `docs/product/domain/context-map.md` §5 has its criteria in `formal/s0-551-db-context-boundaries/contract.md`.
> `judgeServiceImport` corresponds to `Decide` in `formal/s0-551-db-context-boundaries/DatabaseImports.tla`.
> `formal/s0-551-db-context-boundaries/DatabaseImports.cfg` lists `MappedOnly`, `ForeignReadsRefused`, `ContractsAdmitted` and `OwnerAndSharedAdmitted`.
> `formal/s0-551-db-context-boundaries/spec-drift.json` links the tests. ADR 0010 D4 governs the proof record.

> **Note 2026-12-27, S0, local TOTP (#453).**
> `signInLocalFixture` corresponds to `SignIn`, and `enrolTotp` corresponds to `Enrol` and `Verify` (DS-314).
> In `CallDoor`, the User can present either token to `superAdminProcedure`.
>
> `formal/s0-453-t45-local-totp/LocalTotp.tla` and `formal/s0-453-t45-local-totp/LocalTotp.cfg` check `VerifiedOnly`, `EnabledReachesAal2`, `RequiresAal2`, `RequiresGovernance` and `AdmitsAdmin`.
> `LocalTotpNegative.cfg` omits the AAL2 check and violates `RequiresAal2`.
> `formal/s0-453-t45-local-totp/spec-drift.json` links the tests to the criteria.

> **Note 2026-12-28, S0, T10 anonymiser (#134).**
> `anonymiseCsv` implements `Transform`. In `main`, `Write` creates a new file and `Report` prints the summary after the write.
> `formal/s0-t10-anonymiser/Anonymise.tla` and `formal/s0-t10-anonymiser/Anonymise.cfg` check `PrivateMasked`, `KeptIntact`, `NewFileOnly` and `CountsOnly`.
> `formal/s0-t10-anonymiser/spec-drift.json` links the controls. The negative control copies a private cell and violates `PrivateMasked`.

> **Note 2026-12-28, S0, B11 package goldens (#334).**
> ADR 0012 D1 and DS-319 govern the exemption in `formal/s0-b11-board-precheck/contract.md`.
> `Check` represents `scanned`, `literalsIn` and `violations` in `tooling/market-defaults.test.ts`.
> `formal/s0-b11-board-precheck/PackageGoldens.tla` and `formal/s0-b11-board-precheck/PackageGoldens.cfg` check `GoldensExempt`, `SourceGated` and `ScanPreserved`.
> `formal/s0-b11-board-precheck/spec-drift.json` links the tests. The negative control skips `src` and violates `SourceGated`.

> **Note 2026-12-28, B18/S1, Merchant ownership (#430).**
> `globalWriteProblem` implements `Decide`. The model also maps `approvedMerchantsByIds` to `Read` and `renderDerived` to `Render`.
> `formal/b18-s1-merchant-schema/MerchantOwnership.tla` and `formal/b18-s1-merchant-schema/MerchantOwnership.cfg` cover `GlobalProtected`, `SpaceAllowed`, `ApprovedOnly` and `ArrayNote`.
> `formal/b18-s1-merchant-schema/spec-drift.json` links the controls. The negative control accepts `space_id: null` and violates `GlobalProtected`.

> **Note 2026-12-28, B11/S1, CSV presets (#334).**
> ADR 0010 D4 governs `formal/b11-s1-presets-parser/contract.md`.
> `Check` represents `readCsv`, `parseImport`, `checkPurePackageHasNoIo`, `checkLoadedSeeds` and `verifyDeployPipeline`.
> `formal/b11-s1-presets-parser/ImportChecks.tla` and `formal/b11-s1-presets-parser/ImportChecks.cfg` check `GateCoverage`, `UniqueMatch` and `RowPriority`.
> `formal/b11-s1-presets-parser/spec-drift.json` links the tests. The negative control omits the purity check and violates `GateCoverage`.

> **B18/S2 Merchant resolution (#431), 2026-12-28**
> `Filter` represents `eligibleAlias` and the import rule in `checkPurePackageHasNoIo`. `Select` represents `resolveMerchant`.
> `formal/b18-s2-merchants-resolution/MerchantResolution.tla` and `formal/b18-s2-merchants-resolution/MerchantResolution.cfg` cover `Pure`, `ApprovedOnly`, `SpaceOnly`, `Ordered`, `OwnFirst` and `Unresolved`.
> `formal/b18-s2-merchants-resolution/spec-drift.json` links the tests. The mutation admits a foreign Space and violates `SpaceOnly`.

> **Note 2026-12-28, B11/S2, CSV mapping (#335).**
> ADR 0010 D4 governs `formal/b11-s2-model-mapping/contract.md`.
> `Propose` represents `mappingRequest`, `mappingAnswerSchema`, `createExtractionProvider`, `proposeMapping` and `verifyDeployPipeline`.
> `Persist` represents `storeImportMapping`.
>
> `formal/b11-s2-model-mapping/Mapping.tla` and `formal/b11-s2-model-mapping/Mapping.cfg` check `BuildAllowed`, `LimitedRequest`, `SourceChoice` and `WriteScope`.
> `formal/b11-s2-model-mapping/spec-drift.json` links the tests, including the third sample row that violates `LimitedRequest`.

> **T42 Inbox address reservation (#392), 2026-12-28**
> ADR 0031 governs `formal/s0-t42-inbox-address-reservation/contract.md`.
> `Reserve` represents `private.allocate_inbox_slug`. `Commit` represents the transaction that calls `rotateInboxAddress` or `private.handle_new_user`.
> `rotationEvent` supplies the rotation key and payload. The mutation permits two holders of one digest and violates `Exclusive`.

> **B18/S3 Enrichment (#432), 2026-12-28**
> `Match` represents `modelNames`. `Commit` represents `planTransactionUpdateColumns`, `applyMerchantProposals` and `commitPage`.
> `formal/b18-s3-enrichment-job/Enrichment.tla` and `formal/b18-s3-enrichment-job/Enrichment.cfg` check `MatchedById`, `Protected`, `Scoped`, `Complete` and `SingleAudit`.
> `formal/b18-s3-enrichment-job/spec-drift.json` links the tests. The mutation accepts a repeated answer and violates `MatchedById`.

> **P8 Transfer and duplicate candidates (#170), 2026-12-28**
> `Rank` represents `scoreTransferCandidates`. `Convert` represents `deriveFxSpreadMinor` after conversion at the outflow date.
> `Review` represents `scoreDuplicateCandidate`. The mutation permits a tie and violates `UniqueBest`.
> See `formal/s0-p8-transfer-dedup-goldens/contract.md` for the criteria.

> **B18/S4 Merchant logos (#433), 2026-12-28**
> `Sign` and `Resolve` represent `resolveLogos`. `Render` and `Fail` represent `LogoImg`.
> `Check` and `Convert` represent `inspectLogo` and `processLogoUpload`.
> `formal/b18-s4-logos-and-uploads/LogoPolicy.tla` and `formal/b18-s4-logos-and-uploads/LogoPolicy.cfg` check `Takedown`, `SpaceOnly`, `Ordered`, `BrowserOnly` and `Bounded`.
> `formal/b18-s4-logos-and-uploads/spec-drift.json` links the tests. The mutation signs a private path during a takedown.

> **Note 2026-12-28, B11/S3, CSV import (#336).**
> ADR 0010 D4 governs `formal/b11-s3-import-pipeline/contract.md`.
> `Create` and `Confirm` represent `create` and `confirm`. `Start` represents `startImport`.

> `ReadRange` represents `readFile` and `bufferFile`. `Commit` represents `replayCsv` and `load`.
> `Fail` represents `endUnfinishedRun` and `failImport`.

> `formal/b11-s3-import-pipeline/Import.tla` and `formal/b11-s3-import-pipeline/Import.cfg` check `TargetScope`, `OrderedReads`, `AtomicLoad` and `AtMostOnce`.
> `formal/b11-s3-import-pipeline/spec-drift.json` links the tests. Removing the check at commit violates `AtMostOnce`.

> **P10 Sankey allocation (#172), 2026-12-28**
> `Balance` represents `projectSankeyReport` after the choice of basis and before layout.
> The mutation omits the deficit source and violates `GlobalBalance`.
> See `formal/s0-p10-sankey-balancing-proof/contract.md` for the criteria.

> **B18/S5 Merchant corrections (#434), 2026-12-28**
> `Assign` and `Undo` represent `assignMerchant` and `restoreAssignmentRows`. `Override` and `Submit` represent `overrideMerchant` and `submitMerchant`.
> `formal/b18-s5-merchant-corrections/Consent.tla` and `formal/b18-s5-merchant-corrections/Consent.cfg` check `Disclosed`, `Quota`, `Assignment`, `Protected` and `Private`.
> `formal/b18-s5-merchant-corrections/spec-drift.json` links the tests. The mutation admits a proposal without consent and violates `Disclosed`.

> **B16b/S1 notification core (#658), 2026-12-28**
> `Enqueue` represents `emitNotice` and `deliveryPlans`. `Dispatch` represents `dispatchConsumers` after commit.
> Omitting delivery insertion violates `AtomicNotice`. See `formal/b16b-s1-notification-core/contract.md` for the criteria.

> **Note 2026-12-28, B11/S4, Import undo (#338).**
> ADR 0010 D4 governs `formal/b11-s4-import-undo/contract.md`.
> `Undo` represents `undoImport`, `claimImportUndo`, `markImportRows` and `reviewImportRows`.
> `Restore` represents `restoreImport` and `restoreImportRows`.
> `formal/b11-s4-import-undo/ImportUndo.tla` and `formal/b11-s4-import-undo/ImportUndo.cfg` check `TypeOK`, `AuthorisedOnly`, `SingleClaim`, `PreserveOtherMarks` and `ExactRestore`.
> `formal/b11-s4-import-undo/spec-drift.json` links the tests. A restore that checks only the timestamp violates `PreserveOtherMarks`.

> **B16b/S2 email delivery (#659), 2026-12-28**
> `Claim` starts the first service transaction. `Decline` records a refusal. Only `Commit` reserves an attempt. `Transport` represents `transmit` between transactions.
> `Finish` represents `settleAttempt` and `finish`. Using the attempt number as the key violates `SameRequest`.
> See `formal/b16b-s2-email-channel/contract.md` for the criteria.

> **B18/S6 Merchant governance (#435), 2026-12-28**
> `Review` and `Rollback` represent admission and rollback in `superAdminProcedure`. `SaveAlias` represents `approve` before it clears evidence.
> `Commit` represents `auditedWrite`. `Deliver` represents the callback in `takedown`, private notices and the work of `reResolve` after commit.
> `formal/b18-s6-merchant-governance/Governance.tla` and `formal/b18-s6-merchant-governance/Governance.cfg` model `Authorized`, `Private`, `Decided`, `Delivery` and `Followers`.
> `formal/b18-s6-merchant-governance/spec-drift.json` links the tests. Allowing a write at AAL1 violates `Authorized`.

> **B14/S1 Transfer pairs (#393), 2026-12-28**
> `Link` and `Unlink` change the pair and both pointers in one commit. `Invalidate` and `RemoveFee` model the changes that `transfer_pair_guard` checks on the Transaction side.
> `Review` uses an ordered key for both suggestions and refusals. The mutation permits a missing pointer and violates `ExactLinks`.
> See `formal/b14-s1-transfer-pairs/contract.md` for the SQL checks and the two concurrent writers.

> **B18/S7 Merchant Doors (#436), 2026-12-28**
> `Submit` represents the Space lock and quota decision in `submitMerchant`. `Discover` and `Read` represent `registerIdResource`. `Review` represents `superAdminProcedure` and confirmation.
> `formal/b18-s7-merchant-doors/MerchantDoors.tla` and `formal/b18-s7-merchant-doors/MerchantDoors.cfg` check `Quota`, `Scoped`, `Private` and `Governance`.
> `formal/b18-s7-merchant-doors/spec-drift.json` links the tests. A second call that uses the first count violates `Quota`.

> **S0 — Programme preservation after DZ-104 (#391), 2026-12-28**
> `Compare` models the dependency filter `outsideAmended` and the four independent checks in `tooling/b03-preservation.test.ts`.
> `formal/s0-board-fold-dz104/Preservation.tla` and `formal/s0-board-fold-dz104/Preservation.cfg` check `DomainPreserved`, `DependenciesPreserved` and `AmendmentsAccepted`.
> `formal/s0-board-fold-dz104/spec-drift.json` links both criteria to `B03-domain`. Exempting B22 as well as B22b and B31b violates `DependenciesPreserved`.

> **S0 — Connections callback store (#440), 2026-12-28**
> `Store` models the conflict check in `storeProviderCallback` on the key from `providerCallbackKey`. `Read` models `resendCallbackByEmailId`.
> `Refuse` represents the role checks and `Discard` covers invalid input and rollback. The mutation drops the sender from the key comparison and violates `StoreOnce`.
> The bounds and database checks are in `formal/s0-provider-webhooks/contract.md`.

> **B14/S3 Detection (#395), 2026-12-28**
> `Link` and `Detach` model both pointers. `Move` carries the pair or refusal to the canonical ID. `UndoImport` protects the linked leg.
> `Deliver` represents the balance child after commit. `Rebuild` requires an active target and a changed spread.
> Omitting the credit pointer violates `ExactLinks`. See `formal/b14-s3-transfer-detection/contract.md` for the bounds.

> **S0: CI shard counts (DS-407), 2026-12-29.**
> `verifyCheckWorkflow` compares both flags with the counts from `buildTestPlan`. `CheckCounts` models this comparison.
> `Assign` models one append in `assignShards`. Replacing the contents of a used shard loses a file and violates `NoOmissions`.
> For DS-408, `CheckBudget` models the comparisons in `evaluateRunBudgets` after assignment.
> `BudgetBoundary` rejects a DB step over 90 seconds or a full run over 260 seconds.
> Since 2026-12-30 it rejects only a DB step over 180 seconds. A DB step over 90 seconds or a full run over 115 seconds of work gives a warning (`formal/s0-ci-noise/contract.md`).

> **S0 broadcasts for a Space (#439), 2026-12-29**
> `CheckLayout` models the owner test in `checkSchemas` and the migration as in `realtimeAmendments`.
> `Validate` and `Send` model the argument checks and row images in `broadcast_space_change`.
> If the trigger accepts `ids`, the `FailClosed` check fails. See `formal/s0-realtime-key-only/contract.md` for the bounds.

> **B14/S4 Refunds (#396), 2026-12-29**
> `Apply` models `classifyTransactions` after `writeMerchantPatches` or `writeLeg`, and the rate choice in `fillAbsentSnapshots` and `recomputeSnapshots`.
> Applying the credit rate to a match violates `RateOwnership`. ADR 0012 D4 and ADR 0013 D4–D5 govern the rule.
> See `formal/b14-s4-refunds/contract.md` for the bounds.

> **B14/S5 Rules (#397), 2026-12-29**
> `Request` represents `applyRule`. The worker's `run` and `endUnfinishedRun` correspond to `Start` and `Fail`.
> `Apply` covers `run` in the API and `applyRuleChanges`. `Undo` covers `restoreRuleChanges`.
> Removing the lock test violates `Protected`. See `formal/b14-s5-rules/contract.md` for the bounds.

> **Note 2026-12-29, B19/S1, Inbox identity (#439)**
> `Receive` models the original path check in `createOrReuseInboxItem`. `Read` models the Space filter in `inboxItemByPath`.
> `Link` and `Unlink` represent `linkInboxAttachment` and `unlinkInboxAttachment`. `Manual` represents the removal inverse in `createAttachment`.
> `Propose` and `Decide` check the open pair constraint. A mutation that selects by message violates `StableIdentity`.
> The bounds and database checks are in `formal/b19-s1-inbox-schema/contract.md`.

> **Note 2026-12-29, B19/S2, Inbox callbacks (#440)**
> `Verify` and `Parse` represent `verifySvix` and `parseInbound`. `Route` models `spaceForInboxSlug`. `Store` models the commit in `storeInbound`.
> Routing on a reservation violates `CurrentOnly`. See `formal/b19-s2-inbound-webhook/contract.md` for the bounds.

> **Note 2026-12-29, B19/S3, document ingest (#441)**
> `Check` models `checkAttachment` and the route checks in `ingest`. `Store` and `Compensate` model the Vault operations in `saveOriginal`.
> `Commit` models `createOrReuseInboxItem` and the event key. Removal of a committed file violates `Durable`.
> The bounds are in `formal/b19-s3-inbox-ingest/contract.md`.

> **Note 2026-12-29, B19/S4, classification (#442)**
> `Read` represents the Space and path checks in `extractInboxDocument` and `readOriginal`.
> `Classify` selects the archive or the first pass. `Fallback` uses the text layer. `Extract` models the result of `normalise`.
> A read without the Space check violates `OwnSpace`. See `formal/b19-s4-documents-extract/contract.md` for the bounds.

> **B14/S6 Transfer review (#398), 2026-12-29**
> `Link`, `Unlink` and `Reject` represent `linkPair`, `unlink` and `reject`. `Discover` represents `similarTransactions`.
> `Preview` represents `previewRule`. `Apply` and `Replay` represent the two outcomes of `applyRule` for a valid request.
> Writing all candidates violates `ExactSelection`. See `formal/b14-s6-transfers-similar/contract.md` for the bounds.

> **Note 2026-12-29, B19/S4b, extraction cascade (#443)**
> `Merge` keeps valid fields. `Select` requests the remaining gaps. `Check` allows a repair before `Commit` saves the document and its audit.
> Replacing a valid field with an invalid answer violates `KeepValid`. See `formal/b19-s4b-extraction-cascade/contract.md` for the bounds.

> **B14/S7 Door parity (#399), 2026-12-29**
> `List` represents `listTransfers`. `Challenge` represents `openConfirmation`. `Delete` represents `deleteRule`.
> `Change` represents a later revision that `lockRule` reads. `Restore` represents `restoreRule` and the Undo receipt.
> A restore after that change violates `SameDeletion`. See `formal/b14-s7-parity/contract.md` for the bounds.

> **Note 2026-12-29, B19/S5, match eligibility (#444)**
> `Score` applies the decline penalty. `Classify` requires comparable amounts. `Verify` requires the reviewed profile and the correct prediction.
> A proposal without a rate violates `WithholdMissing`. See `formal/b19-s5-matching-scorer/contract.md` for the bounds.

> **Note 2026-12-29, B19/S5b, matching decisions (#445)**
> `Calibrate` sets the floors once per window. `Suggest` records the proposal. `Confirm` links one Transaction after the User decides.
> `Expire` and `Restore` represent an Import cycle. A link at suggestion time violates `ExplicitLink`.
> See `formal/b19-s5b-matching/contract.md` for the bounds.

> **Note 2026-12-29, B15/S1, allocation balance (#401)**
> `SelectRows` represents the Space and basis tests in `statementEvidence` and the Ledger read.
> `Balance` represents the residual in `buildSankey`. `Publish` represents the range guard in `readSankey`.
> Without the deficit source, `Conservation` fails. See `formal/b15-s1-report-projections/contract.md` for the bounds.

> **Note 2026-12-29, B19/S6, Inbox decisions (#446)**
> `Insert` requires both write Scopes. `Link` precedes `ReadAndCommit`. Only a commit permits `Dispatch`.
> `Rollback` leaves no visible rows. `Rotate` and `SetBlock` keep address data out of Activities. `Receive` completes the optional step.
> An insert with one Scope violates `Authorised`. See `formal/b19-s6-inbox-ui/contract.md` for the bounds.

> **Note 2026-12-29, B15/S2, monthly reads (#402)**
> `Read` represents the checks in `cachedContributions`. `Replace` represents the write and audit in `run` under the Space lock.
> Removing the source revision check violates `Fresh`. See `formal/b15-s2-rollups/contract.md` for the bounds.

> **Note 2026-12-29, B19/S7, document retention (#447)**
> `downloadDocument` implements `Download`. The function `deleteInboxItem` implements `BeginDelete`, `Interrupt` and `Commit`.
> `removeDocumentFiles` implements `Remove`. The daily job `run` implements `Sweep`.
> A commit that leaves a file violates `FilesFirst`. See `formal/b19-s7-retention/contract.md` for the bounds.

> **Note 2026-12-29, B15/S3, chart visibility (#403)**
> `Hydrate` adds the graph to the table. `Toggle` applies the mask to both. `Navigate` moves focus or changes the selection.
> `Period` chooses the motion for a new graph. An exposed table value violates `Privacy`.
> See `formal/b15-s3-sankey/contract.md` for the criteria.

> **Note 2026-12-29, B15/S4, Flow navigation (#404)**
> `Navigate` models `movePeriod` and `Select` preserves the result of `flowQuery`.
> `Inspect` covers `readFlow` and `drillRows`. If the Door omits the second Scope check, it violates `Privacy`.
> `Refresh` follows `reportsChanged`. `Filter` selects the Categories in `transactionsQuery`.
> See `formal/b15-s4-flow/contract.md` for the criteria.

> **Note 2026-12-29, B21/S1, pending and review pairs (#726)**
> `Score` represents `scoreDuplicateCandidate` and `pendingLink`. `Assign` models how `assignPendingLinks` treats a tie or changed amount.
> Lowering the similarity floor admits 599 thousandths and violates `ReviewFloor`. See `formal/b21-s1-pure-scorer/contract.md` for the bounds.

> **Note 2026-12-29, B21/S2, duplicate evaluation (#727)**
> `Validate` represents `validateLabels`. `Measure` represents `measureTier`. `Report` models the case IDs from `evaluateDuplicates`.
> Accepting either ratio alone violates `IndependentFloors`. See `formal/b21-s2-dedup-goldens/contract.md` for the bounds.

> **Note 2026-12-29, B15/S5, Home reports (#405)**
> `Visit` uses `parseHomeLayout`. `Hydrate` covers expiry in `HomeGrid`. `Choose` uses `layoutCookie` and `Reset` uses `defaultLayout`.
> `Rebuild` represents a new pair of results from `reportFigures`. Each period keeps its own coverage.
> See `formal/b15-s5-home/contract.md` for the criteria.

> **Note 2026-12-29, B15/S6, report access (#406)**
> `Dispatch` uses `hiddenToolRefusal`. `Read` uses `reportFigures` in the Space of the caller.
> `Fold` represents `boundSankey`. `Answer` covers the order of the reason and figures in `moneyFlowPrompt`.
> See `formal/b15-s6-reports/contract.md` for the criteria.

> **Note 2026-12-29, B21/S3, statement evidence (#728)**
> `Preview` represents `statementOverlaps`. `Detect` represents the committed lookup and insert in `detectDuplicates`.
> A retry that opens a dismissed pair violates `DecisionMemory`. See `formal/b21-s3-duplicate-candidates/contract.md` for the bounds.

> **Note 2026-12-29, B15/S7, CSV reports (#407)**
> `Register` represents one call to `registerSankey`. A change to each helper selects the test through a direct import.
> `Login` accepts only fresh mail for the fixture User. `Commit` precedes `Replay` and `Read`.
> `ClearVault` precedes `DropUser` even after a failed assertion.
> See `formal/b15-s7-lane-smoke/contract.md` for the criteria.

> **Note 2026-12-29, B21/S4, confirmed merge (#729)**
> `Preview` represents `previewMerge`. `Confirm` covers the locked check and write in `confirmMerge`. `Undo` represents `checkMergeUndo` and `unmerge`.
> A short Attachment move must roll back the whole merge. See `formal/b21-s4-confirmed-merge/contract.md` for the bounds.

> **Note 2026-12-30, B25/S1, registration age (#744)**
> `Call` and `Reset` represent `dcrRateLimit`. `Register` represents the single insert in `registerDcrClient`.
> `Preview`, `Consent`, `Exchange` and `Refresh` check the registration age with `activeRegistration`.
> `Revoke` requires a supplied client ID to match at any age. See `formal/b25-s1-dcr-hardening/contract.md` for the bounds.

> **Note 2026-12-30, B20/S1, payment evidence (#756)**
> `Read` and `Replay` represent the canonical IDs in `evidence`. `Cluster` represents `clusterAmounts`.
> `Classify` checks the status from `lifecycle`. `Corroborate` checks the hint in `detect`.
> See `formal/b20-s1-recurring-detector/contract.md` for the bounds.

> **Note 2026-12-30, B25/S2, key changes (#745)**
> `Create` represents `createApiKey`. `Edit` represents the locked transaction in `updateDisabledTools`.
> `Deactivate` represents revocation or expiry. `Read` represents the current permissions from `createPrincipalResolver` for MCP.
> See `formal/b25-s2-api-keys-polish/contract.md` for the bounds.

> **Note 2026-12-30, B25/S7, catalogue visibility (#750)**
> `Discover` represents `visibleCatalogue`. `Dispatch` represents `hiddenToolRefusal` and the guarded read in `registerCatalogue`.
> `Finish` represents disposal of the request binding in `handleRequest`.
> See `formal/b25-s7-mcp-resources-prompts/contract.md` for the bounds.

> **Note 2026-12-30, B21/S5, review queue (#730)**
> `Read` represents `reviewCards`. `Preview` and `Confirm` cover `previewMerge` and `confirmMerge`. `Dismiss` represents `dismissDuplicate`. `Undo` represents `unmerge`.
> A changed principal, input or plan requires a new preview. See `formal/b21-s5-review-queue/contract.md` for the bounds.

> **Note 2026-12-30, B20/S2, expected dates (#757)**
> `Schedule` represents `forecast`. `Advance` checks the dates in `lifecycle`.
> `Receive` covers `clusterAmounts`, `changes`, `tolerancePct` and the repeated ID check in `evidence`.
> See `formal/b20-s2-events-tolerances/contract.md` for the bounds.

> **Note 2026-12-30, B20/S3, stored decisions (#758)**
> `Recheck` represents `recheckHistory`. `Dismiss` and `Propose` cover `dismissSeries` and `recordSeries`.
> `Rekey` models `rekeyMerchant`. `Receive`, `Match` and `Unmatch` check `upsertInvoice`.
> `ClassifyMember` covers the confirmed signal in `confirmedMemberships` and `deriveFlowType`.

> **B21/S7 Pending edits (#732)**
> `Arrive` represents the rows available to `candidateIds`. `Carry` covers `assignPendingLinks`, `planSupersession` and `linkRows`.
> `Modify` represents `modifyAmount`. `Deliver` covers the effects of `applyPending` after commit.
> See `formal/b21-s7-pending-carry/contract.md` for the bounds.

> **Note 2026-12-30, S0, CI noise**
> `Judge` represents `evaluateRunBudgets` with the split of `splitJobTime`. Under DS-408 only a step over its hard limit fails. A slow step, job, critical path or setup warns. So `CheckBudget` in `formal/s0-ci-shard-scaling/ShardScaling.tla` fails a DB step over 180 seconds, and it warns over 90 seconds or over 115 seconds of work.
> `Reserve` represents the step of `.github/actions/setup-supabase/action.yml` that `verifyStackPorts` checks. `Start` represents `supabase start`.
> `Prove` represents the scope check of the proof command with the base from `baseRef`.
> See `formal/s0-ci-noise/contract.md` for the measure, the sample and the bounds.

> **Note 2026-12-30, S0, deploy build**
> `Plan` represents `selectDeployBuilds`. `Build` represents the job `deploy-build` of `check.yml`. `Judge` represents the step `verify required jobs`.
> See `formal/s0-deploy-build/contract.md` for the criteria and the limits.

#### Verification

Run the three adoption controls through the tooling test script.
Compare the actual protected file and ledger bytes before and after the transition.
The mutation removes the proof guard from `StartFresh` and must violate `Admission`.
Restore the positive model and require matching state counts.
Require a complete current proof check, all existing gates, and fresh CI before delivery.

#### B03 gate and document correspondence

Source: B03/S1 and `formal/b03/contract.md`.
The adoption explanation above remains limited to adoption.
The B03 candidate selects `formal/b03/B03.tla` and `formal/b03/B03.cfg`.
`formal/b03/spec-drift.json` connects its criteria to normal implementation controls.

The formal claim covers ordered legs, red failure summaries, signal skips, independent clauses, canonical inverse dependencies, selected data preservation, and safe pgTAP routing.
`RunLeg` and `Finish` abstract `main` in `tooling/gates.ts` after `parseLegs` validates arguments.
`CheckClause` abstracts the clause loop in `checkHeaders`.
`InvertEdge` abstracts `inverseOf` after `parseDependsOn` constructs canonical qualified edges.
`PreserveDocs` abstracts selected domain data and imported main preservation.
`RoutePgTAP` abstracts validated project cases in `tooling/pg-tap.ts`.

For category composition, `checkHeaders` is the real pure arrow from `Docs` to ordered diagnostics.
`parseDependsOn` produces `Edge` arrays consumed by `inverseOf` and `checkDepsSymmetry`.
These ordinary calls introduce no custom composition, functor, or monad.
The manifest records the pure subgraph. The contract records the shell effect boundary separately.
The shell order is spawn, await, print outcome, then continue or skip.
Structural diagnostic equality excludes wall-clock measurements.
`tooling/docs-check.test.ts` is the compiled typed witness for the pure arrow.

Implementation correspondence uses existing planted gate, clause, dependency, and routing controls.
`tooling/b03-preservation.test.ts` compares the retained decision rows and status identifiers with immutable source commits.
Run those controls separately from the model and the link validator.
The finite model bounds three legs, two clauses, four dependency pairs, and four routing classes.
It assumes correctly parsed inputs and makes no claim about OS signals, Markdown parsing, TOML, PostgreSQL, or complete document semantics.
The negative control accepts ordinary exit failures in `Finish` and must violate `FailureIsRed`.
Require unchanged positive, named negative, and restored positive runs before delivery.
No successful model run grants readiness, independent Shipping, or merge authority.

#### Session record correspondence

Source: S0 bookkeeping for PR #296 and `formal/session-record/contract.md`.
The existing adoption and B03 explanations above retain their scope.
`formal/session-record/SessionRecord.tla` and `formal/session-record/SessionRecord.cfg` check `ExactConsistency` for one parsed final Session row.
Merged history requires its actual London date. Unmerged history requires no recorded merge date.
`Validate` corresponds to the date comparison in `checkSessionLog` after matching the Session and PR.
The existing pure arrow maps `Docs` and readonly `Commit` records to ordered diagnostics with structural equality and no I/O.
It introduces no custom composition, functor, or monad.
`tooling/ledger.test.ts` supplies the typed witness and existing controls.
`formal/session-record/spec-drift.json` links their source inventories.
The model assumes authentic parsed history and correct London conversion.
The normal ledger gate checks actual commit history separately.
The negative control accepts every record and must violate `ExactConsistency`.
The model proves selected finite validation safety only. It grants no readiness, Shipping, or merge authority.

For B15/S5 (#405), let `Choose` save a layout while the device opts out. This must violate `Privacy`.
Restore the guard and check that both positive runs visit the same states.

For B15/S6 (#406), let `Dispatch` admit a disabled tool. This must violate `Visibility`.
Restore the guard and compare the two positive runs.

For B15/S7 (#407), let `Replay` append the three rows again. This must violate `SingleBatch`.
Restore the guard and compare the two positive runs.

For B25/S1 (#744), `formal/b25-s1-dcr-hardening/spec-drift.json` links the criteria to the OAuth tests.
Let `Exchange` issue tokens after expiry. This must violate `Lifetime`.
Restore the age check. Compare both positive runs.

For B20/S1 (#756), let `Corroborate` count a matching hint as a payment. This must violate `HistoryOnly`.
Restore the count and compare the two positive runs.

For B25/S2 (#745), `formal/b25-s2-api-keys-polish/spec-drift.json` links the criteria to the API and dashboard tests.
Let discovery return the previous view from another process. This must violate `Visible`.
Restore the current lookup. Compare both positive runs.

For B25/S7 (#750), `formal/b25-s7-mcp-resources-prompts/spec-drift.json` links the criteria to the MCP tests.
Let dispatch ignore disabled tools. This must violate `Guarded`. Restore the guard and compare both positive runs.

For B20/S2 (#757), let `Schedule` ignore the two months without payments. This must violate `Calendar`.
Restore the month check. Compare the two positive runs.

For B20/S3 (#758), let `Receive` forget a payment without a link. This must violate `PaidStaysPaid`.

For B21/S7 (#732), let `Carry` move Splits to a parent with a different amount. This must violate `ExactSum`.
Restore the amount check. Compare both positive runs.

### D5 — Landed ledgers

The PR of a landing block's **first** session adds `- **Landed:** none yet · B<nn> — <what that session did instead>` (vouching only for the sessions it names) or `- **Landed:** in part · B<nn> — <which Dn>`; every later session of the block extends the line or the ledger table under `## Consequences`:

| Decision | Landed in B<nn>/S<n> | Still to land |
|---|---|---|

A `Proposed` record whose *Lands* block has a delivered session in `git log` and no `Landed:` line for that block fails the `adr landed` leg. A `none yet` clause never claims nothing; an `in part` clause names at least one `Dn`.

### D6 — Changing a decision

Records are immutable in substance. A change to the **decision** is a new ADR carrying `**Amends:** NNNN — …` (narrow correction, old ADR stays in force elsewhere) or `**Supersedes:** NNNN`; the old file gains `- **Amended by:** NNNN — <what>` or `- **Superseded by:** NNNN` under its header, and the new ADR carries a `DZ-<n>` row. The one exception is a record no session has built yet (`Proposed` or `Accepted · docs PR`, with no `Landed:` line): an owner decision recorded as a `DZ-<n>` row may rewrite it in place, and the record gains `- **Amended:** <date> by DZ-<n> — <what changed>` in its header. A correction that leaves the decision intact — a citation naming the wrong key, a helper whose signature differs, work a later block did early — is an in-place block signed by the **session that made it**, placed after the text it corrects, in the PR that landed the work:

| Form | When | Must contain |
|---|---|---|
| `> **Amended <date> by B<nn>/S<n> — …**` | the old wording misleads | the verbatim wording replaced, and what a reader who trusted it would get wrong |
| `> **Note <date>, B<nn>/S<n> — …**` | the wording is merely out of date | what is now true, with a `Source:` pointer (brief session log, PR, commit) |

History is never rewritten; the old sentence stays above its correction.

### D7 — The index is generated-checked

`docs/adr/README.md` lists every ADR (number · claim · status · lands · contexts) and a *Reserved numbers* sentence. `bun run docs:check` (B03; manual check until it lands) fails when a file is missing from the index, an index row has no file, the two Status copies disagree (state, and for Accepted the stamp), an ADR lacks `Implements`, `Status`, `Date` or `Context`, a cited `ADR NNNN Dn` or `§Dn` does not exist, a forbidden alias from `docs/product/glossary.md` appears outside a backticked identifier, or §D5's ledger rule is broken.

### D8 — Citation forms

| Cite | As | Example |
|---|---|---|
| An ADR decision | `ADR NNNN Dn` | `ADR 0009 D3` |
| A decision of the ADR being read, inside that ADR | `§Dn` (or the full `ADR NNNN Dn`), never a bare `Dn` | `§D5` |
| A plan decision (table in `docs/product/decision-log.md` §1) | `D<n>` | `D20` |
| A decision-log row | `DZ-<n>` (zero-session) / `DS-<n>` (session) | `DZ-12` |
| An invariant (`docs/product/domain/model.md`) | `I<n>` | `I4b` |
| A wayfinder ticket | `T<n>` / `R<n>` / `G<n>` / `P<n>` | `R2`, `P8` |
| A block, session, issue, PR | `B<nn>`, `B<nn>/S<n>`, `#<n>` | `B14/S2`, `#57` |
| External material (vendor documentation, an RFC, a protocol specification) | a link, or the research note `R<n>` that records it | `RFC 8707`, `R15` |

Inside an ADR a bare `D<n>` is always a plan decision (`D5` is the repo reset, never the record's own fifth decision), so a record cites its own decisions as `§Dn`; the `adr citations` leg resolves `§Dn` against the `### Dn` headings of the same file and `D<n>` against `docs/product/decision-log.md` §1, and reds a `§Dn` with no heading. Bare `ADR NNNN` always resolves against this directory. A record cites only Sumdoor's own files, decisions, tickets and research notes, and external specifications — never another codebase, a path inside one or its records (D72).

## Consequences

- Easier: any session finds the decision behind a rule in under a minute and knows whether it is planned, built or corrected; a resumed session (D65) reads the ledger, not a transcript.
- Harder: an ADR costs a verified-facts table, numbered assertions, named tests and alternatives; stamping costs a Note that names commits. That cost is the point.
- Forbidden: a noun-phrase title; a decision without a `Dn`; a `Proposed` record with a delivered landing session and no ledger; editing an old sentence instead of correcting it in place; an in-place block signed with an ADR number; a `Landed: in part` line that names no `Dn`.
- Tests: `tooling/docs-check.test.ts` legs `adr index`, `adr headers`, `adr citations`, `adr landed`, `forbidden words` (B03); until B03 lands, the docs PR's reviewer runs the checklist in `REVIEW.md` §2.6 by hand.

## Alternatives considered

- **Cite an external tracker's tickets in `Implements`.** Rejected: Sumdoor's only register is GitHub issues and the plan's decision table (D6); a second namespace would rot.
- **One living architecture document.** Rejected: loses *why*, and three lanes editing one file conflict daily.
- **Start with a minimal format and adopt this one later.** Rejected: 0001–0009 would need retro-fitting within weeks; the format is known today.
- **Attribute in-place corrections to a new ADR number.** Rejected: a block that corrects a dozen citations would mint a dozen records that decide nothing; the block/session signature is the right agent.

## Open questions

- None. There is no register of records excused from a ledger; if a block legitimately lands none of an ADR's decisions, the `none yet` line says so.
