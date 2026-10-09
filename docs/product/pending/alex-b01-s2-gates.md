# Pending register rows — `alex/b01-s2-gates`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B01 | in progress (S2) — [#238](https://github.com/nech-ai/nech/pull/238) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-64 | **Gate controls are built at runtime, never committed.** Every planted control in `tooling/*.test.ts` writes its tree into a temporary directory at test time — a git repository wherever the gate lists files through git; the licences gate reads `bun.lock` and `node_modules` instead, so its trees are plain directories — so no committed fixture carries a forbidden spelling and `tooling/__fixtures__/` holds nothing. No scan of the real tree meets a control's spelling: never-build's test assembles its code and SQL spellings from parts, never-name's tokens are random, and `tenant-alias.test.ts`, which spells its aliases literally, is skipped by its own real-tree scan (`SELF`) — B03/S1 carries that skip over when it folds the check into `forbidden-words`. | 2026-10-09 | session B01/S2 | `tooling/*.test.ts`; B01 brief | B01/S2 |
| DS-65 | **never-name reads paths too and never prints one that would leak a word.** Besides file contents it hashes every token of every listed path; a hit in a path, or a content hit in a file whose path holds any listed token — as a word or inside a longer one — is reported as `path #<n>` with the `git ls-files -co --exclude-standard \| sed -n '<n>p'` command that prints it, never as the path. | 2026-10-09 | session B01/S2 | `tooling/never-name.ts`; ADR 0001 §D2 | B01/S2 |
| DS-66 | **The licences gate judges an all-platform install.** `--check` and `--write` run `bun install --frozen-lockfile --os=* --cpu=* --ignore-scripts` in a temporary copy of the manifests and lockfile, and read the integrity-checked lock-pinned tarball of any entry no platform installs (cached on disk by integrity), so every platform binary is judged and macOS and Linux render the same `NOTICE.md` §2.2; a cold cache needs the registry and fails closed offline; `--local` judges the checkout's own `node_modules`, table only, and says it is not authoritative. | 2026-10-09 | session B01/S2 | `tooling/licenses.ts`; ADR 0001 §D4 | B01/S2 |
| DS-67 | **Never-build rows 3 and 10 carry extra spellings of the same shapes.** Row 3's `sql` pattern also matches quoted and `if not exists` table names; row 10 also refuses `next/legacy/image` and a dynamic `import("next/image")` in `apps/dashboard/**` and `packages/ui/**`. | 2026-10-09 | session B01/S2 | `tooling/never-build.txt`; ADR 0002 §D1 | B01/S2 |
| DS-68 | **A repository-wide gate is never cached.** `tooling/turbo.json` sets `test.cache: false`, because turbo hashes a task by its own package's files and the gates in `tooling` read the whole repository; `AGENTS.md` §9 carries the trap. | 2026-10-09 | session B01/S2 | `tooling/turbo.json`; `AGENTS.md` §9 | B01/S2 |
