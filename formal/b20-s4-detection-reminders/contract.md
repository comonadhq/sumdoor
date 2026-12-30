# B20/S4 Detection and reminders

- [criterion:B20-ADMISSION] A confirmed series needs no payment history. An unconfirmed series needs automatic detection, maturity and at least three canonical payments for a due or missed essential bill reminder. A suggestion stays silent. A muted, dismissed or tombstoned series cannot supply a reminder. Turning detection off stops detection. Confirmed series, invoices, manual bills, card due dates and loan payments keep their reminders.
- [criterion:B20-ORDER] A posted source identifies one Space and one Transaction, Import or sync run. Run detection after duplicate detection and before Inbox matching. Rollback drops pending jobs. The hourly fan-out passes only Space IDs. Jobs share the database concurrency bound.
- [criterion:B20-TIMING] Add three calendar days to the Space date. Backfill records evidence without sending notices. Preserve an edited date when the members and calendar rule stay the same. A change to the Category cadence hint updates the date. A date edit alone cannot block a tombstone. A muted series records no missed payment, tombstone or resumption and emits no tombstone Activity.
- [criterion:B20-CURRENT] Combine bill and invoice deliveries by Space, channel and date. Wait ten minutes and respect quiet hours. A repeated occurrence creates no second notice. At release, discard stale occurrences even if the first one is stale. Send one email for the remainder and none for an empty group. Retries use the same delivery ID, notice order, body and unsubscribe headers as the first attempt.
- [criterion:B20-ISOLATION] Only the assigned Space contributes facts. A second User cannot read the first User's notices or write their settings.

The finite model follows one posted source and one due date. It covers two ownership cases, three detection modes, five series states and both confirmation choices. Cases include zero, two or three canonical payments, live or historical input and two to four local days until payment.

A cancellation removes a payment from the current facts. Only changes before the first attempt affect the email. The invoice represents any payment independent of a series. The two sources can leave the group in either order.

The tests cover real SQL roles, transaction commit and rollback, the clock change, delivery grouping, expiry, the rendered email and the provider key. The tests compare the request bytes and delivery ID. The model verifies the same selection on retry. It makes no claim about provider availability or eventual delivery.
