# B21/S4 Confirmed merge

- [criterion:B21-FIELDS] Select the Provider over CSV and the successor over the previous Connection. Keep the User's edits and one exact Split set. Keep both values for a conflict.
- [criterion:B21-ACCESS] Require the owner's open pair and the same effect under lock. A foreign caller cannot see or change the pair.
- [criterion:B21-MOVE] Move all links or none. A short write leaves both Transactions unchanged. The original Attachment keeps its ID and file.
- [criterion:B21-UNDO] Check versions and links before Undo. Restore the rows and decisions once. A new confirmation needs a fresh preview.

The model follows one open pair with a receipt on the loser. A competing edit can change the preview or the stored result.
The write can move the file link or fall short. A short move must leave the pair open and the receipt in place.
Two attempts at Undo share one audit ID. The model treats the database transaction as one step.
The tests cover field values, Transfer fees, both receipt arrival orders and replay after commit.
