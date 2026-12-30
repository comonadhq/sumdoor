# CI noise

In the last 150 commits on `main`, `check.yml` and `production.yml` had 18 red streaks. Most of them had no defect in the repository.
This contract keeps each gate and removes the runner from what it measures.

## Duration budget

Source: the jobs of the 421 green first attempts in `tooling/ci/fixtures/green-budget-runs.csv` and of the eleven red runs in `tooling/ci/fixtures/red-budget-runs.json`, read from the GitHub jobs API on 2026-12-30.
The green runs are 326 full runs, 52 affected runs with DB jobs and 43 affected runs without DB jobs.

- [criterion:NOISE-WORK] A budget limits the work of a job. Work is the whole job less checkout, Bun setup, dependency setup, `setup-supabase` and the runner's own steps. The critical path uses the same measure. The Post step of an action takes the class of its main step. A step that `splitJobTime` does not know counts as work, and so does time that no step holds.
- [criterion:NOISE-SETUP] The summary shows the whole duration, the setup time and the work of each job. Setup over its warning level prints a warning and never fails the run.
- [criterion:NOISE-LEVEL] Only a step over its limit, or a run with no completed job that has a budget, fails. A job over its work limit and a critical path over its wall limit each print one warning and get a mark in the summary. The owner decided this on 2026-12-30 (DS-408), after run 52724951796 failed because `static` worked 53 of 50 seconds with no defect in the code.
- [criterion:NOISE-LIMIT] Each job and wall limit is the sample maximum plus 10 seconds, rounded up to 5 seconds. Each wall limit uses only the runs that `evaluateRunBudgets` measures against it. Each run does `static` and `build` in full, so no wall limit is lower than the limit of either job. The test calculates the sample from the recorded runs. The step limits do not change.
- [criterion:NOISE-REPLAY] Eight of the eleven recorded red runs pass, and run 52724951796 gives one warning, for `static`. The other three still fail, each for one work step over its own limit: pgTAP at 79 and 68 seconds, and a DB shard at 92 seconds.

`Judge` represents `evaluateRunBudgets`. The model gives setup, known work and unknown work small integers.
`SetupNeverFails` allows a failure only for work over the limit. `SlowWorkFails` allows no pass over it. `SlowSetupWarns` ties the warning to the setup time.
The negative control adds setup to the measured work and must violate `SetupNeverFails`.

## Stack ports

Source: runs 52116056943, 52129677380, 52168112511 and 52208343267, and the [kernel documentation](https://docs.kernel.org/networking/ip-sysctl.html) of `ip_local_reserved_ports`.

The stack binds 54822, which lies in the ephemeral range of Linux, 32768 to 60999. The kernel can give such a port to an outgoing connection of the same job. In these four runs the bind of the database failed with `address already in use`. Their logs do not name the holder of the port, so this cause is probable and not proved.

- [criterion:NOISE-PORT] `setup-supabase` reserves the ports 54820 to 54829 before `supabase start`. The kernel then gives none of them to a connection that asks for any free port. The step keeps each port that the runner reserved before. `verifyStackPorts` fails when an ephemeral port of `config.toml` has no reservation, or when a port there is not a whole number. A bind to a named port does not change, so a second stack on a port still stops the start.

`Reserve` represents the step. `Connect` represents an outgoing connection, and `Start` represents `supabase start`.
`StackPortsFree` allows a refused start only for a second stack. `SecondStackRefused` allows no start beside one. `KeptReservations` holds the earlier list.

## Proof base

Source: run 52091204664 on `d929921be`. Its record named the base `df6aa3952`, and `3ac866076` had merged before the push. The proof took its diff from the record and stopped on `design-system-tables-bulk__dark__1440.png`, a file of the other PR.

- [criterion:NOISE-BASE] `tooling/proof-scope.ts` prints the commit of the event base. The `change-proof` action passes it to the proof action, which requires it and calls the proof command with `--base`. The scope rows then cover the paths of the candidate and not the paths that `main` changed after the record. A changed path with no scope row still fails, and so does a record whose base is not an ancestor of the event base.

The earlier CLI, `0c930d747`, took `--base` only when it equalled the base in the record, so a new base alone could not repair the run. The pin moves to `6c0136e8c`, the first commit where `--base` gives the base of the diff.
`Prove` represents the scope check. `Since` gives the paths after the event base or after the base in the record.
`MainMoveIgnored` allows a failure only for a path with no scope row. `ScopeHoleFails` allows no pass beside one.

## Limits

`setup-supabase` replays the migrations and the seed. A migration that becomes slow now gives a warning and no failure.

The sample holds only green runs, so the old limits cut its tail.
The recorded work of `static` and `unit` leaves out the Post steps of `change-proof` and of the licences cache, which now count as work. They took at most 1 second in the ten red runs. One more second for these two jobs changes no limit.
Only 43 runs had no DB jobs. Their maximum of 52 seconds gives 65, which is lower than one slow `build`. So the limit of `build`, 90 seconds, is their wall limit.

A connection that an earlier step opened can still hold a stack port when the reservation starts. The model has no such connection.
