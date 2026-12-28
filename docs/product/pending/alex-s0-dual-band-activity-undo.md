# Pending register rows — `alex/s0-dual-band-activity-undo`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-403 | **Only the audit Activity can carry an inverse.** An event with an Undo handler must declare exactly one audit spec. Each Activity type has at most one handler. The event and audit type must match the handler before any write. Every notice has `undo: null`, even when both bands share a type. The Door accepts only audit IDs in the caller's Space. The receipt still permits one successful Undo per audit ID (DS-174, DS-232). | 2026-12-28 | spine S0 | `docs/product/blocks/B19.md` §Events and jobs, `apps/api/src/services/notifications/registry.ts`, `apps/api/src/services/notifications/events.ts`, `apps/api/src/services/notifications/undo.ts`, `packages/db/src/queries/activity-undo.ts` | S0 for B19/S5b (#445) |
