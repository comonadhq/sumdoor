# S0 Contract — Self-Hosted GitHub Actions Runner Policy

## Domain boundaries

- **Context:** Programme gates (`docs/product/glossary.md`).
- **Criteria:**
  - `[criterion:CI-RUNNER]`: Every non-reusable GitHub Actions job under `.github/workflows/` declares `self-hosted` in `runs-on`, and `checkWorkflowFiles` / `checkWorkflowRunners` refuse empty inventories, malformed YAML, external reusable workflow calls, or any job omitting `self-hosted` (`AdmittedJobIsSelfHosted`).
  - `[criterion:CI-CLEANUP]`: `.github/workflows/check.yml` runs `supabase stop --no-backup` before `supabase db start`, preserves the `supabase/setup-cli` -> `oven-sh/setup-bun` -> `supabase db start` -> `supabase db reset` -> `bun run test` -> `runtime roles switch as designed` -> `seed replays unchanged` -> `supabase test db` sequence, and runs `supabase stop --no-backup --workdir packages/supabase` as the final `if: always()` step without `|| true` (`CleanAfterFinish`).
- **Operational bound:** One self-hosted runner daemon runs per Docker host for `project_id = "nech"` on port `54822`; adding a second concurrent runner daemon on the same Docker host requires per-runner `--workdir` port isolation.
