# B21/S7 Pending Transactions

- [criterion:B21-SELECT] Check the Plaid reference first and refuse opposite signs. Without a reference, compare Effective dates, amounts and descriptors in one Account. An authorised date is enough for a posted row. Skip dismissed pairs before ranking. A tie keeps both lifecycle states and any Transfer links. A posted row with a predecessor cannot take a second one.
- [criterion:B21-SUM] Each set of Splits must sum to its parent. Keep incompatible Splits on the hidden pending row. Flag the posted row for review. For the same ID, apply locks before the sum check. When the sign changes, check dependent credits against the old and new purchase history. Respect their locks.
- [criterion:B21-KEEP] Carry User edits and links once and retain a dismissal against the survivor on its original pair. Keep locked FX values together and use the rate on the new Effective date for other rows. A missing rate blocks the move. Refuse a pair if its links conflict or it loses its only date. Keep the amount of a Transfer leg or fee intact on either row. A fee must remain a Provider fee.
- [criterion:B21-ACCESS] Only the owner can read the review card. Each tie includes its candidate ID for individual dismissal. Refuse a move from another Space. Keep the same Attachment and Vault file.
- [criterion:B21-DELIVER] Commit the move before Inbox checks suggestions. Refresh balances and rollups. Only live changes can notify the owner. A replay sends no second notice for a tie.

Each tied pair has one proposal. Group open ties by posted Transaction on a single `needs_review` card with reason `tie`.
Count the card once in `affectsFigures`. Compare the current amounts on each read.
Only posted pairs can enter a bulk decision.

The model uses a pending amount of 100 minor units. The tip examples add 25 and 26 units.
The Plaid example has a named predecessor. Tests check how the scorer handles weaker alternatives.
Each refusal and dismissal includes an independent pair with a known rate. Only that pair moves.

The model checks equal amounts, a tip and a later change to the posted amount.
The four Doors test individual dismissal and bulk decisions in the same queue.

The service tests check both signs of a purchase and the classification of its credits.
A replay can repeat both the write and the delivery. The tests check the stored IDs,
the exact FX values and the PostgreSQL role after a refusal.
T40 owns durable holds and the page position in W5.
