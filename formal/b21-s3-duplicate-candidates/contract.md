# B21/S3 Statement overlaps

- [criterion:B21-READ] Show the same evidence by statement line on all four Doors. Preview leaves Transactions, decisions and Activities unchanged.
- [criterion:B21-CURRENT] Read the current Ledger after a successful load. Match the signed amount and currency in one Account. Use booked dates up to three days apart.
- [criterion:B21-ACCESS] Reject access across Spaces. Ignore hidden and held rows. A failed or cancelled load creates no proposal.
- [criterion:B21-DECISION] Keep one decision for each ordered pair. Retries preserve the first proposal, a dismissal or a merge.
- [criterion:B21-NEWS] A live proposal can send one review notice. An Import sends none.

The model follows one pair through preview and two attempts to store a proposal.
Each lookup can return no match, tier 4 or tier 5. The two results can differ.
The unique key puts concurrent writes in order. A decision can arrive between attempts.

The mutation lets a retry open a dismissed pair. The decision must survive that retry.
Database tests check the roles and keys. Door tests check the actual dates and evidence.
