# Pending register rows for `alex/b09-s6-cmdk-search-undo`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B09 | in progress (S6) [#654](https://github.com/comonadhq/sumdoor/pull/654) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-232 | **Global search and undo.** Each list in `search_global` has a default `limit` of 5 and a maximum of 20. Only callers with `accounts.read` see Accounts. For `activities.undo`, the caller needs `notifications.write`, the Scope of the original change and a Confirm token. The Door reserves one receipt per Space and Activity. The handler checks the current values and locks. The inverse and the receipt commit together before the audit events. T36 (#307) owns the W1 waiting list for Accounts, Wallets, Valuations, posted Transactions and Categories. | 2026-12-28 | session B09/S6 | `apps/api/src/services/ledger/search.ts`, `apps/api/src/services/notifications/undo.ts`, `apps/api/src/services/notifications/events.ts` | B09/S6, T36 |
