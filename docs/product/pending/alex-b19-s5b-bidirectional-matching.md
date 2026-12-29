# Pending register rows for `alex/b19-s5b-bidirectional-matching`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S5b) · [#714](https://github.com/comonadhq/sumdoor/pull/714) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-375 | **Calibrate proposals under a Space lock.** Order the last 90 days of decisions by date and ID. Below 20 pairs use 600 and 900. Otherwise choose the floor with the fewest errors from 550 through 850. Prefer the nearest floor on a tie. Move at most 30. Add 300 and clamp to 880 through 950. Record both floors, count and last decision ID in evidence. Reuse the floor on replay. Keep auto-match off. Ledger filters before it ranks up to 30 candidates by similarity and ID. Recheck the pair under lock. Key proposals and confirmations by pair. Add the event for a decline or unmatch. Only the audit row can reverse the current decision. S5b uses five shared files under the DS-97 crossing rule. `services/ledger/transactions.ts` and `trpc/routers/transactions.ts` expose the link and suggestions. `trpc/routers/activities.ts`, `services/notifications/events.ts` and `services/notifications/undo.ts` pass the Ledger functions to Undo. | 2026-12-29 | session B19/S5b | `docs/product/blocks/B19.md`, `packages/inbox/src/calibration.ts`, `apps/api/src/services/inbox/decisions.ts` | B19/S5b |
