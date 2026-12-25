# B08/S2 contract: Valuations, Account kind names and the accounts page

## Domain boundaries

- **Context:** Ledger (`docs/product/glossary.md`, `docs/product/domain/context-map.md`).
- **Criteria:**
  - `[criterion:B08-S2-VALUATION-DOORS]`: `accounts.setValuation` and `accounts.valuations` stand on tRPC, REST, MCP and the CLI. An Account holds one Valuation for each day. While no flow follows the latest Valuation, `current_minor` is its value (`CurrentFollowsLatest`). Two exceptions stand, both after an undo. The undo leaves `current_minor` as it is where a Connection feeds the Account by then, and where the latest Valuation is from before `history_complete_from`. The model omits both, and a service test holds each one. Each committed `setValuation` gives one event to `afterMutation` (`EachWriteIsAudited`). The model omits the event of a restore, and a service test holds it.
  - `[criterion:B08-S2-HISTORY]`: `history_complete_from` moves only earlier (`HistoryMovesEarlierOnly`). The query writes the earlier date, and the trigger `accounts_history_earlier_only` refuses each other move for every role.
  - `[criterion:B08-S2-UNDO]`: `revertValuation` locks the Account and compares the stored Valuation with the `after` of the undo. It refuses to remove the last Valuation when the undo records one on another day (`UndoKeepsAnAnchor`). The model takes only an undo whose `after` still stands. It omits the refusal `undo_stale` of that comparison, and the control `B08-S2-UNDO-STALE` holds it.
  - `[criterion:B08-S2-KINDS]`: `accounts.kinds` names each kind through the read contracts of Access and Platform. The merge of B10/S2 brings those names, their seeds and their gates.
  - `[criterion:B08-S2-TODAY]`: the last day that a Valuation can have is `today()` in the time zone of the User. The merge of T31 brings that clock and its pins.
  - `[criterion:B08-S2-API-IMAGE]`: each package that the API installs in production declares what its modules import at run time. `accounts.kinds` brought `packages/i18n` into that image. The model does not cover an install.
  - `[criterion:B08-S2-PAGE]`: a row of `components/accounts/registry.ts` renders in its own place, and a place with no row renders no element.
