# S0 Contract — Self-Hosted GitHub Actions Runner Policy

## Domain boundaries

- **Context:** Programme gates (`docs/product/glossary.md`).
- **Criteria:**
  - `[criterion:CI-RUNNER]`: Every non-reusable GitHub Actions job under `.github/workflows/` declares `self-hosted` in `runs-on`, and `checkWorkflowRunners` refuses empty job inventories or any job omitting `self-hosted` (`AdmittedJobIsSelfHosted`).
  - `[criterion:CI-CLEANUP]`: `.github/workflows/check.yml` preserves the `supabase/setup-cli` -> `oven-sh/setup-bun` -> `supabase db start` -> `supabase db reset` -> `bun run test` sequence and executes `supabase stop --no-backup` under `if: always()` so the persistent self-hosted runner leaves no running local stack after completion (`CleanAfterFinish`).
