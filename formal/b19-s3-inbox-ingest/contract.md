# Ingest preserves the first original

B19/S3 (#441) implements DS-371. ADR 0010 D4 covers this record.

- [criterion:INGEST-INPUT] Only a committed callback for a current address and an allowed sender permits a fetch. Only IDs reach the job. Fly checks the location, size and type before it accepts bytes.
- [criterion:INGEST-IDENTITY] A Space keeps one original per set of checked bytes. The file precedes the row. Cleanup must preserve a committed file. Only verified mail can add provenance. Each document gets its own event key.
- [criterion:INGEST-ACCESS] Only an owner with the required Scope can upload or read an Inbox item. A read never discloses a foreign row. All four Doors agree on the result.

The model uses two documents in one Space. The first can arrive by upload or email. The second shares the email.
The model also tries a blocked delivery and an invalid file. Checks select eligible attempts.
Retry can follow a failure after storage. Cleanup can race a commit for the same bytes.
A change of source preserves first arrival and work. A repeat adds no event.
The negative run deletes an object after another attempt commits its row. This violates `Durable`.

The model treats the checked path as the identity. It represents the row and audit intent as one step.
The tests check bytes, timing, roles, the database lock, Storage operations and delivery on each Door.
T5 and R5 still require live measurements. All test data is synthetic.
