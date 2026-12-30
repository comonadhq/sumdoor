# CI noise

In the last 150 commits on `main`, `check.yml` and `production.yml` had 18 red streaks. Most of them had no defect in the repository.
This contract keeps each gate and removes the runner from what it measures.

## Duration budget

Source: the jobs of 421 green first attempts and of the ten red runs in `tooling/ci/fixtures/red-budget-runs.json`, read from the GitHub jobs API on 2026-12-30.

- [criterion:NOISE-WORK] A budget limits the work of a job. Work is the whole job less checkout, Bun setup, dependency setup, `setup-supabase` and the runner's own steps. The critical path uses the same measure. A step that `splitJobTime` does not know counts as work, and so does time that no step holds.
- [criterion:NOISE-SETUP] The summary shows the whole duration, the setup time and the work of each job. Setup over its warning level prints a warning and never fails the run.
- [criterion:NOISE-LIMIT] Each job and wall limit is the sample maximum plus 10 seconds, rounded up to 5 seconds. The step limits do not change.
- [criterion:NOISE-REPLAY] Seven of the ten recorded red runs pass. The other three still fail, each for one work step over its own limit: pgTAP at 79 and 68 seconds, and a DB shard at 92 seconds.

`Judge` represents `evaluateRunBudgets`. The model gives setup, known work and unknown work small integers.
`SetupNeverFails` allows a failure only for work over the limit. `SlowWorkFails` allows no pass over it. `SlowSetupWarns` ties the warning to the setup time.
The negative control adds setup to the measured work and must violate `SetupNeverFails`.

## Limits

`setup-supabase` replays the migrations and the seed. A migration that becomes slow now gives a warning and no failure.
The sample holds only green runs, so the old limits cut its tail.
