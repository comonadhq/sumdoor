# Change proof contract: local git hooks (Change 7)

- `[criterion:CI-HOOKS-CONFIG]` `verifyHooksConfig` admits the repository only when root `package.json` configures `core.hooksPath .githooks` safely, `.githooks/pre-commit` and `.githooks/pre-push` exist and are executable, `pre-commit` checks staged index snapshots for partially staged files, and `pre-push` composes lint and typecheck via `tooling/gates.ts`.
- `[criterion:CI-HOOKS-PARITY]` Every check enforced by `.githooks/pre-commit` and `.githooks/pre-push` (`lint` and `typecheck`) is enforced in `.github/workflows/check.yml`.
- `[criterion:CI-HOOKS-RUNTIME]` Live execution proves `pre-commit` auto-formats clean staged files and verifies exact staged index content on partially staged files, and `pre-push` skips branch deletes and runs composed lint and typecheck legs within 9 seconds.
