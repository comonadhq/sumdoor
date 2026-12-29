# Pending register rows for `alex/b19-s1-inbox-schema`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S1) — [#696](https://github.com/comonadhq/sumdoor/pull/696) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-369 | **The first path identifies an Inbox item in its Space.** Several files can share a message. A retry preserves the original and each decision. Ledger owns `17_attachments_inbox.sql`, `queries/attachments.ts`, `services/ledger/write-contracts.ts` and `services/ledger/transaction-attachments.ts`. Ledger reads the original through `services/inbox/read-contracts.ts`. The binding supplies Ledger’s link and unlink functions to Inbox. A linked file has no Undo on `transaction.updated`. Unmatch preserves the file. The Inbox and Attachment triggers request only keys from `private.broadcast_space_change()`. | 2026-12-29 | session B19/S1 | `docs/product/blocks/B19.md`, `docs/product/domain/context-map.md` | B19/S1 |
