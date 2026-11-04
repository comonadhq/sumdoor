# Nech proof-pin transition contract

ADR 0010 D4 ratifies engineering proposals when their documentation reaches main.
ADR 0026 D2 reached the fixed base and governs this candidate evidence and generated settings.
ADR 0026 D1 defines the preserved admission controls. ADR 0025 D1 and D4 govern generation and the bounded review settings.
Their Proposed statuses remain unchanged. ADR 0010 remains Accepted.
All complete authority records remain byte-identical at integration, base, and candidate.
The current proof manifest explicitly records this ratification and this separate proof record.

### Formal claim

The selected procedure generates the managed artifacts, copies the committed action, verifies their provenance, and permits only a fresh review after independent checks.
Source identity is `e1aba42105434f60af302fa95270c48e1345c06a`.
Producer identity is `062b23edc91157730e7f368e1a6e57b320d0fef2`.
The executable digest is `b6b81b90f4ecc3b264c4395d441b4f11275ee1960a9dbcf1ff3c0793ba351b5e`.
The action digest is `8591df415257d846345ae2e952469bca637535b6440f4424bc2bfcda3e2d8167`.
The profile digest is `002e68ff8111132fd0bd9628d715954bc50a10a0f61c78a4f135605c0cad49d9`.

`formal/adoption/Adoption.tla` and `formal/adoption/Adoption.cfg` model this procedure through the preservation relation below.
The invariants are `TypeOK`, `Admission`, `HistoryPreserved`, and `InstallationAuthorized`.
The model bounds one candidate, one installation, ten Booleans, and a representative ledger value in `{0,17}`.
It assumes truthful external checks and has no fairness or eventual-success claim.
`formal/adoption/spec-drift.json` links the unchanged admission, currency of evidence, and preservation criteria to their implementation controls.
The finite model proves prerequisite safety. It does not authenticate source commits, digests, downloaded bytes, or CI outcomes.

### Category composition

`adoptionDecision` maps authenticated `AdoptionEvidence` to `AdoptionDecision` without I/O.
It compares candidate identity, input digest, prerequisites, and complete nonempty preservation inventories.
Structural equality fixes the ordered refusal reasons.
`tooling/proof-adoption.test.ts` is the existing typed witness in the normal tooling compiler scope.
This candidate preserves that function and its controls byte for byte.
No wrapper, new composition operator, functor, or monad is introduced.
The eight law entries remain inapplicable to this single pure arrow.
Generation, download, filesystem writes, and review execution are external effects, outside the pure arrow.

### Implementation correspondence

The preservation relation maps verified operating facts into the unchanged witness.
`Prepare` selects the fixed base and records protected bytes before generation.
`Grant` represents the owner's explicit transition approval.
`CommitSource` requires both clean committed source identities above.
`Apply` represents exact generator output and the byte-identical committed action.
The profile and all thirteen managed generator outputs remain byte-identical to the fixed base.
Only the action's download identity and checksum change among generated artifacts.
`CheckPins` represents the actual CI-parity and pin-guard results, never a saved claim of success.
`CheckProof` represents a current positive, named negative, and restored model run on the candidate.
`CheckGates` represents the separate profile and document gates with pinned tools and fresh frozen installs.
`Drift` corresponds to a changed candidate or proof-input digest.
`DetectDamage` corresponds to any mismatch in a complete protected inventory.
`StartFresh` corresponds to the same conjunctive predicate in `adoptionDecision`.

The action scope row preserves the admission rule while changing the selected executable bytes.
The manifest scope row binds current evidence to the fixed base and unchanged governing authority.
This record's scope row states that preservation relation and its limits.
The protected inventory includes all other tracked regular files, including every ADR, model, control, configuration, and product file.
Separate snapshots preserve existing review ledgers, fixed growth records, worktree identities, and non-default containers.
The ledger value 17 abstracts retained history as an artifact. It does not count findings for this candidate or model their bodies.
The witness is an operating decision control. It is not connected to the review launcher.

### Verification

Run the three controls in `tooling/proof-adoption.test.ts` separately from model checking.
Remove the proof prerequisite from the implementation in an owned temporary fixture.
The admission control must fail before restoration passes.
The named model mutation removes the proof guard from `StartFresh` and must violate `Admission`.
The restored positive must return matching state counts.

Compare all generated artifacts with the committed writer and producer outputs.
Check applicable writer path refusals and complete CI parity with the producer configuration bound to this worktree in memory.
Execute the committed download preparation and its tampered-checksum control.
The correct bytes must publish one executable path. A mismatch must publish none.
These checks establish the actual pin facts separately from the model and unchanged predicate tests.
No test merely restates a pin constant.

Run all profile gates and the document gate with Bun 1.4.2 and Supabase 2.117.0.
Check actual database identity, use, and recorded configuration before each declared database action.
Preserve earlier histories and non-default resources.
Keep exact outputs outside tracked files for independent verification.
Current local checks do not prove hosted CI, a clean review stop, readiness, Shipping, or merge authority.
Root retains independent Shipping and every merge.
