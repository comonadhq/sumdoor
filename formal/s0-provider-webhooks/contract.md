# Connections callback store

B19/S2 (#440) needs the store specified in B13/S4 (#349) and DS-182.
DS-402 moves the shared part into W2. ADR 0008 D5 remains Proposed under ADR 0010 D4.

- [criterion:CALLBACK-ACCESS] Only Connections owns the table. Other services can import the read contract. The route injects the writer. Only the service role can insert or read. No runtime role can update or delete. The six columns have the B13 purposes. The table has forced RLS, no policy, no broadcast and a 90-day retention period from receipt without export.
- [criterion:CALLBACK-ONCE] Only the writer inserts. A valid callback adds one row under the sender and its key. A repeat preserves the original row. Invalid inputs and a rollback leave no change.
- [criterion:CALLBACK-LOOKUP] A service read by email ID returns the earliest matching Resend row. The lowest idempotency key breaks ties. No match gives null.

The model treats each committed insert as one step. Either of two deliveries with the same key can win.
Bodies 1 and 2 share a Resend key and have different email IDs. Body 3 ties the first receipt time.
Body 4 has a lower key but arrives later. Bodies 5 and 6 belong to other senders with the same key and email ID.
A read returns a set with at most one body. An empty set represents a missing callback.
The mutation removes the sender from the conflict check. TLC must reject a false repeat.

The database and application tests check grants, transaction boundaries, JSON fields and concurrent inserts.
The import tests check the owner and the single writer in the source tree. The model starts at the contract call.
