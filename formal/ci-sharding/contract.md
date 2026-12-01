# S0 — Duration-balanced test sharding and slow test splitting

- [criterion:CI-SHARD-COMPLETE] `tooling/ci/shard-tests.ts`, `tooling/ci/test-timings.json`, and `.github/workflows/check.yml` split test files over 20 s where possible, assign every runnable test file longest-first to the lightest shard with zero misses or duplicates, give each DB shard its own throwaway Supabase stack, verify full executed coverage in `check`, and update running-average timings on `main`.
