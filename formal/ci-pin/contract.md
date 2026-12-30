# Sumdoor proof-pin transition contract

ADR 0010 D4 ratifies engineering proposals when their documentation reaches main.
ADR 0026 D2 reached the fixed base and governs this candidate evidence and generated settings.
ADR 0026 D1 defines the preserved admission controls. ADR 0025 D1 and D4 govern generation and the bounded review settings.
Their Proposed statuses remain unchanged. ADR 0010 remains Accepted.
All complete authority records remain byte-identical at integration, base, and candidate.
The current proof manifest explicitly records this ratification and this separate proof record.

Note 2026-12-30: this record describes the transition of 2026-11-04. The pin moved again, and `formal/s0-ci-noise/contract.md` holds the reason.

### Formal claim

The selected procedure compares generated settings, preserves selected older components, copies the committed action, and permits only a fresh review after independent checks.
Source identity is `0c930d74772578d7a449a35186f3309f7911a8a8`.
Producer identity is `8ce81c10930ab68db00a39a36d2336e32e0dcb76`.
The executable digest is `2db25f35022f8504fd23d4c491c86c61fdcd2135671c0d1e129c2837b34d79b4`.
The action digest is `7c2fc753c0b1e00aeaf96593a4fa4c46a34c821d4cc09589cc1ba232eeefacd9`.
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
`Apply` represents the selected component update and the byte-identical committed action.
Twelve current generator outputs match the retained consumer bytes, including the frozen profile.
The thirteenth comparison output is the fallback, which this transition deliberately retains from an older committed source.
The retained `.astack/pr-review-hardening/FALLBACK.md` matches the committed template at `e1aba42105434f60af302fa95270c48e1345c06a`.
Its digest is `24cd45748bf33f201c137a9601ab3dc7b78dd6baceed327de41704d0faf57528`.
The deferred replacement digest is `55043f55539e2ef02af202ddb5abe0a716f8704d06353a58a22a4228862fb301`.
All thirteen retained settings artifacts remain byte-identical to the fixed base.
This selection is not a complete managed refresh. Root owns the fallback replacement in a later non-CI tooling Session.
The current installed plugin supplies the permitted metadata transition mode. The retained fallback cannot establish that support.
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

Compare the twelve selected settings artifacts with current committed output.
Compare the retained fallback with its actual older committed template.
Compare the action with the current committed producer bytes.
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
