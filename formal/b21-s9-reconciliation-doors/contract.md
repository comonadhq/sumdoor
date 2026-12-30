# B21/S9 Review counts and statement checks

## Formal claim

- [criterion:S9-REVIEW] Count all open cards before the first page. The oldest time belongs to the full set. Receipt and Recurring suggestions contribute to the total only.
- [criterion:S9-STATEMENT] Use the Account currency and the liability convention in I7. Only agreement marks covered canonical Transactions. A mismatch retains the statement balance less the Ledger balance. Missing coverage gives a reason and no difference.
- [criterion:S9-ACCESS] Use the same Scopes on all four Doors. A foreign reference cannot disclose a row or cause a write. Each new check produces one audit Activity after commit. A retry returns the stored result.

The queue model covers every subset of the six kinds. It checks two views and seven offsets at a page size of one.
The statement model covers the owner, a reader, a foreign Account and a foreign document.
Each case has four coverage choices, two Account classes and three supplied amounts.

## Category composition

The pure function `reviewSummary` maps cards to counts and the oldest time.
Its inputs contain the kind and time only. Reordering the same cards preserves the result.
It defines no custom composition, functor or monad.

## Implementation correspondence

`Project` models `reviewSummary` before `findReview` selects visible cards.
The Inbox read checks current proposals. The Recurring read supplies no cards until B20 publishes it.
The summary Door returns a ready result even for a complete empty queue. A failed source fails the read.

`Refuse` models the Space and Scope checks. `Compare` models one transaction in `startReconciliation`.
The Account lock serialises retries. The service locks the rows it reads and passes their IDs to the update.
A closing balance of five and a debit of two give three for an asset or seven for a liability.
The model omits the mirror, the loser and a later row from the marks.

`Audit` models delivery through `afterMutation` after commit. `Retry` reads by Space and request digest.
The model assumes successful delivery. It does not model a process stop between commit and delivery.

## Verification

[Reconciliation.tla](Reconciliation.tla) and [Reconciliation.cfg](Reconciliation.cfg) check the five invariants and completion under weak fairness.
The negative control also marks a mismatch. It must violate `Agreement`.
[The matrix](spec-drift.json) links the claims to database, service and Door tests.
The tests cover roles, actual dates, reverse balances, derived spreads, concurrent retries and expired Confirm tokens.
