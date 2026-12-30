# B21/S7 Pending Transactions

- [criterion:B21-SELECT] Use the Plaid reference first. Otherwise compare the Effective dates, amounts and descriptors in one Account. A tie creates one review proposal per pair. Keep both lifecycle states and any Transfer links. A posted row with a predecessor cannot take a second one.
- [criterion:B21-SUM] Each set of Splits must sum to its parent. Keep incompatible Splits on the hidden pending row. Flag the posted row for review. For the same ID, apply locks before the sum check. When the sign changes, check dependent credits against the old and new purchase history. Respect their locks.
- [criterion:B21-KEEP] Carry User edits and links once. Keep locked FX values together. Use the rate on the new Effective date for other rows. A missing rate blocks the move.
- [criterion:B21-ACCESS] Only the owner can read the review card. Refuse a move from another Space. Keep the same Attachment and Vault file.
- [criterion:B21-DELIVER] Commit the move before Inbox checks suggestions. Refresh balances and rollups. Only live changes can notify the owner. A replay sends no second notice for a tie.

The model uses a pending amount of 100 minor units. The tip examples add 25 and 26 units.
The Plaid example has a named predecessor and a weaker alternative.
A replay can repeat both the write and the delivery. The tests check the stored IDs,
the exact FX values and the PostgreSQL role after a refusal.
T40 owns durable holds and the page cursor in W5.
