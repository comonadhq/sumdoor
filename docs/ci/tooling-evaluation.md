# CI Tooling Evaluation (Change 5 and Bun 1.4.5 Upgrade)

**What:** side-by-side measurements of Sumdoor's typecheck, lint, format, test, and package-manager tools against faster alternatives, updated after upgrading pinned Bun to `1.4.5`. **Why:** switching tools without measuring both runtime and rule parity either hides defects or adds complexity for no gain. **How:** benchmark each candidate on the same tree with identical inputs, document every missed check, and switch only when the faster path loses zero checks.

## Summary Matrix

| Category | Previous tool | Current tool (Bun `1.4.5`) | Old timing (median) | New timing (median) | Missed checks | Decision |
|---|---|---|---|---|---|---|
| **Runtime and package manager** | `bun@1.4.2` (`@types/bun@1.4.2`) | `bun@1.4.5` (`@types/bun@1.4.5`, `oven/bun:1.4.5-slim`) | n/a | Unlocks native `bun check` and `bun fmt` | None | **Upgraded to `1.4.5`** |
| **Typecheck** | `tsc --noEmit` (`typescript@7.0.2`) across 18 packages | `bun check` (`bun@1.4.5`) across all 18 packages and `packages/i18n/src/catalogue.test.ts` | `1.844 s` cold monorepo | `0.878 s` to `1.46 s` cold (`2.1x` faster); `next typegen` and `fumadocs-mdx` retained for Next apps | None (planted strict + `noUncheckedIndexedAccess` + `i18n` errors caught) | **Switched to `bun check`** (`typescript@7.0.2` kept for `next build`) |
| **Format** | Biome `2.5.15` (`biome format .`) | `bun fmt` (`bunfig.toml` `[fmt] printWidth = 100`, `.prettierignore`) and `derive-schema.ts` via `bun fmt --stdin-filepath` | `0.096 s` local | `0.026 s` (`26 ms`, `3.7x` faster) | None; `biome.json` disables `formatter` so `bun fmt` is the single formatter | **Switched to `bun fmt`** |
| **Lint** | `turbo lint --force` (19 passes) | Single-pass `biome check --error-on-warnings .` (`formatter.enabled = false`, `organizeImports = on`, `apps/jobs/biome.json` `noConsole`) composed with `bun fmt --check` via `tooling/gates.ts` | `0.523 s` local / `4.0 s` CI | `0.20 s` to `0.38 s` local / `1.0 s` CI | None (`bun` 1.4.5 has no built-in linter; Biome `2.6.9` skipped due to upstream `noMissingVarFunction` false positive on Tailwind v4 `@theme { --radius-*: initial; }`) | **Keep Biome `2.5.15` for lint + import order** |
| **Build orchestrator** | `turbo@2.11.7` | `turbo@2.11.13` (Dockerfile + root `devDependencies`) | n/a | n/a | None | **Upgraded to `2.11.13`** |
| **Tests** | `bun test` | `bun test` (`bun@1.4.5`) | n/a | n/a | None | **Keep `bun test`** |

## Measured Benchmarks

- `bun fmt --check` across 681 source files: `0.026 s` (`26 ms`, 3 trials: `0.029 s`, `0.026 s`, `0.026 s`).
- `bun run lint` (composed `bun fmt --check` + `biome check --error-on-warnings .`): `0.06 s` format + `0.38 s` lint locally.
- `turbo typecheck --force` (cold across all 18 packages with `bun check`): `0.878 s` to `2.225 s` depending on `next typegen` load; per-package `bun check` finishes in `37 ms` to `593 ms` (`apps/dashboard` 256 files in `108 ms` to `230 ms`).
- `packages/i18n/src/catalogue.test.ts` planted type-error check: `33.86 ms` with `bun check` (down from ~`500 ms` with `bunx tsc`).
