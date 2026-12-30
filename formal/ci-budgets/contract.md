# Change proof contract: CI duration budget enforcement (Change 9)

- `[criterion:CI-BUDGET-CONFIG]` `parseBudgetConfig` admits `tooling/ci/budgets.json` only when every required `check.yml` job and critical step defines a positive finite duration limit in seconds.
- `[criterion:CI-BUDGET-EVAL]` `evaluateRunBudgets` fails whenever the work of an observed job, a budgeted step, or the critical path of work exceeds its committed limit, and rejects runs with zero observed budgeted jobs. `formal/s0-ci-noise/contract.md` defines work.
- `[criterion:CI-BUDGET-WORKFLOW]` `.github/workflows/check.yml` defines a `budget-check` job on `ubuntu-latest` with `actions: read` that invokes `tooling/ci/check-budgets.ts`, and `check` requires `budget-check` to pass whenever upstream jobs pass.
