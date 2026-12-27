# Pending register rows for `alex/s0-578-job-audit-durability`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-313 | **A background job commits its audit Activities in the same transaction as its changes.** This amends DS-87 and DS-282 for job audit rows only. A retry can find no work and skip the event that would write a missing audit row. The runner now calls `emit()` before commit. If an audit insert fails, the transaction rolls back and the job can retry the change. If the worker loses the commit reply, the audit row already exists. The index `activities_audit_dedup_idx` prevents a second row for the same Space, type, key and correlation id. The runner writes `notify` rows after commit in a separate transaction. A failed notice leaves the audit row intact. A retry can record the event again to deliver the notice. Interactive Doors still write both bands after commit (ADR 0006 D6, DS-281). | 2026-12-27 | session S0 — job audit durability (#578) | `apps/api/src/services/jobs/context.ts`; `apps/api/src/services/emission.ts`; `apps/api/src/services/notifications/events.ts`; `docs/product/domain/events.md` | S0 (#578) |
