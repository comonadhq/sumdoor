# 0026 — Proof adoption preserves review state and requires current evidence

- **Status:** Proposed · lands W0 spine
- **Date:** 2026-11-03
- **Deciders:** Alex (owner)
- **Implements:** D52, D65, DZ-92
- **Amends:** 0025 — candidate evidence ownership within the existing tooling paths
- **Builds on:** 0010, 0025
- **Context:** — (programme-wide)

## Context

**What:** bind proof adoption to the actual review procedure.
**Why:** an incomplete review cannot become clean through a configuration update.
**How:** preserve review history and require current proof before a fresh review run.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| ADR metadata uses bold list fields and `### Dn` headings with a long dash | ADR 0010 D2, ADR 0010 D3 | The checker must read the effective record format without changing acceptance |
| Managed review settings come from their source | ADR 0025 D1 | Generation must preserve committed source provenance |
| A non-clean review stop blocks merging | `REVIEW.md` §6 | Proof adoption grants no clean stop |
| B03 has five Sessions | `docs/product/blocks/B03.md` | Adoption preserves every Session boundary |

## Decisions

### D1 — Adoption evidence permits only a fresh review run

Implements D52 and D65.
The proposed `adoptionDecision` contract returns `blocked` when any prerequisite is missing.
It returns `fresh_run_allowed` only for current, complete evidence and matching nonempty preservation inventories.
This output grants neither installation nor merge authority.
The caller must authenticate each external gate result before constructing `AdoptionEvidence`.
The function does not run gates or authenticate their reports.

#### Formal claim

`formal/adoption/Adoption.tla` models preparation, separate owner grant, source commit, generated installation, independent checks, drift, and fresh review admission.
`formal/adoption/Adoption.cfg` checks `TypeOK`, `Admission`, `HistoryPreserved`, and `InstallationAuthorized`.
Admission requires every prerequisite and unchanged evidence identities.
Owned actions preserve the ledger's 17 historical findings.
The ledger integer represents preserved history as one artifact, not each finding's semantics.
Preservation snapshots separately compare the actual full ledger bytes.

The model has ten Boolean variables and one ledger value bounded to `{0,17}`.
The value 0 exists to expose an erroneous reset.
One candidate and one installation transition bound this proof.
All checks may remain incomplete forever.
No fairness or eventual completion claim applies.
The idle action permits safe pauses.
`Drift` and `DetectDamage` prevent later admission when inputs or preservation checks fail.
No transition runs a merge or changes production data.

#### Category composition

`adoptionDecision` is a pure typed arrow from `AdoptionEvidence` to `AdoptionDecision`.
It has no I/O effects and compares values by structural equality.
The input fixes the observable candidate, digest, prerequisites, and protected inventory.
The output fixes admission or all blocking reasons in deterministic order.
No custom composition, combine operator, functor, or monadic carrier exists.
Ordinary function application suffices for this single arrow.
The eight law entries in `.astack/proof.json` record those applicability limits.
`tooling/proof-adoption.test.ts` is its typed witness in the normal tooling compiler scope.

#### Implementation correspondence

The six prerequisite fields correspond to `Grant`, `CommitSource`, `Apply`, `CheckPins`, `CheckProof`, and `CheckGates`.
Candidate and input comparisons correspond to `Drift`.
The inventory comparison corresponds to `DetectDamage`.
The decision corresponds to `StartFresh`.
`formal/adoption/spec-drift.json` links the independently marked criteria and controls.
The bounded model does not establish the truth of supplied gate flags.
Actual profile generation, exact-head CI, and preserved-byte comparisons remain separate required checks.

#### Verification

[criterion:ADOPT-admission] Refuse admission unless all independent prerequisites pass.
[criterion:ADOPT-current] Refuse evidence for a changed candidate or input digest.
[criterion:ADOPT-preserve] Refuse changed bytes, missing files, added files, or empty preservation inventories.

Run the three controls in `tooling/proof-adoption.test.ts`.
The named negative model removes the proof guard from `StartFresh` and must violate `Admission`.
Run the unchanged positive model again with matching state counts.
The implementation removal control omits the proof prerequisite and must fail `adoption-admission` before restoration.
The owner approved the installation transition. Current proof and every merge check remain mandatory.
No saved model output replaces a current candidate check.

### D2 — Each candidate owns its evidence while generated settings retain their source

Implements DZ-92.
The candidate owns `.astack/proof.json`, its model, configuration, control matrix, and typed evidence.
It replaces that evidence when its changed contract or immutable base changes.
The generated review profile and `.astack/actions/proof/action.yml` retain committed source provenance.
The action source remains with the review settings source, outside the product repository.
This is the narrow ownership amendment to ADR 0025 D1.
The existing five tooling paths and naming limits remain unchanged.
The owner approved the installation transition on 2026-11-03.
That approval does not make an earlier incomplete review clean or remove any merge condition.

## Consequences

- Easier: a root can inspect the exact adoption contract and preservation boundary.
- Harder: metadata compatibility and the separately authorised installation must finish before adoption can complete.
- Forbidden: ledger resets, false accepted stamps, CI-pin bypasses, or a clean-stop claim from preparation alone.
- Migrations: none.
- Tests that prove it: the three named controls in `tooling/proof-adoption.test.ts`.

## Alternatives considered

- Accept old exact-head CI as current proof. Rejected because it predates the adoption inputs.
- Stamp this proposed record Accepted to satisfy a parser. Rejected because ADR 0010 D4 defines acceptance by built decisions.
- Rewrite earlier decisions or weaken their checkers. Rejected because this preparation has no such authority.
