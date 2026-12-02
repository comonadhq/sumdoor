# Change proof contract: local git hooks (Change 7)

- `[criterion:CI-HOOKS-CONFIG]` `verifyHooksConfig` admits the repository only when root `package.json` configures `core.hooksPath .githooks` safely, `.githooks/pre-commit` and `.githooks/pre-push` exist and are executable, and `pre-commit` checks staged files only while preserving partial staging.
- `[criterion:CI-HOOKS-PARITY]` Every check enforced by `.githooks/pre-commit` and `.githooks/pre-push` (`lint` and `typecheck`) is enforced in `.github/workflows/check.yml`.
- `[criterion:CI-HOOKS-RUNTIME]` Live execution proves `pre-commit` auto-formats clean staged files, rejects warnings, preserves unstaged edits on partially staged files, and `pre-push` skips branch deletes and finishes within 9 seconds.
