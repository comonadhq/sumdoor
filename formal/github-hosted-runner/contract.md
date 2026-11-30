# S0 — Roll back GitHub Actions workflows to GitHub-hosted `ubuntu-latest` runners

- [criterion:CI-HOSTED-RUNNER] Every job declared under `.github/workflows/*.yml` runs on GitHub-hosted `ubuntu-latest` (never `self-hosted`), enforced by `tooling/workflow-runners.ts` and `tooling/toolchain.test.ts`, and `.github/workflows/check.yml` + `.astack/actions/proof/action.yml` match their pre-self-hosted GitHub-hosted definitions.
