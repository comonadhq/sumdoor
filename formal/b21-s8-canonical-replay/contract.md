# B21/S8 Canonical replay

## Formal claim

- [criterion:B21-WINDOW] Keep a missing pending Transaction through day seven after its Effective date. A payment that posts on day two carries edits and links once. After day seven, hide a missing row without a successor and retain its edits for recovery. Keep a row in the current set.
- [criterion:B21-PATH] Follow both kinds of predecessor to one canonical Transaction in the same Space and Account. Reject cycles and foreign targets. A repeated change cannot restore a hidden row.
- [criterion:B21-MONEY] Apply locks before a change. Keep the parent amount if the new value conflicts with a Split or Transfer. Flag the change once. Refresh dependent credits after a change or removal.
- [criterion:B21-FLAG-WRITE] Only a confirmed merge by the owner of two Salt Edge rows can qualify for a duplicate flag. A preview, dismissal or automatic match never qualifies.

The model checks three finite sets of cases. A reset advances through days 1, 2, 7, 8 and 9.

A change starts at a pending row, a merge loser or the survivor. Each walk visits at most three rows.
A repeated visit or a foreign target stops the walk before a write. Two modifications precede removal.
A later modification and removal must leave the tombstone intact. Each change runs under the Account lock.

The flag check pairs each of eight decisions with every ordered pair of the four Providers.

## Category composition

The pure function `eligibleForSaltEdgeDuplicate` maps a decision and an ordered pair of Transactions to a Boolean.
It has no effects. Equal inputs give the same answer. Reversing a committed pair fails the direction check.
The model assumes a valid pair in the recorded order. The tests also compare its IDs and the stored merge link.

## Implementation correspondence

`resetPending` implements `Reset`. The current set contains local Transaction IDs. A foreign ID stops the reset.
`providerChainIds` finds the rows to lock. `canonicalRow` implements `Follow` and refuses an invalid path.

`applyChange` implements `Apply`. A lock blocks the amount change before the sum check.

`replayPending` returns events in the transaction. `applyPending` records them and requests a balance snapshot after commit.
`CheckFlag` models the owner and Provider checks. B16 and B17 own live calls in W5.

## Verification

[CanonicalReplay.tla](CanonicalReplay.tla) and [CanonicalReplay.cfg](CanonicalReplay.cfg) check the invariants and completion under weak fairness.
The negative control expires a missing row on day seven. It violates `Window`.
[The test matrix](spec-drift.json) links each claim to service and database controls.
Those tests check PostgreSQL roles, exact amounts, links, refund updates and concurrent retries.
