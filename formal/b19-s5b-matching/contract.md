# An Inbox proposal needs a decision before it can link a file

B19/S5b (#445) records DS-375 under ADR 0010 D4.

- [criterion:MATCH-CANDIDATES] Ledger checks the Space, visibility, status, dates and Attachments before ranking. It skips open proposals before the cap of 30. A missing FX rate cannot supply a converted amount.
- [criterion:MATCH-PROFILE] Lock the Space and order the decisions. Keep both floors in evidence. Adjust at most once for the same window. Return to the defaults below 20 labels. Only later confirmations of the same normalised name pair can cancel a decline early.
- [criterion:MATCH-DECISION] Require an explicit decision for every link. Keep one link and preserve the original file. Refuse stale or foreign changes. Only the audit row can supply an inverse.

  Compare both Base currency snapshots on each read and under lock before confirmation. The currency, exponent and amount must match the saved evidence. Audit each stale proposal that a search expires. A repeat search with no change writes no Activity.

  A confirmation expires competing proposals with `supersededByConfirm`. After unmatch, a search can suggest these alternatives again. The pair that the User removed and any declined pairs stay out of the search.

- [criterion:MATCH-REPLAY] Deliver a single source ID per task. Expire only open proposals for removed Transactions. Restore from the live rows. Audit proposals from an Import without a notice. Replay keeps decisions and creates no duplicate notice.

The model follows one Inbox item and two Transactions in one decision window.
Eligibility includes Space access and the score check. Either side can cause a proposal.
The model checks 19 and 20 labels with representative initial floors and targets.
The negative case links a file while the proposal is still open. This violates `ExplicitLink`.

Tests cover SQL selection, score arithmetic, the lock race, Undo receipts, event order and all four Doors.
