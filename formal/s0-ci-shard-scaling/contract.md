# CI shard counts and coverage (DS-407)

- [criterion:DS407-PLAN] A full run has four unit shards and six DB shards. Affected runs use these counts as maxima. An empty pool gets no shard. One to four files get one shard. Larger pools get at most one shard per file.
- [criterion:DS407-COUNTS] The workflow must check completeness with the full plan counts. A change to either flag alone must fail the workflow check. The command with no flags must give the same result.
- [criterion:DS407-PARTITION] Each runnable file must occur exactly once in a shard of its own pool. The inventory check uses recorded timings and falls back to file size.

The model identifies a file by its pool and position in weight order. It checks six unit files and eight DB files.
Each weight is positive, so the first files fill empty shards in index order. Once all shards have a file, the model permits any target in the pool.
This covers every choice of the lightest shard and allows two more files to reach the same shard.

The model tests 35 pairs of workflow counts against the full plan. It interleaves the two pools and checks each prefix.
It counts occupied positions separately from distinct file IDs. The negative check replaces a shard's contents on reuse and loses the earlier file.
Weak fairness requires the check and assignments to finish. The model makes no claim about elapsed time.
