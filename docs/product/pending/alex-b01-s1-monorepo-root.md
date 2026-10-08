# Pending register rows — `alex/b01-s1-monorepo-root`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B01 | in progress (S1) — [#236](https://github.com/nech-ai/nech/pull/236) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-61 | **TypeScript 7 (the native compiler) is the workspace TypeScript.** The root `catalog` pins `typescript` 7.0.2; `tsc --noEmit` type-checks every package and `next build` 16.4 type-checks both Next apps on it. A package that needs the JavaScript compiler API pins its own version with a reason. | 2026-10-08 | session B01/S1 | root `package.json` `catalog` | B01/S1 |
| DS-62 | **turbo never writes into `AGENTS.md`.** Root `turbo.json` sets `"agentGuidance": false`, because turbo ≥ 2.11 appends a managed guidance block to `AGENTS.md` when it detects an agent; the trap is in `AGENTS.md` §9. | 2026-10-08 | session B01/S1 | `turbo.json`; `AGENTS.md` §9 | B01/S1 |
