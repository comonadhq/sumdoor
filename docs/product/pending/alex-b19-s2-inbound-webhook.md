# Pending register rows for `alex/b19-s2-inbound-webhook`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S2) — [#702](https://github.com/comonadhq/sumdoor/pull/702) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-370 | **Fly verifies at most 256 KiB of callback metadata within 300 seconds of the signed time.** During rotation, set `RESEND_WEBHOOK_SECRET` to the new and previous Svix secrets, separated by a comma. Remove the previous secret after the window. The route supplies the Access read and the Connections writer. Only the current Inbox address routes mail. An exact address or `@domain` block keeps only the callback. S3 checks the address and sender again before fetch. | 2026-12-29 | session B19/S2 | `docs/product/blocks/B19.md`, `docs/DEPLOYMENT.md` §6 | B19/S2 |
