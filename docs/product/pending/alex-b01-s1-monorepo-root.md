# Pending register rows — `alex/b01-s1-monorepo-root`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B01 | in progress (S1) — [#236](https://github.com/nech-ai/nech/pull/236) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-61 | **TypeScript 7 (the native compiler) is the TypeScript every package uses.** The root `catalog` pins `typescript` 7.0.2; `tsc --noEmit` type-checks every package and `next build` 16.4 type-checks both Next apps on it. A package that needs the JavaScript compiler API pins its own version with a reason. | 2026-10-08 | session B01/S1 | root `package.json` `catalog` | B01/S1 |
| DS-62 | **turbo never writes into `AGENTS.md`.** Root `turbo.json` sets `"agentGuidance": false`, because turbo ≥ 2.11 appends a managed guidance block to `AGENTS.md` when it detects an agent; the trap is in `AGENTS.md` §9. | 2026-10-08 | session B01/S1 | `turbo.json`; `AGENTS.md` §9 | B01/S1 |
| DS-63 | **`sharp` is stubbed; libvips never enters the lockfile.** Root `overrides` maps `sharp` to `tooling/stubs/sharp` (`@nech/sharp-stub`, Nech's own code under `NOTICE.md` §1 — `"license": "UNLICENSED"` — throws if loaded; a lockfile and licence measure, not a detector: Next's `/_next/image` catches that throw and serves the original image unoptimised, with no log line, in `next dev` and `next start`, so the message surfaces only where Next calls `sharp` with no fallback, such as blur placeholders in a webpack `next build`), because Next's optional `sharp` pulls LGPL-3.0-or-later libvips binaries that ADR 0001 D4 refuses without exception. The Next apps run on Vercel, whose image optimiser does not use `sharp`, and Nech never optimises images in-process — this row is that rule's source; ADR 0002 rows 10–11 already refuse `next/image` on the dashboard and custom image loaders, because logos are third-party marks. A Block that needs in-process image work raises it as a decision first. | 2026-10-08 | session B01/S1 | root `package.json` `overrides`; `tooling/stubs/sharp/` | B01/S1 |
