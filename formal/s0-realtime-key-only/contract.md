# Private Space broadcasts

- `[criterion:RT-VALIDATE]` Reject unknown modes and extra arguments with `22023`. Require an ID column for key delivery. Report a missing column with `42703`. Send no message on failure.
- `[criterion:RT-PAYLOAD]` Send only the applicable old and new IDs for Attachments and for triggers with the second argument `'id'`. Skip global rows and erased Spaces. Keep the Space name and redact the Inbox slug for ordinary Space updates.
- `[criterion:RT-SOURCE]` Only `09_realtime.sql` declares the trigger function. Compare the latest replacement and comment with that declaration. Require the public revoke.

The model distinguishes old and new IDs. Empty sets represent absent row images.
The database tests check the private topic, the operation, the message UUID and the complete JSON payload.
The negative run lets an unknown mode reach the send step.
