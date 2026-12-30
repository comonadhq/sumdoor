# B21/S6 Bulk review

- [criterion:B21-LOCK] Lock the Transactions in ID order. Check the whole selection before the first write. Refuse a repeated ID, a shared Transaction, an old version or a pair from another Space.
- [criterion:B21-BIND] Show each survivor and the conflicts. The owner must confirm the same selection with the same choices and effects. Cancellation leaves every pair open.
- [criterion:B21-AUDIT] Keep one audit ID per decision. A retry cannot apply a decision twice. Undo checks one merge and restores only that pair.
- [criterion:B21-DISPLAY] Shift selects a range. Show the last check with the empty result only when the complete queue has no open card.

The model selects two pairs. A third card can remain open outside the selection.
Each request has two attempts. The owner can try to undo the first merge twice.
A dismissal needs write access and current versions. Only a merge needs a Confirm token.
The model marks pairs as linked when they share a Transfer, rejection or suggestion.
Pairs also count as linked if either merge can reclassify a credit in the other pair
or both merges can reclassify the same credit. Check the original and proposed dates and Merchants.
Refuse a linked merge before confirmation so each Undo can restore its own rows.
Keep other open cards intact. A dismissed pair can follow the survivor if its other Transaction
is outside the selection and the new pair has no open card. Undo restores the original pair.
The tests check the actual locks, Scopes, effect values and keyboard focus.
