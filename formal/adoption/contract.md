# Nech adoption contract

The spine owns the `AdoptionEvidence` aggregate and the pure `adoptionDecision` arrow.
The glossary defines its four terms under `Programme adoption`.
ADR 0026 governs this proposal while ADR 0010 and ADR 0025 remain unchanged.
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
No full-gate or database execution is authorised in this preparation.

The complete installation and CI proposal lives outside tracked trees until its owner gate resolves.
It must add unfiltered proof execution and the matching nonoptional generated profile gate.
The live profile, existing CI, and shared source stay unchanged during this preparation.
The CI-pin and ADR-format stops remain visible.
Root must resolve those prerequisites before any fresh two-iteration PR #296 run.
