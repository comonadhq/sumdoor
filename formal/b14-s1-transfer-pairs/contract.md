# B14/S1 Transfer pairs

- `[criterion:B14-PAIR]` At commit, exactly two canonical Transactions point to each Transfer. They have the same Kind, opposite signs and different Accounts in one Space. A change to either side must preserve the pair. A rate date must match the outflow Effective date.
- `[criterion:B14-FEES]` Count a real Provider fee once. Reject a fee that is a leg, belongs to another Space or loses its identity. Concurrent claims on a leg or a fee leave one pair.
- `[criterion:B14-REVIEW]` Store one open suggestion and one refusal per ordered key. Keep scores from 0 to 1 and only the permitted signal codes. Both tables use the six Transfer Kinds.
- `[criterion:B14-SPACE]` Ledger owns the three tables. A User can read and change only their own Space within the grants. Erasure removes that Space and preserves the other one.

The model treats a database commit as one step. It tries complete, missing and extra links, two disjoint pairs, a shared leg and a foreign leg. An unavailable row represents a change that breaks a leg condition. A single fee can lose its validity or change owners after unlink. Review uses one key per pair. The SQL tests check individual predicates and role grants. Two database connections test stale claims.
