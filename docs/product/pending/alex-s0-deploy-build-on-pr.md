# Pending register rows for `alex/s0-deploy-build-on-pr`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-409 | **A pull request that changes an input of the api or Trigger deploy runs that build, with no deploy.** The job `deploy-build` of `check.yml` takes its commands and its paths from `production.yml`. It starts the api image and indexes the Trigger bundle with placeholders and no production secret. `check` passes a skipped job only when the plan selects no build. The `build` job covers the three Vercel apps. The work limit of 140 seconds is an estimate until hosted runs give a sample, so a job over it only warns, as DS-408 says. The job has no budgeted step. Only the 30 seconds for the start of the image and `timeout-minutes` stop a slow job. | 2026-12-30 | session S0 — deploy-build-on-pr | `formal/s0-deploy-build/contract.md`, `tooling/ci/deploy-build.ts`, `.github/workflows/check.yml` | S0 (#391) |
