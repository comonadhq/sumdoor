# S0 (T27) contract: the emission hub in the cross-context boundary rule

## Domain boundaries

- **Context:** Notifications & Audit owns `emit()`. `docs/product/domain/context-map.md` §5 governs the import rule.
- **Decision:** DS-284 in `docs/product/pending/alex-s0-t27-wire-emit.md`.

## Criteria

`[criterion:T27-EMISSION-HUB]`: `judgeServiceImport` in `tooling/boundaries.test.ts` judges each import by `services/emission.ts`.

- It admits only a relative import of the `events.ts` of a mapped context (`HubImportsOnlyEvents`).
- It reports each other import by that file as a breach (`BreachesAreReported`).
- It judges that file before the branches that admit `services/jobs` or a file outside `services`.
- It admits an import of `services/emission.ts` by a mapped context.
- An import between two contexts still needs `read-contracts.ts` or `events.ts` (`CrossingsAreContracts`).

`[criterion:T27-EVENT-WIRING]`: `services/emission.ts` loads the event registrations of the contexts.
A Door and a job run write their Activity rows only after their own transaction commits (DS-281, DS-282).
The normal tests prove this criterion, and the model does not hold it.
