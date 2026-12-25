# B08/S4 contract: net worth now, its Door and its two surfaces

## Domain boundaries

- **Context:** Insights, over the read contracts of Ledger and Access (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B08-S4-FIGURE]`: net worth now adds the balance of each enabled asset Account and subtracts that of each enabled liability Account. Each balance converts once, at the latest rate on or before the day, and rounds half to even. An Account with no balance or no rate is not in the total (`MissingIsNeverCounted`). It never converts 1:1 (I10). The model holds no amount, and the named tests hold the figures.
  - `[criterion:B08-S4-STATES]`: a Space with no enabled Account answers `empty`. A Space with no figure in the Base currency answers `not_available`, with no total (`NoTotalOfAnEmptySum`). An answer is `ready` only when each enabled Account has a balance, a rate and a complete history over the range (`ReadyHidesNothing`). Each other answer gives its first reason and counts each cause (`ReasonStandsWithItsState`). The model omits a Space with no Base currency, and a service test holds it.
  - `[criterion:B08-S4-DOORS]`: `reports.netWorth` answers one JSON on tRPC, REST, MCP and the CLI. Another User reads nothing of the Space, and a key with no `reports.read` Scope gets 403.
  - `[criterion:B08-S4-CONTRACTS]`: `services/insights` reads Ledger and Access through their `read-contracts.ts` only (`InsightsReadsContractsOnly`). The rate read stays in Ledger.
  - `[criterion:B08-S4-SURFACES]`: `/accounts` and the Home Widget show the answer of the Door. A banner names what is missing. The hatch covers the axis before the earliest start of a complete history. A row in the `header` place replaces the figure of `/accounts`.
