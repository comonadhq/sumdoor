# CI noise

In the last 150 commits on `main`, `check.yml` and `production.yml` had 18 red streaks. Most of them had no defect in the repository.
This contract keeps each gate and removes the runner from what it measures.

## Duration budget

Source: the jobs of the 421 green first attempts in `tooling/ci/fixtures/green-budget-runs.csv` and of the twelve red runs in `tooling/ci/fixtures/red-budget-runs.json`, read from the GitHub jobs API on 2026-12-30.
The green runs are 326 full runs, 52 affected runs with DB jobs and 43 affected runs without DB jobs.
The step sample in `tooling/ci/fixtures/step-budget-runs.csv` comes from the same API. It holds the first attempt of the 251 runs that were created from 2026-12-29T00:11Z to 2026-12-30T11:21Z and that ended with success or failure. It takes each budgeted step with the conclusion success, also from a run that failed.

- [criterion:NOISE-WORK] The limit of a job applies to its work. Work is the whole job less checkout, Bun setup, dependency setup, `setup-supabase` and the runner's own steps. The critical path uses the same measure. The Post step of an action takes the class of its main step. A step that `splitJobTime` does not know counts as work, and so does time that no step holds.
- [criterion:NOISE-SETUP] The summary shows the whole duration, the setup time and the work of each job. Setup over its warning level prints a warning and never fails the run.
- [criterion:NOISE-STEP] A step with a budget has two numbers in `budgets.json`. Over `warn` it prints one warning and gets a mark in the summary. Over `fail`, its hard limit, it fails the run in full and in affected mode. When a completed job shows no usable time for such a step, the job gives one warning. The summary shows no time for that step, and nothing checks its hard limit. A skipped step gives no warning.
- [criterion:NOISE-LEVEL] Only a step over its hard limit, or a run with no completed job that has a budget, fails. A job over its work limit and a critical path over its wall limit each print one warning and get a mark in the summary. The owner decided this on 2026-12-30 (DS-408), after run 52724951796 failed because `static` worked 53 of 50 seconds with no defect in the code.
- [criterion:NOISE-LIMIT] Each job and wall limit is the sample maximum plus 10 seconds, rounded up to 5 seconds. Each wall limit uses only the runs that `evaluateRunBudgets` measures against it. Each run does `static` and `build` in full, so no wall limit is lower than the limit of either job. The warning level of a step is its limit from before this rule. Its hard limit is the larger of twice that level and the maximum of the step sample plus 10 seconds, rounded up to 5 seconds. The test calculates both samples from the recorded runs.
- [criterion:NOISE-REPLAY] Each of the twelve recorded red runs passes. Run 52724951796 gives one warning, for `static`. Four runs keep a warning for a slow step: pgTAP at 79 and 68 seconds, a DB shard at 92 seconds and a unit shard at 104 seconds. That unit shard ran in attempt 1 of run 52311471411, before the step sample. It took 39 seconds in attempt 3 on the same commit. Each run of the step sample passes too. In 18 of these 251 runs a passed step was over an old step limit. `budget-check` failed in 10 of them. In the other 8 another job had already failed.

| Step | Median | Maximum | Warning level | Hard limit |
| --- | ---: | ---: | ---: | ---: |
| lint | 0 s | 1 s | 10 s | 20 s |
| typecheck | 10 s | 23 s | 60 s | 120 s |
| unit test shard | 34 s | 70 s | 60 s | 120 s |
| db test shard | 58 s | 111 s | 90 s | 180 s |
| pgTAP | 8 s | 68 s | 30 s | 80 s |

`Judge` represents `evaluateRunBudgets`. The model gives small integers to setup, the `plan` job, one budgeted step and the other work of its job.
`OnlyStepsFail` allows a failure only for a step over its hard limit, so a job, a wall or setup over its level never fails. `SlowStepFails` allows no pass over a hard limit. `SlowRunWarns` allows a pass with no warning only when setup, step, job and wall are each within their level.
The bounds hold a slow job whose budgeted step is within its level, as in run 52724951796, and a slow critical path whose job is within its level.
The negative control also fails such a slow job and must violate `OnlyStepsFail`.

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

The `plan` and `build` jobs have no budgeted step. Slow work there, or in another step with no budget, gives a warning and no failure. Only `timeout-minutes` stops such a job.

A budgeted step that becomes slower only warns up to its hard limit, which is at least twice its warning level. Only the hard limit of pgTAP, 80 seconds, comes from the sample. It is 12 seconds over the maximum of these 35 hours, and pgTAP took 79 seconds in the recorded run 52026155421.

The sample of the jobs holds only green runs, so the old limits cut its tail. The step sample has no such cut, because it also holds the steps of failed runs.
The recorded work of `static` and `unit` leaves out the Post steps of `change-proof` and of the licences cache, which now count as work. They took at most 1 second in the twelve red runs. One more second for these two jobs changes no limit.
Only 43 runs had no DB jobs. Their maximum of 52 seconds gives 65, which is lower than one slow `build`. So the limit of `build`, 90 seconds, is their wall limit.

A connection that an earlier step opened can still hold a stack port when the reservation starts. The model has no such connection.
