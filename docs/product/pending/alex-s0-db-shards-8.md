# Pending register rows - `alex/s0-db-shards-8`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-408 | **Full CI runs now use eight DB shards instead of six.** Two DB shards exceeded 90 seconds on `main` in run `52581452452`. The planner uses updated file timings from all ten reports to balance the load. CI keeps four unit shards, a 90-second DB step budget and a 260-second wall budget. | 2026-12-29 | session S0 — db-shards-8 | `tooling/ci/shard-tests.ts`, `tooling/ci/test-timings.json`, `.github/workflows/check.yml` ([#725](https://github.com/comonadhq/sumdoor/pull/725)) | S0 (#391) |
