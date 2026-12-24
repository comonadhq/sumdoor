# B08/S1 contract: Account and Wallet Doors, their audit rows and the emission module

## Domain boundaries

- **Context:** Ledger (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B08-S1-ACCOUNT-DOORS]`: `accounts.list`, `accounts.get`, `accounts.createManual`, `accounts.update`, `wallets.list` and `wallets.upsert` stand on tRPC, REST, MCP and the CLI, as Contracts › Account and Wallet Doors of `docs/product/blocks/B08.md` gives each one. `changeAccount` locks the Account, reads whether a row names it and writes in the same transaction. So no row can land between the test and the write, and the classification of an Account that has rows never changes (`RowsFixClassification`). Each inverse operation locks its row and compares the `after` of the undo with it. When a value moved, it answers `undo_stale` and writes nothing (DS-174).
  - `[criterion:B08-S1-AUDIT]`: each committed change gives its events to `afterMutation`, and a change that rolls back gives none (`EachCommitIsAudited`).
  - `[criterion:B08-S1-EMISSION-MODULE]`: `tooling/boundaries.test.ts` lets each context import `services/emission.ts`. That module imports only the `events.ts` of a mapped context (`EmissionReadsEventsOnly`). The rule refuses `services/jobs` and each module outside `services` there. Every other rule of `cross-context-via-contracts-only` stays as B07/S8 wrote it.
