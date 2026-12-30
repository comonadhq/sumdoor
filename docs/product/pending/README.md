# Pending register rows — fragments, id blocks and the fold

**What:** where a session writes the two things every session must report that would otherwise land on the same line of the same file: its block's [`programme.md`](../programme.md) §5 status line and any new [`decision-log.md`](../decision-log.md) `DS-n` row. One file per branch, `docs/product/pending/<branch-slug>.md`, ids numbered from the id block the board allocated to the session's **stack lane**. The board's daily docs PR folds every fragment on `main` into the two registers and deletes it. **Why:** three concurrent lanes each append to §5 and the decision log; every squash merge makes the other open PRs dirty and each merge of `main` into them costs a full CI run — a file no other branch touches cannot conflict (`D14`). Defects and hidden work are GitHub issues ([`programme.md`](../programme.md) §7), so they never need a fragment. **How:** the rules below; `bun run docs:check` (B03) enforces the shape, the id blocks and uniqueness across `main` and this directory.

## The rule

1. **A session PR never edits `programme.md` §5's Status column or `decision-log.md` directly.** It writes `docs/product/pending/<branch-slug>.md`, where the slug is the branch name with `/` as `-` (`alex/b07-s2-queries-minor-units` → `alex-b07-s2-queries-minor-units.md`). One file per branch; `bun run session handoff` scaffolds it if missing.
2. **A fragment carries at most three sections**: `## programme.md §5` — the block's status line, one row, replacing that block's Status cell at the fold; `## decision-log.md` — new `DS-n` rows; and the optional prose `## AGENTS.md current wave` note (rule 5). A plan decision (`DZ-n`) is never written by a session; it is the board's, from a closed `decision` issue.
3. **Ids come from your stack lane's block, never from "the next free id".** The stack lane is your worktree's `bun run stack:new` key — `a`, `b`, `c` or `ops` (`tooling/stack/lanes.ts`), printed in your `.env`'s first lines. A lane's sessions share its block and run one after another on one worktree: take the lowest id your lane's earlier sessions have not used (their fragments are on their pushed branches until the fold). Write an id as a citation does — `DS-7`, never `DS-007`: the gates compare ids as numbers. A lane whose block is used up asks the board; it never borrows.
4. **An amendment in place stays in your PR.** Closing or re-scoping a `DS` row already on `main`, or correcting a §5 cell other than Status (title, estimate, depends-on), edits one line that is not a table's tail — it is not the conflict this directory removes.
5. **What stays in each session PR**: the brief's session log and ticked checkboxes (`D65`), ADR `Landed:` lines, `AGENTS.md` traps when measured. What a session PR **never** edits: the §5 `Totals:` sentence (derived by `docs:check`'s `ledger` leg) and the `AGENTS.md` §1 *Current wave* line (the board's docs PR only). A note for that line goes into the fragment's `## AGENTS.md current wave` section for the board to copy by hand; that section is prose, claims no id and is never folded.
6. **Migrations take your stack lane's minute decade** (skill `db-migration`): `a` 10–19 · `b` 20–29 · `c` 30–39 · `ops` 00–09, seconds `00`, any hour, with a `-- stack lane: <key>` header line that `docs:check`'s `migration versions` leg compares with the version. Your lane's earlier sessions share the decade: take a date-hour-minute none of their open branches holds, as rule 3 says for ids.

## A fragment

The title names the branch, the second paragraph the stack lane; the §5 table is `Block | Status` (the fold replaces that block's Status cell) and the `DS` table copies the decision log's header row exactly, so the fold is a line move.

```markdown
# Pending register rows — `alex/b07-s2-queries-minor-units`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B07 | in progress (S2) — [#41](https://github.com/comonadhq/sumdoor/pull/41) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-7 | **`effective_date` is a generated column, never written.** `coalesce(authorized_date, booked_date)` in SQL so no door can set it; ADR 0012 cites it. | 2026-11-03 | session B07/S2 | `packages/supabase/supabase/schemas/12_transactions.sql` | B07/S2 |

## AGENTS.md current wave

Prose the board copies by hand (the fold prints it and never writes it).
```

`docs:check` reds a fragment whose name is not its title's branch slug, whose branch is not a session branch (`alex/b<nn>-s<m>-…` or `alex/s0-…`), whose stack lane is missing or unknown, that carries a heading other than those three or one of them twice, whose table header differs from the shape above, whose §5 row names a block that is not in `programme.md` §5 or a status outside `not started | in progress (S<n>) | merged`, whose `DS` row's Date cell carries no `YYYY-MM-DD`, whose id carries a leading zero or lies outside every block below for its lane, or that is empty — and any `DS` id that appears twice across `decision-log.md` and this directory, compared as numbers.

## The fold (the board's daily docs PR)

1. On a branch from `origin/main`, run `bun run registers:fold` — a **dry run**: it checks every fragment, prints each §5 status change and each `DS` row with the line it would follow, and prints each `## AGENTS.md current wave` note. It refuses, naming the row, on any fragment problem, an id already in the register, id blocks below that overlap, or a stray file here that is not a fragment — and writes nothing.
2. Run `bun run registers:fold --write`: each §5 status line replaces its block's Status cell in `programme.md`; each `DS` row is inserted into the decision log's session-decision table (`## 6. Session decisions (DS-n)`, created with §1's header row by the first fold that carries a `DS` row) after the row with the largest smaller id; the fragments are deleted. Copy the current-wave notes into `AGENTS.md` §1 by hand.
3. Allocate the next blocks — append one row per stack lane to the table below; never edit or delete a row a fragment may still use, and never overlap another row — then `bun run docs:check` and open the docs PR (`S0 — Board <date>: …`).

Every fragment on `main` belongs to a merged branch (a fragment reaches `main` only by its branch's merge), so the fold takes them all.

## Id blocks

Appended by the board's docs PR; a row is never edited once a fragment may use it, and blocks never overlap. A fragment's `DS` ids must lie inside a block recorded here for its stack lane. `DZ-1 … DZ-72` are the plan's decisions (`D1`–`D72`) and belong to the charting docs commit and the owner's decision rounds that followed it; the board's own `DS` rows take the gap no lane holds.

| Allocated | Stack lane | DS ids | Note |
|---|---|---|---|
| 2026-10-08 | `a` | DS-1–DS-20 | first block, handed out by the charting docs commit so no W0/W1 session waits on a fold |
| 2026-10-08 | `b` | DS-21–DS-40 | first block |
| 2026-10-08 | `c` | DS-41–DS-60 | first block |
| 2026-10-08 | `ops` | DS-61–DS-80 | first block (spine sessions and B01–B06) |
| 2026-10-08 | board | DS-81–DS-100 | the board's own rows, written straight into the register by its docs PR, never through a fragment |
| 2026-10-09 | `ops` | DS-101–DS-120 | second ops block; allocated by the board on 2026-10-09 because B02/S3 reached DS-80 |
| 2026-10-11 | `ops` | DS-121–DS-160 | third ops block; allocated by the board on 2026-10-11 with eight ids left in the second, because one session (B02/S4) took ten |
| 2026-10-21 | board | DS-161–DS-200 | second board block; allocated by the board's B08–B13 settle because the first block ends at DS-100 |
| 2026-12-24 | `a` | DS-201–DS-240 | second lane `a` block; allocated at the 2026-12-24 fold because B05/S1–S2 filled DS-1–DS-20 |
| 2026-12-24 | `b` | DS-241–DS-280 | second lane `b` block; allocated at the 2026-12-24 fold because B06/S1 filled DS-21–DS-40 |
| 2026-12-24 | `ops` | DS-281–DS-320 | fourth `ops` block; allocated at the 2026-12-24 fold with 11 ids left in DS-121–DS-160 after B07/S3 (DS-149) |
| 2026-12-28 | `a` | DS-321–DS-360 | third lane `a` block; allocated at the 2026-12-28 fold with 8 ids left in DS-201–DS-240 after B09/S6 (DS-232) |
| 2026-12-28 | `c` | DS-361–DS-400 | second lane `c` block; allocated at the 2026-12-28 fold because B09/S7 filled DS-41–DS-60 |
| 2026-12-28 | `ops` | DS-401–DS-440 | fifth `ops` block; allocated at the 2026-12-28 fold with 3 ids left in DS-281–DS-320 after T36 (DS-317) |
| 2026-12-30 | `b` | DS-441–DS-480 | third lane `b` block; allocated at the 2026-12-30 fold with 11 ids left in DS-241–DS-280 after B21/S6 (DS-269) |

The next block per lane is allocated beside the first fold that finds a lane within ten ids of its ceiling; a lane with two blocks spends the older first (rule 3).
