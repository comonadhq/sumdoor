# Merchant merge

- [criterion:MERGE-AUTH] Require confirmation from a Platform Admin with governance and AAL2. The private audit and retirement must commit together.
- [criterion:MERGE-PRIVATE] Hide every count below three. Each affected Space gets one audit Activity with only its own locked IDs.
- [criterion:MERGE-STATE] Keep the winner approved and the loser retired. Reject a cycle or a second decision. Preserve the winner’s alias and override. Rollback restores the original logo.
- [criterion:MERGE-REPLAY] Only unlocked matches move. Emit each change once across interruption and replay. Keep the original Inbox evidence.

### Formal claim

ADR 0010 D4 ratifies ADR 0018 D6 and D8. This record preserves the text of both ADRs.
For B18/S9 (#438), `formal/b18-s9-merchant-merge/Merge.tla` and `formal/b18-s9-merchant-merge/Merge.cfg` check `Authority`, `Retirement`, `Privacy`, `Storage`, `Isolation`, `Locks` and `Replay`.
The matrix in `formal/b18-s9-merchant-merge/spec-drift.json` links each criterion to its tests.

### Category composition

`privateCount` maps an affected count to a visible count without I/O.
Counts below three give the same message. All other counts keep their value.
The typed test in `apps/api/src/services/platform/__tests__/merchants.test.ts` checks both sides of that boundary.
The function defines no custom composition, functor or monad.

### Implementation correspondence

`Review` represents the checks in `merge`. `Prepare` and `Rollback` cover copies of private logos in `mergePreferences`.
`Commit` represents `auditedWrite` and its Space events. `Cleanup` removes old logos after commit.
`Batch` and `Restart` model `applyMerge`. A write to a locked row violates `Locks`.

The model takes the affected Spaces as input. Live tests check which Spaces the query selects.

### Verification

Remove the lock check from `Batch`. The negative control must violate `Locks`.
Restore the check. Compare the state counts with the original run.
The live tests interrupt the job after 500 writes and check the last row and replay.
They also cover Rule order on locked rows, open corrections, receipt matches after Unmatch and restored Imports.
After single and bulk deletions, the tests verify the restored Transaction, the Space audit and both monthly rollups.
Assignment tests cover a merge while the Transaction and alias point to another Merchant.
The database tests check that only the owner can read the merge pairs for that assignment.

The model counts writes and events. The database test covers delivery after commit.
It stops the rollup after the last write. A retry rebuilds both bases with the same delivery key.
A further retry sends no task and adds no audit row.

## Consequences

| Decision | Landed in B18/S9 | Still to land |
|---|---|---|
| ADR 0018 D6 | The loser stays retired. The winner keeps its aliases and private preferences. Each affected Space gets one audit Activity with its own locked IDs. Only changed Transactions reach Insights. | B32 owns promotion. |
| ADR 0018 D8 | A Platform Admin with governance and AAL2 confirms the merge. Both responses hide private values. | The audit page still needs to show the merge. |
