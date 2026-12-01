# Sumdoor adoption contract

The spine owns the `AdoptionEvidence` aggregate and the pure `adoptionDecision` arrow.
The glossary defines its four terms under `Programme adoption`.
ADR 0010 D6 governs preservation. ADR 0026 remains Proposed and records the narrow candidate-evidence ownership amendment to ADR 0025.
Earlier decisions keep their acceptance and provenance.

Input is authenticated candidate evidence with complete before and after preservation inventories.
Output is `blocked` with ordered reasons or `fresh_run_allowed`.
The function performs no I/O and introduces no runtime abstraction layer.
It is a typed decision witness for the proposed operating procedure.
It is not connected to the existing review launcher yet.
No custom composition operation or algebraic law is claimed for this single arrow.
The normal tooling typecheck compiles it and its controls.

The model maps owner grant, committed source, generated profile, CI-pin approval, current proof, and existing gates to independent prerequisites.
Drift abstracts any candidate or proof-input mismatch.
Damage abstracts any complete-inventory preservation mismatch.
The model's ledger constant 17 represents retained review state.
The raw byte comparisons must also preserve every finding body, recurrence record, run record, and fixed growth baseline.

Every scope row in `proof.json` connects a changed path to admission or preservation.
The B03 correction supplies the procedure disposition.
The glossary and context map supply domain ownership.
The ADR and index preserve decision identity and proposed status.
The implementation and controls witness the predicate.
The manifest, matrix, model, config, and this contract bind its evidence and limits.
No unrelated prior tests provide a substitute control.

The model bounds one candidate and one transition with ten Boolean fields and a ledger in `{0,17}`.
It checks safety with no fairness assumptions.
Its negative control removes the proof prerequisite from `StartFresh`.
A second control removes the implementation's proof prerequisite.
Both must fail before unchanged positives pass again.
No model result authenticates external flags or proves real file preservation.
The owner approved the separate installation transition recorded by DZ-92.
This candidate includes the generated proof action, mandatory CI execution, and matching nonoptional review gate.
Current proof, every existing gate, fresh CI, and both bounded review iterations remain mandatory.
The earlier CI-pin refusal and incomplete review records remain visible.
The installation grant does not make an earlier stop clean.
Root retains independent Shipping, readiness, and all merges.
PR #296 can resume only after this prerequisite lands and its current candidate proof passes.
