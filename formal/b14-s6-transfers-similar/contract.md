# B14/S6 Transfer review and similar Transactions

- [criterion:B14-PAIR] The owner can link either order of two legs. Both legs show the same Transfer, real fees and opposite counterpart. The filter selects both legs until unlink.
- [criterion:B14-REFUSE] Rejection closes a suggestion and stores one refusal. A stale acceptance cannot reopen it. An explicit link can replace the refusal.
- [criterion:B14-ESTIMATE] An unavailable estimate stays distinct from a measured cost of 0.
- [criterion:B14-SIMILAR] Only visible Transactions in the same Space can supply the description or appear in the ranked results. The source cannot match itself.
- [criterion:B14-REVIEW] Discovery selects nothing. A fresh preview binds the selected IDs. Only those IDs can change. Replay cannot repeat the change.

The model follows one pair and two eligible matches. The owner can replace a selection or preview again after an edit.
A foreign caller cannot read the matches or change the pair. The tests check the SQL order, role grants and browser controls.
