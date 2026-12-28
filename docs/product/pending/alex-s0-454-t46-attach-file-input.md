# Pending register rows for `alex/s0-454-t46-attach-file-input`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-316 | **`transactions_attach` requires either `file` or `uploadPath` (DS-173).** If the caller sends both or neither, the API returns 400 `BAD_REQUEST`. A caller without a Supabase session can send `file` as standard base64. The API rejects more than 13,981,016 characters before it decodes the file. It uses the padding to reject more than 10 MiB even at that length. Both forms require `transactions.write` and a visible Transaction in the same Space. Both use the type, size, dimensions and metadata rules of DS-231. The API writes the file to `{space_id}/attachments/{attachment_id}.{ext}` in the Vault. It inserts the row under RLS and deletes the object if the insert fails. Only `uploadPath` reads and removes an upload. After commit, both emit `transaction.updated` with an audit Activity whose `undo` names `transactions_detach`. B18/S5 reuses the two input forms for `merchants_override`. | 2026-12-28 | session S0 — T46 (#454) | `apps/api/src/services/ledger/transaction-attachments.ts`, `blocks/B18.md` | T46, B18/S5 |
