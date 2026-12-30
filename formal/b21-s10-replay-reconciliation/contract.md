# B21/S10 Replay and statement history

## Formal claim

ADR 0014 D2 and D5 to D7 define the identity and Import rules. ADR 0015 D4 to D6 define the spread, refusal and mirror rules.

- [criterion:S10-CANONICAL] Both orders keep the CSV and pending Transactions hidden. The receipt and Split follow the posted Transaction. The survivor keeps the User's edits and both refusals. Each overlap uses a row at most once.
- [criterion:S10-IMPORT] Import undo removes only a plain row of the batch. It lists the survivor and linked rows. Restore cannot expose either predecessor.
- [criterion:S10-STATEMENT] Compare signed minor units in the Account currency. Agreement marks only covered posted Transactions and preserves every earlier mark. A mismatch keeps its signed difference. Missing coverage has no difference.
- [criterion:S10-ACCESS] Only the owner can read or create the comparison. A retry returns the stored result. A fresh request adds one result and one audit. Erasure of one Space preserves the other Space.

## Category composition

The function `assignOverlaps` maps scored pairs from one Account to ordered links.
Higher similarity wins. The booked gap and the two IDs settle ties.
The witness in `packages/ledger/relink-merge.test.ts` tests both orders and repeats.
The function defines no custom composition, functor or monad.

## Implementation correspondence

`Move` represents one call to `moveCanonical`. The two predecessors have distinct links.
The CSV row carries a dismissal and the pending row carries a Transfer refusal.
`Detect` tests each decision on the new pair. The service tests also exchange the debit and credit legs.

`Undo` and `Restore` model the batch mark separately from the two permanent links.
The database tests check the stored IDs. The separate `S10-UNMATCH` test in `apps/api/src/services/inbox/__tests__/match.test.ts` removes the receipt from the posted Transaction and restores the link.

`Compare` rolls a debit of two minor units from one of three signed balances.
Debt increases on a debit. A mirror, a later row and an unrelated row receive no mark.
The first mark predates both comparisons. `Audit` assumes successful delivery after commit.
`Retry` uses the original key. The next comparison has a fresh key.

`Refuse` leaves the comparison history unchanged for a foreign User or job.
The other Space stays fixed. The API tests check actual grants and cascade deletion.

## Verification

[Replay.tla](Replay.tla) and [Replay.cfg](Replay.cfg) check six invariants and completion under weak fairness.
Each order has three access cases, four coverage cases, two Account classes and three differences.
The negative control reopens a refused pair. It must violate `Memory`.
[The matrix](spec-drift.json) links the claims to service, database and four-Door tests.

The model starts with the pairs that the scorer selects. B17 owns live Provider sync.
