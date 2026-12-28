# Pending register rows for `alex/b16b-s2-email-channel`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B16b | in progress (S2) — [#659](https://github.com/comonadhq/sumdoor/issues/659) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-262 | **Recovery after an email claim.** Clear the combine key on the first claim. Use `scheduled_for` to reserve the leader for one five-minute dispatch interval. A later caller can recover an interrupted attempt under the same delivery ID. Only the current attempt can record its result. Stop after five retries or 23 hours. | 2026-12-28 | session B16b/S2 | `docs/product/blocks/B16b.md`, `apps/api/src/services/notifications/send.ts` | B16b/S2 |
