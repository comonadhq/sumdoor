# Pending register rows · `alex/b20-s4-detection-reminders`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B20 | in progress (S4) · [#787](https://github.com/comonadhq/sumdoor/pull/787) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-332 | Detection defaults to suggestions. Automatic detection also admits mature series. Turning detection off stops new detections. Confirmed bills, invoices, manual bills and scheduled payments keep their reminders. The hourly job checks each Space at the start of its local day for payments due in three days. One email covers bills and invoices due together. Recheck every occurrence before sending and omit an empty group. | 2026-12-30 | session B20/S4 | `docs/product/domain/events.md` §2.6 and `apps/api/src/services/recurring/jobs/index.ts` | B20/S4 |
