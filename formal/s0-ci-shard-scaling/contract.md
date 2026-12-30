# CI shard counts, coverage and budgets (DS-408)

- [criterion:DS408-PLAN] A full run has four unit shards and eight DB shards. Affected runs use these counts as maxima. An empty pool gets no shard. One to four files get one shard. Larger pools get at most one shard per file.
- [criterion:DS408-COUNTS] The workflow must check completeness with the full plan counts. A change to either flag alone must fail the workflow check. The command with no flags must give the same result.
- [criterion:DS408-PARTITION] Each runnable file must occur exactly once in a shard of its own pool. The planner ranks files by recorded time and falls back to file size. The timing update averages old and new measurements and drops deleted paths.
- [criterion:DS408-BUDGET] A DB step over 125 seconds must fail the budget check. A DB step over 90 seconds, or a full run with more than 115 seconds of work on its critical path, must give a warning and pass. `formal/s0-ci-noise/contract.md` defines work and its limit. Equality at each threshold is allowed.

The model checks 45 pairs of workflow counts. It identifies each file by its pool and position in weight order.
It interleaves six unit files and ten DB files. Positive weights fill empty shards in index order.
After that, any shard in the pool can receive either of the two remaining files.
This covers every choice of the lightest shard, including two more files on the same shard.

The model checks each prefix and counts occupied positions separately from distinct file IDs.
The negative check replaces a shard's contents on reuse and loses the earlier file.
Weak fairness requires the checks and assignments to finish.

After assignment, the model tests eight pairs of durations, at each threshold and one second over it.
The longest DB step takes 90, 91, 125 or 126 seconds. The work on the critical path takes 115 or 116 seconds.
It assumes that the other checks pass. Hosted CI measures actual durations.
