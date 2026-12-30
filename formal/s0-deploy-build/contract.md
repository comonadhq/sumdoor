# Deploy build on a pull request

Two commits passed each job of `check.yml` and then stopped `production.yml` on `main`.

- `fa28241d7`: the API image exited with code 1 at its start. The API started to import `@sumdoor/i18n`, which had `zod` in `devDependencies`. The image installs no `devDependencies`. `f1d15e7b2` moved `zod`.
- `6a3652852`: Trigger.dev refused the timezone `Etc/UTC` of `ledger.snapshot_balances_daily`. `0a07fdba7` changed it to `UTC`.

The job `deploy-build` of `check.yml` runs both builds and deploys nothing. The `build` job already runs the production build of the three Next.js apps.

## Criteria

- [criterion:DEPLOY-BUILD-SOURCE] The check reads the `flyctl` and `trigger.dev` commands from `production.yml`, and the environment, the process, the memory and the health check from `fly.toml`. It refuses a flag or a flag value that it does not copy, and each other command of the job that names the tool. It refuses a table or a key of `fly.toml` that it does not know, such as `[deploy]` or `[mounts]`, and a build extension that adds a step or a package to the Trigger image.
- [criterion:DEPLOY-BUILD-START] The API image must build, start and answer its health path with status 200 and the commit that it was built from. An exit, no answer in the start limit, another status or another commit fails the check. The start limit is the `interval` of the health check in `fly.toml`, 30 seconds. In the first hosted run, 52752366840, the start and its check took 3.4 seconds. The container gets the memory of `[[vm]]` and no swap. Each read of the health path stops after the `timeout` of that health check, 5 seconds, and follows no redirect. The check reads the state and the health path again after the `grace_period` of that health check, 10 seconds. So a process that stops soon after its first answer fails too. The check prints the log and removes the container. The commands of both builds end with exit code 1 and an `::error::` line for each failure.
- [criterion:DEPLOY-BUILD-ZONE] The index of the Trigger bundle must hold a task. Each timezone in it must be `UTC` or a name in the list of Node. An index with no task fails.
- [criterion:DEPLOY-BUILD-INPUTS] The `trigger` and `api` path filters of `production.yml` hold each file that the two builds read. The test takes the files from the two import graphs, `turbo prune` and each `COPY` and `ADD` line of the Dockerfile. It refuses a form of these lines that it cannot read. `turbo prune` leaves out each path that the root `.gitignore` names, so that file is an input too. Bun reads a root `.npmrc` at each install, so both filters name it before it exists. The test also adds the `package.json` and `tsconfig.json` that apply to each file of the Trigger bundle, because the import graph names neither. It runs on each pull request.
- [criterion:DEPLOY-BUILD-SELECT] A changed or deleted path selects the builds whose filter holds it. The workflow, the setup action and the scripts of the check select both. Those scripts include the two that plan the job.
- [criterion:DEPLOY-BUILD-PLAN] The `plan` job gives the builds of a run. A run with no known diff builds both.
- [criterion:DEPLOY-BUILD-CHECK] The required job `check` passes a skipped `deploy-build` only when the plan selected no build. A job that failed or was cancelled stops the run. `update-timings` still runs on `main` after a skipped `deploy-build`. The workflow test refuses a `continue-on-error` that is not `false` in any job. It refuses the job with no `timeout-minutes`, with another key, step, checkout, shell or environment, and each other text of the expressions that carry the plan to `deploy-build` and `check`.
- [criterion:DEPLOY-BUILD-COVER] Each deploy job of `production.yml` names the job of `check.yml` that runs its build.
- [criterion:DEPLOY-BUILD-BUDGET] `deploy-build` has a work limit of 140 seconds, twice an estimate and not a sample maximum. A job over it gives one warning and never fails the run (DS-408). The job has no budgeted step, so it has no hard limit, and no wall limit covers it. Only two times stop a slow job: the start limit and `timeout-minutes`.

## Values

`DATABASE_URL` and `TRIGGER_PROJECT_REF` are placeholders. The database address is port 1 of the container, and the project does not exist. The check holds no production secret.

## Timezones

Source: the schedule check of the Trigger.dev service, read on 2026-12-30.

The service accepts `UTC`, the list of Node and 19 newer names, such as `Asia/Kolkata`. The check and `gatedCron` refuse those 19 names. `gatedCron` stops a bad name first, when a test imports the task. The check reads the index that the service receives.

## Model

`Plan` represents `selectDeployBuilds`. `Build` represents the job. `Judge` represents the step `verify required jobs`.
`DefectStops` allows no pass beside a defect in a changed input. `UnknownDiffBuildsAll` holds for a run with no diff.
`UnreadPathBuildsNothing` and `SkippedJobPasses` keep the job out of other pull requests. In the model a job with a selected build can also be cancelled or skipped. `CancelledJobStops` and `SkippedBuildStops` allow no pass then.
The negative control builds nothing when the diff is unknown. It must violate `UnknownDiffBuildsAll`.

## Limits

- Every deploy flag of the Trigger.dev CLI needs a login. So the check calls the modules behind `trigger deploy` at the pinned version, and a new version can move them.
- The check does not run `vercel build`, because `vercel pull` needs a token.
- The service also examines the cron pattern and the schedule quota. The check does not.
- The check fails on an index with no task, but not on one that lost some. The log names each task of the index.
- The runner gives the container more processor time than a `shared-cpu-1x` machine, and the check copies neither `size` nor `[http_service.concurrency]`. It only refuses an unknown key there.
- The image starts with no Fly secret, so a start defect that depends on the value of a secret stays hidden.
- `turbo prune` also reads the `package.json` of each workspace that the API does not import. The `api` filter leaves these files out, because the pruned output does not hold them and a changed dependency there also changes `bun.lock`.
- The work limit is an estimate from two hosted runs, 63 and 69 seconds, and not a sample. A slower job gives a warning until its `timeout-minutes`, 10 minutes.
