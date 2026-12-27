# B09/S1 contract: transactions_list on four Doors and `/transactions` table

## Domain boundaries

- **Context:** Ledger (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B09-S1-COVERAGE]`: `coverageOf` and `readTransactions` answer `partial` with `reason: "history_shallow"` when a date filter starts before a listed Account's `history_complete_from`. An undated Account in scope also gives `partial`. A query with no date filter never answers `partial` (`NoFilterNeverPartial`).
  - `[criterion:B09-S1-MONEY-STATES]`: every monetary figure leaves every Door as `ready` or `not_available` with its reason, never 0 or JSON null. A `needs_review` row with null `amountMinor` sets `needs_review` on both `amountMinor` and `baseAmountMinor` (`UnknownAmountHidesBaseRate`). A known row with null `baseAmountMinor` sets `missing_rate` (`MissingRateNeverReady`).
  - `[criterion:B09-S1-DOORS]`: `transactions_list` returns identical rows and safe integers across tRPC, REST, MCP and the CLI. Repeated array filters round-trip on REST, and cursor pages repeat or skip no row. Isolation, scope checks, limit bounds, ECB attribution and `parity:doors` all hold.
  - `[criterion:B09-S1-SEED]`: `seed/lanes/a.sql` stays idempotent across two runs. Every seeded Transaction and Split holds a global Category and the Flow type that `deriveFlowType()` gives.
  - `[criterion:B09-S1-SURFACE]`: `/transactions` prefetches `transactions.list`, `categories.list` and `profile.options` inside `HydrateClient`, with 0 browser requests before first scroll. `ListTable` keeps `columns` stable through `ColumnDigitsContext`. A URL with no period sends no date filter. A `partial` answer with 0 rows renders `no_match` under the banner and never `no_data` (`PartialNeverNoData`). The `view`, `name_cell`, `row_signal` and `empty` places, read-only `preview` mode over `PreviewRow`, 390px cards, persona isolation and axe all hold.
