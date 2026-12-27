# S0 — Affected-only test selection on pull requests with fail-safe guards

- [criterion:CI-AFFECTED-FULL] `merge_group`, `push` to `main`, and changes matching `tooling/ci/full-run-inputs.json` always run the full test suite.
- [criterion:CI-AFFECTED-GRAPH] `pull_request` diffs select reachable tests through the static relative and workspace import graph and skip DB jobs when no DB test is affected.
- [criterion:CI-AFFECTED-GUARD] Any changed source file that selects zero tests fails closed in `selectAffectedTests` and turns CI red.
- [criterion:CI-AFFECTED-SIDE-EFFECT] A bare side-effect import is an edge of the import graph, so a change to the imported file selects each test that reaches the importer.
