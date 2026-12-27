# Pending register rows for `alex/s0-451-t43-consumer-dispatch-hook`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-315 | **The Activity registry calls consumers after commit.** Each context calls `registerActivityConsumer` from its lane section in `services/<context>/events.ts` (DS-284). It supplies `{ event, id, kind: "task", payload }` or `{ event, id, kind: "inline", run }`. Both functions receive `{ envelope, event, idempotencyKey }`. The task function selects IDs for one child. The registry waits for that child to finish. For `transaction.posted`, ADR 0005 D4 sets the order of tasks. The order is `ledger.enrich`, `ledger.detect_transfers`, `ledger.detect_duplicates`, `recurring.detect`, `inbox.match`, `analytics.rollup`, then `broadcast`. The registry skips absent steps. Other events use registration order. The key is `<consumerId>:<spaceId>:<digest>` (ADR 0005 D2). The digest is the SHA-256 hex value of `JSON.stringify([event.event, dedupKey])`. The Activity key includes the correlation ID where the event registration requires it. A replay gives the same key to the task or inline handler. The handler must use that key to prevent a second change. A failure stops the remaining steps for that `transaction.posted` event. Independent consumers and other events continue. The dispatcher returns the failure IDs and logs them as `activity_consumer_failed`. The change and audit row stay in the database (DS-281, DS-313). The hook adds no consumer. | 2026-12-27 | session S0 — consumer dispatch (T43) | `apps/api/src/services/notifications/events.ts`, `apps/api/src/services/notifications/registry.ts`, `docs/product/domain/events.md` §1 | T43 (#451) |
