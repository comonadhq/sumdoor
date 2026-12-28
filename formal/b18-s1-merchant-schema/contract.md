# B18/S1 Merchant ownership

ADR 0018 D1 limits writes to the global directory. DS-361 records the array warning.

- `[criterion:B18-OWNERSHIP]` A Space service can write its own Merchant aliases. It cannot write Merchants or global aliases. Refuse a missing Space, both forms of a null Space key and SQL `space_id is null`.
- `[criterion:B18-APPROVAL]` Platform returns only requested Merchants with approval, even when the caller can read every status.
- `[criterion:B18-ARRAYS]` Keep a two-line source header. Put the warning on the first table export if the file has array columns.
- `[criterion:B18-INTEGRITY]` A merge winner must stay approved. Apply the same hostname rules to Merchants and proposals. A logo path, logo version or proposed name cannot be blank. A correction always names a Merchant. A new proposal names one only on approval. A Transaction requires a source for a Merchant ID or confidence.

The model starts after the gate identifies the writer and the table. It covers the Space keys in the tests.
The negative control allows a Space service to write an alias with `space_id: null`.
Tests cover grants, row policies, merges and erasure.
