# B07/S8 contract: invariant suite, ledger seed and cross-context boundary rule

## Domain boundaries

- **Context:** Ledger (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B07-S8-INVARIANT-SUITE]`: the six files of `packages/db/__tests__/invariants/` run I1, I4, I5, I7, I12 and I14 across the query functions of B07/S5, B07/S6 and B07/S7, as Contracts › Invariant tests of `docs/product/blocks/B07.md` gives each one.
  - `[criterion:B07-S8-LEDGER-SEED]`: `packages/supabase/supabase/seed/lanes/a.sql` inserts rows with fixed ids and keeps a row that exists, so a second run changes no row (`ReplayKeepsStoredRows`). `ledger_seed.test.sql` holds its rows and proves that each persona reads its own rows and none of the other persona.
  - `[criterion:B07-S8-CROSS-CONTEXT]`: `tooling/boundaries.test.ts` switches on `cross-context-via-contracts-only`. An import between two contexts is admitted only when its target is `read-contracts.ts` or `events.ts` (`CrossingsAreContracts`). From a directory with a context, an import by `@sumdoor/api/` that names no service directory is a breach, because it hides its context. The model holds its target as `unmapped`. The rule is green on `apps/api/src/services` and red on a planted import of `services/notifications/registry.ts` from `services/ledger` (`BreachesAreReported`).
