# Test failure evidence log

Started 2026-12-01. No tests were deleted during the CI/CD performance work.

## Policy

1. Record every fixed test failure for two weeks (2026-12-01 through 2026-12-15) before deleting any test file.
2. Classify each failure as either:
   - **caught-regression:** the test detected a genuine defect in production code, schema, contracts, or tooling.
   - **change-detector:** the test broke only because an implementation detail shifted while observable behaviour stayed valid.
3. After two weeks, remove only test files that show pure change-detector failures with zero caught regressions, and record their anti-patterns in `AGENTS.md`.
4. Never delete tests covering authorisation, RLS isolation, privacy, retention, migrations, or concurrency.

## Log

| Date | PR or commit | Test file | Classification | Root cause and notes |
|---|---|---|---|---|
| — | — | — | — | Log opened on 2026-12-01; add rows as failures are fixed |
