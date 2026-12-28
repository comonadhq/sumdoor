# Undo an Import batch

The checks follow ADR 0010 D4 and the rules of ADR 0014 D6.

- `[criterion:B11-ACCESS]` Read only the caller’s Space. Refuse a missing or foreign batch with the same response. Require the write Scope, onboarding and confirmation.
- `[criterion:B11-STATE]` Claim only a completed batch with no undo time. Refuse other states before confirmation. A production read can show a late run as failed without a write.
- `[criterion:B11-REVIEW]` Mark only live, untouched Transactions. Keep the first reason for each protected row. Return the same batch through all four Doors. Each successful claim produces one audit Activity.
- `[criterion:B11-RESTORE]` Restore only the IDs the inverse owns at the time it recorded. Preserve other marks, even at that same time. A stale inverse changes nothing. Refresh Daily balances on each commit and keep the start of Account history.

The model checks one batch through two successive undo commands. Each command represents a distinct correlation ID and timestamp. Two rows start untouched, one has a reason to stay and one already has the first timestamp. An independent removal can replace a mark before restore. The negative control drops the ID check. It restores the row that already had the first timestamp.
