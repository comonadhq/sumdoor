# S0 — Parallelize check.yml jobs and protect default-branch and merge-queue runs

- [criterion:CI-PARALLEL-CHECK] `.github/workflows/check.yml` triggers on `pull_request`, `merge_group`, and `push` to `main`, cancels in-progress runs only for `pull_request`, runs `static`, `build`, `unit`, `db-app`, and `db-schema` in parallel with zero `continue-on-error` and complete DB-test partition coverage, and aggregates all five under the required `check` job using `always() && !cancelled()`.
