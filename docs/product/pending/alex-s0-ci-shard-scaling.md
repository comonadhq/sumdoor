# Pending register rows — `alex/s0-ci-shard-scaling`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-407 | **Full CI runs use four unit shards and six DB shards.** The DB test step took 101 seconds in run `52417579587`. The step budgets stay at 60 seconds for unit tests and 90 seconds for DB tests. The planner and the completeness check share the counts. Affected runs still skip empty pools and use one shard for up to four files. | 2026-12-29 | spine S0 | `tooling/ci/shard-tests.ts`, `tooling/ci/select-affected.ts`, `.github/workflows/check.yml` | S0 (#391) |
