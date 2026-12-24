# Pending register rows — `alex/b12-s2-fx-snapshot-service`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B12 | in progress (S2) — [#574](https://github.com/comonadhq/sumdoor/pull/574) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-44 | **B12/S2 neither registers nor emits `fx.rates_loaded`.** It closes B12 Open question 35 by its second case. The registry of B07/S3 refuses an event that names no Activity, and `emit()` refuses an envelope with no Space. The Block of the first consumer in another context registers the event and emits it first. Until then `fx.daily` starts `ledger.retry_snapshots` itself, once after a run that committed at least one rate, also when that run fails at the end. | 2026-12-24 | session B12/S2 | `docs/product/domain/events.md` §1, §2.4; `apps/api/src/services/fx/jobs/daily.ts` | B12/S2 |
| DS-45 | **The explicit job context gives the correlation id of its run.** The key of a task that a run starts ends in that id (DS-161), and no body could read it. The change adds `correlationId` to `ExplicitJobContext` in `apps/api/src/services/jobs/context.ts` and to its Trigger builder in `apps/jobs/src/trigger-context.ts`. These two files belong to the Spine, so this is a crossing. | 2026-12-24 | session B12/S2 | `apps/api/src/services/jobs/context.ts`; `apps/jobs/src/trigger-context.ts` | B12/S2 |
| DS-46 | **`services/emission.ts` is the one way to `emit()`, and it belongs to no context.** The rule `cross-context-via-contracts-only` of B07/S8 did not know that file of T27, because the two came from different branches. Each context can import that module. The module can load only the `events.ts` of a context, so it opens no other way between two contexts. | 2026-12-24 | session B12/S2 | `tooling/boundaries.test.ts` | B12/S2 |
| DS-47 | **The retry fills the visible rows only, and each filled row leaves one audit Activity.** `updateTransactions` refuses a merged, a superseded and a removed row, so a hidden row with no snapshot keeps none. When such a row is visible again, the next retry fills it. The insert path has no such limit, because `snapshotBaseOfRows` reads no hiding column. Each write emits the `transaction.updated` that `updateTransactions` returns, as `system` through the `job` Door, because a new Base-currency figure changes the reports that read it. | 2026-12-24 | session B12/S2 | `packages/db/src/queries/fx_snapshots.ts`; `apps/api/src/services/ledger/jobs/retry-snapshots-space.ts` | B12/S2 |
| DS-48 | **A refund takes the rate of its purchase only in the currency of that purchase.** The reuse input of `snapshotBase` names the currency of the purchase beside its `base_currency`, `fx_rate` and `fx_rate_date`. The rate converts from that currency, so a refund in another currency is refused with an error and gets no wrong amount. | 2026-12-24 | session B12/S2 | `packages/ledger/src/fx/snapshot.ts` | B12/S2, B14/S4 |
