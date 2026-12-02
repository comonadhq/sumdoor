# CI Tooling Evaluation (Change 5)

**What:** side-by-side measurements of Sumdoor's typecheck, lint, format, test, and package-manager tools against faster alternatives. **Why:** switching tools without measuring both runtime and rule parity either hides defects or adds complexity for no gain. **How:** benchmark each candidate on the same commit with identical inputs, document every missed check, and switch only when the faster path loses zero checks.

## Summary Matrix

| Category | Current tool | Candidate evaluated | Old timing (median) | New timing (median) | What the candidate misses | Decision |
|---|---|---|---|---|---|---|
| **Lint** | `turbo lint --force` (1 root `biome check --error-on-warnings .` + 18 redundant per-package `biome check .`) | Single-pass `biome check --error-on-warnings .` | `0.523 s` local / `4 s` CI | `0.159 s` local / `< 1 s` CI | **None** — checks every package file, root config files, `--error-on-warnings`, and nested `apps/jobs/biome.json` (`noConsole`), proven by `tooling/ci/lint-parity.test.ts` | **Switch now** |
| **Lint (alt)** | Biome `2.5.15` (`biome check --error-on-warnings .`) | `oxlint` / `bun lint` | `0.159 s` local | n/a (not installed) | Misses Biome formatting checks, `organizeImports` assist, and Tailwind CSS v4 directive parsing; Biome already finishes 6x under the `1 s` strict lint budget | **Keep Biome** |
| **Typecheck** | TypeScript 7 (`typescript@7.0.2` via `turbo typecheck`) | `bun check` (Bun `1.4.3+`) | `0.445 s` (`apps/api`), `0.254 s` (`packages/db`), `1.450 s` cold / `0.063 s` warm full monorepo | `0.126 s` (`apps/api`), `0.088 s` (`packages/db`) on local Bun `1.4.5` | Unavailable in pinned `bun@1.4.2` (`packageManager` and `apps/api/Dockerfile`); `next typegen` and `fumadocs-mdx` codegen still required before typechecking Next apps. `typescript@7.0.2` is already native Go TypeScript 7 and passes under the `5 s` strict budget (`0 s` warm / `< 5 s` cold in CI) | **Keep `tsc 7.0.2`** (re-evaluate when bumping pinned Bun to `>= 1.4.3`) |
| **Format** | Biome `2.5.15` (`biome format .`) | `bun fmt --check .` (Bun `1.4.5`) | `0.096 s` local (702 files) | `0.028 s` local | Unavailable in pinned `bun@1.4.2`; disagrees with `biome.json` on `629` repository files and does not honour Biome's `organizeImports` or Tailwind CSS rules. Biome already finishes 10x under the `1 s` strict format budget | **Keep Biome** |
| **Tests** | `bun test` (`bun@1.4.2`) | Already on `bun test` | n/a | n/a | No Vitest or Jest suite to migrate | **Keep `bun test`** |
| **Package manager** | `bun` (`bun.lock`, single lockfile) | Already on `bun` | n/a | n/a | Already on a single Bun lockfile | **Keep `bun`** |

## Measured Benchmarks

Commands run on commit `f439de9a` (3 trials each, median reported):

```bash
bun run lint                                                    # 0.478s, 0.523s, 0.626s -> 0.523s
./node_modules/.bin/biome check --error-on-warnings .           # 0.155s, 0.159s, 0.174s -> 0.159s (-69.6%)
./node_modules/.bin/biome format --error-on-warnings .          # 0.133s, 0.096s, 0.093s -> 0.096s
bunx turbo typecheck --force --continue=dependencies-successful # 1.275s, 1.450s, 1.771s -> 1.450s
bun run typecheck                                               # 0.061s, 0.063s, 0.067s -> 0.063s
```

Why `turbo lint --force` was 3.3x slower locally and `4 s` in CI: `turbo.json` declared `"lint": { "dependsOn": ["//#lint:root"] }`, so `bun run lint` executed a full-repository `biome check --error-on-warnings .` once via `//#lint:root` and then spawned 18 redundant per-package `biome check .` processes across `apps/*`, `packages/*`, and `tooling`. Replacing root `lint` with direct `biome check --error-on-warnings .` removes all 18 redundant processes while preserving every rule (including `apps/jobs/biome.json` `suspicious.noConsole`) and keeping `lint:root` and per-package `lint` scripts intact.
