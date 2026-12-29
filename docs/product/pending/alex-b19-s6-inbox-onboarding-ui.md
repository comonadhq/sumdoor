# Pending register rows for `alex/b19-s6-inbox-onboarding-ui`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S6) · [#716](https://github.com/comonadhq/sumdoor/pull/716) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-376 | **Use the same document facts on each Door.** Only an email in the Space completes the Inbox step. Require both write Scopes for creation. Return the Transaction after the link. Keep only the time in the rotation payload. Under DS-97, `services/access/onboarding.ts` reads `hasEmailedItem`. Inbox reads `currentInboxAddress` from Access. The router supplies the Access writer `rotateInboxAddress` and the Ledger writers `createTransactionFromInbox`, `linkInboxAttachment` and `unlinkInboxAttachment`. Ledger shares `services/ledger/read-contracts.ts`, `services/ledger/write-contracts.ts` and `services/ledger/transactions.ts` for the link, creation and fresh detail. | 2026-12-29 | session B19/S6 | `docs/product/blocks/B19.md`, `apps/api/src/trpc/routers/inbox.ts`, `tooling/boundaries.test.ts` | B19/S6 |
