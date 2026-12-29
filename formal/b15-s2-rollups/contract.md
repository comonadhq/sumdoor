# Monthly contributions and report reads

- [criterion:MONTH-READ] A report uses only complete months with the same Space, basis, currency and Ledger revision. The result must match a direct read.
- [criterion:MONTH-WRITE] Replace affected months with one audit Activity. If the audit fails, roll back the change. A retry must leave one committed change.
- [criterion:MONTH-EVENT] Dispatch the rebuild after commit with source IDs and the Activity key. Preserve the order of the child tasks.
- [criterion:MONTH-RANGE] Reject a monthly total outside the safe integer range.

The model uses two revisions with different results. A missing group has a separate value.
A read before the first write covers a stale group. A second read follows two attempts with the same source.
The second attempt can commit after the first audit fails.
