# Pending register rows · `alex/b21-s8-canonical-replay`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S8) · [#786](https://github.com/comonadhq/sumdoor/pull/786) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-271 | **Follow the full chain before a change.** B16 supplies the current set of local Transaction IDs without stable Salt Edge pending IDs. B17 passes the set and the fetch date to `replayPending` in the Account transaction. I4 tests cover a payment that posts two days later, expiry after day seven, edits, removal, cycles and Space isolation. A missing row with edits returns `pending_expired` for recovery. Only an owner-confirmed merge of two Salt Edge rows can pass `eligibleForSaltEdgeDuplicate`. B16 and B17 own the live write in W5 (DZ-99). With `UPDATE` on `public.transfers`, `sumdoor_jobs` and `sumdoor_service` can detach Transfer fees. Only `authenticated` has `DELETE` on that table (`15_transfers.sql:82`, `[control:B14-GRANTS]`). In W5, B17 must provide an authorised unlink path or a grant migration before background sync jobs unlink expired or removed Transfer legs. | 2026-12-30 | session B21/S8 | `packages/db/__tests__/invariants/I4_provider_identity.test.ts`, ADR 0014 §D4 and §D7, [#786](https://github.com/comonadhq/sumdoor/pull/786) | B21/S8 |
