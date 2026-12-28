# Pending register rows for `alex/s0-307-t36-w1-undo-handlers`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-317 | **Undo for the seven W1 Activity types.** The waiting list `WAITING_FOR_UNDO` is empty. Each handler checks the original Scope and the current row before confirmation. `accounts.write` covers `account_updated`, `wallet_updated` and `valuation_anchored`. The changed fields must match. The previous Wallet must exist. The Account must permit the change. The Valuation must match on its date. Removal must preserve any other anchor that the original change required. DS-208 records removal through `activity.undone` alone. `transactions.write` covers `transactions_posted`. Removal requires an unchanged manual Transaction without Splits, Tags or Attachments. Valuation changes, Transaction removal and Account activation refresh balances after commit. `categories.write` covers `category_created`, `category_updated` and `category_deleted`. Removal requires an unchanged Category without references. An update requires matching fields. A restore requires a valid parent and an available sibling name. The deleted id must be free. New Category and Transaction creation records include `afterDigest` in `undo`. Earlier records use the audit history and the available row values. | 2026-12-28 | spine T36 | `apps/api/src/services/ledger/events.ts`, `apps/api/src/services/enrichment/events.ts`, `apps/api/src/services/notifications/events.ts` | T36 (#307) |
