# B18/S3 Enrichment

- `[criterion:B18-INPUT]` The consumer selects one scalar source ID. The worker requests candidates only if the switch is on and the Space matches. Keep the Space ID out of Trigger run data.
- `[criterion:B18-MATCH]` Send only filtered fragments with local IDs. Match a unique answer by ID. Use the descriptor when the answer is missing or repeated. Ignore unknown IDs.
- `[criterion:B18-SPACE]` Use only approved Merchants and eligible aliases. A private match or override stays in its Space. The job reads candidates through Fly.
- `[criterion:B18-PROTECT]` Ledger locks each row and compares its inputs with the proposal. A stale input stops the entire batch. Preserve protected evidence, country, Category, Flow type and overrides. Revisit the affected Category when its default changes.
- `[criterion:B18-COMMIT]` Write the audit Activity in the same transaction as the changes. Skip processed rows on ordinary replay.

The model uses two rows and two answer positions. Answer 0 means absent and 3 names a foreign row.
A match stores the position of the unique answer with the requested ID. Position 0 selects the descriptor.

A lock protects the Merchant assignment or the country. The model tries the same commit twice.
The negative control accepts a repeated ID and breaks MatchedById.
