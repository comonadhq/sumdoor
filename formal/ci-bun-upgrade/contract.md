# Change proof contract: Bun 1.4.5 upgrade and native tool replacement

- `[criterion:CI-TOOL-SINGLE-PASS]` `checkLintConfig` admits the repository only when root `package.json` composes `bun fmt --check` and single-pass `biome check --error-on-warnings .`, `bunfig.toml` sets `printWidth = 100`, `biome.json` disables Biome formatting so `bun fmt` is the single formatter, and all 18 packages run `bun check` instead of `tsc --noEmit`.
- `[criterion:CI-TOOL-STRICT-WARNINGS]` `checkLintConfig` rejects multi-process `turbo lint`, dual formatters, `tsc` regressions, relaxed warnings, and non-Biome package lint scripts.
- `[criterion:CI-TOOL-PARITY]` Live single-pass Biome still enforces nested `apps/jobs/biome.json` (`noConsole`), and `packages/i18n/src/catalogue.test.ts` proves `bun check` catches planted type errors.
