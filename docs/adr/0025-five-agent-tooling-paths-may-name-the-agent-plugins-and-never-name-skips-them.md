# 0025 — Five agent tooling paths may name the agent plugins and hold their MIT notices, and `never-name` skips them; every other file and every commit message stays Sumdoor-only, the agent docs send agent skills to Sumdoor's register and session flow, keep patterns cover Sumdoor's three comment forms and a new header takes two lines at most, and `pr-review-hardening` keeps every DZ-87 option over one profile

- **Status:** Proposed · lands W0 spine (B03/S1: §D1's skip inside the `never-name` leg of `docs:check`, and the `forbidden-words` leg over `docs/agents/`)
- **Date:** 2026-10-18
- **Deciders:** Alex (owner)
- **Implements:** DZ-88 (only the agent tooling paths can name the agent plugins)
- **Amends:** 0001 — ADR 0001 D1 and D2, for the five paths of §D1 only. Those paths can name the agent plugins, hold the MIT notices of the text they quote and take their text from the agent tooling writer. The `never-name` leg skips them. The other decisions of ADR 0001 do not change.
- **Amended by:** 0026 — candidate evidence ownership; the five tooling paths and generated settings stay unchanged; 0027 (DZ-95) — §D4: a run with only non-Critical blocking findings after two iterations gets one targeted re-check, not the board
- **Builds on:** 0001 (D1 the origin rule, D2 the naming rule, D3 `NOTICE.md`), 0010 (D6 changing a decision), 0024 (the `## Hardening <n>` record of DZ-87)
- **Landed:** in part · B03 — §D1's skip inside the `never-name` leg of `docs:check`, and §D2's `forbidden-words` leg over `docs/agents/` (B03/S1); W0 spine — §D1, §D2, §D3 and §D4 (this record's PR, 2026-10-18)
- **Context:** — (programme-wide)

## Context

**What:** where the files of the agent plugins live in the repository, what those files can name and hold, and which gates read them. **Why:** the sessions that deliver Sumdoor (D52, D53) load shared rules, agent skills and a review loop as files in the repository. Those files name the plugins they come from and hold the MIT notices of the text they quote. One writer outside this repository writes them from its own source. ADR 0001 D2 forbids the names and the notices, and ADR 0001 D1 forbids text that comes from another repository. ADR 0001 has a `Landed:` line, so ADR 0010 D6 puts the change in a new record. **How:** five paths hold those files, and only they can name the plugins (§D1). The agent docs send agent skills to the Map, its sub-issues and the session claim (§D2). Keep patterns cover Sumdoor's three comment forms, and a new header takes two lines at most (§D3). `pr-review-hardening` keeps every DZ-87 option, with its settings in one profile (§D4).

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| ADR 0001 D2: no attribution file, no third-party source licence text, and no other codebase named in docs, code, comments, file names or commit messages; `never-name` reads every git-tracked text file | `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:38` | the files of §D1 need this amendment; commit messages stay under ADR 0001 D2 |
| ADR 0001 D1: nothing is ever synced from another repository; its Forbidden line names copying files from another codebase | `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:34`, `:79` | the writer that writes the files of §D1 from its own source needs this amendment |
| ADR 0001 carries `Landed: in part · B01 — §D1` | `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:11` | ADR 0010 D6 allows an in-place rewrite only for a record no session has built (`docs/adr/0010-adr-process.md:69`), so the change is this record |
| The rows this record amends: DZ-6 (GitHub issues the only register), DZ-52 (one `.claude/skills` directory), DZ-70 (no upstream), DZ-71 (no attribution files), DZ-72 (the docs describe Sumdoor only), DZ-87 (`.claude/skills/pr-review-hardening/SKILL.md` is the review control), DS-65 (`never-name` hashes every token of every listed path) | `docs/product/decision-log.md:18`, `:64`, `:82`, `:83`, `:84`, `:99`, `:269` | each row's *Recorded in* gains `amended by DZ-88` (`docs/product/decision-log.md:235`) |
| `never-name` lists every path of `git ls-files -co --exclude-standard` and skipped `bun.lock` and binary files before this record | `tooling/never-name.ts:11`, `:15`, `:92` | §D1's skip is its second path rule, `AGENT_TOOLING_PATHS` (`tooling/never-name.ts:16`) |
| `tooling/never-name.sha256` holds five hashes, and none is a token of the agent plugins; the docs of record and `tooling/never-name.ts` cite the five path strings, so a token that one of them holds cannot be listed without a red leg | `tooling/never-name.test.ts:21-27`; `sha256` of each token, 2026-10-18 | review, not the gate, holds §D1 outside the five paths (Open questions) |
| The `licenses` leg stages `bun.lock`, the package manifests that the root `workspaces` globs name and the in-repo install sources, and it also reads `NOTICE.md` | `tooling/licenses.ts:1109-1180`, `:1328-1331` | it reads no file under §D1's paths, so it skips them with no change |
| Each file that the agent tooling writer writes is under §D1's paths | `jq -r '.managed[]' .astack/profile.json` on the tree this record merges | §D1's list covers every file it writes |
| The Map is the one issue labelled `wayfinder:map`; a wayfinder ticket is its sub-issue; a session issue sits in its block milestone, claimed by assignee and comment, and the board closes it; a research ticket is claimed with `AFK research started`; a decision closes with a `DZ-n` row | `docs/product/programme.md:192-196` | §D2's claim lines |
| `bun run session` is not on `main`; B03/S4 lands it, and until then a W0 session claims by hand in its shape | `package.json:28-39`; `docs/product/sessions.md:64` | §D2 names both |
| `needs-triage`, `needs-info`, `ready-for-agent` and `ready-for-human` were missing until this record's PR created them on 2026-10-18; `bug`, `defect`, `enhancement`, `wontfix` and the five `wayfinder:*` labels exist | `gh label list -R comonadhq/sumdoor`, before and after the four `gh label create` commands of 2026-10-18 | §D2 creates the four and maps the bug role to `defect` |
| The agent doc for the register and the always-on rules that the sessions load are agent tooling files | `docs/agents/issue-tracker.md` and `.claude/rules/standards/` in `jq -r '.managed[]' .astack/profile.json` | §D2: the Sumdoor rules win over those files |
| A schema, migration or pgTAP file names its context in its leading comments; a migration's first line is `-- stack lane: <key>`; a migration claims its schema files with `Hand-written from schemas/…` in the same leading block; a stub carries `// TODO(B<nn>/S<m>)` | `REVIEW.md:33`; `tooling/supabase-layout.test.ts:69`, `:71`, `:79-80`, `:162-169`, `:198-199`, `:243-246`, `:334-337`; `docs/product/programme.md:216`; `docs/product/sessions.md:212` | §D3's keep patterns and two-line header |
| The comment rules that the sessions load and the keep patterns of the agent tooling are agent tooling files | `.claude/rules/standards/coding.md`, `.claude/rules/standards/comments.md` and `.astack/profile.json` in `jq -r '.managed[]' .astack/profile.json` | §D3 decides only the three Sumdoor forms and the header shape |
| `tooling/pr-metrics.ts`, `never-build.ts`, `never-name.ts` and `licenses.ts` are on `main` since B01/S2 (PR #238) | `git ls-tree origin/main tooling/`; `docs/product/programme.md:129` | §D4 marks none of these gates optional |
| `tooling/merge/safe-merge.sh` is not on `main`; B03/S5 lands it, and until then the session merges by the W0 merge row with `gh pr merge <n> --squash --match-head-commit <head-sha>` | `git ls-tree origin/main tooling/merge` (empty); `git show origin/main:docs/product/sessions.md`, line 66 | §D4's merge command, which this record's PR adds with its subject and body to `REVIEW.md` §6, `docs/product/sessions.md` §0 and `AGENTS.md` §10 |
| The repository squashes with the title `COMMIT_OR_PR_TITLE` and the message `COMMIT_MESSAGES` by default | `gh api repos/comonadhq/sumdoor`, 2026-10-18 | §D4's merge command sets the subject and the body itself |

## Decisions

### D1 — Five agent tooling paths may name the agent plugins and hold their MIT notices; every other file and every commit message stays Sumdoor-only

Implements DZ-88. It amends ADR 0001 D1 (D1 as amended by DZ-70) and ADR 0001 D2 (D9 as amended by DZ-71 and DZ-72) for these paths only. It also amends D52 (DZ-52), because agent tooling now lives outside `.claude/skills` too.

| Agent tooling path | Holds |
|---|---|
| `.claude/rules/standards/` | the coding, comment and agent-skill rules that the sessions load |
| `.claude/skills/pr-review-hardening/SKILL.md` | the review stub (§D4) |
| `.claude/pr-review-hardening.profile.md` | the review settings (§D4) |
| `.astack/` | the settings of the agent tooling (`profile.json`, with the keep patterns of §D3) and `NOTICE`, the MIT copyright and permission notices |
| `docs/agents/` | the agent docs (§D2) |

A path that ends in `/` covers every file under that folder. Each other path is one file. A file under these paths can name the agent plugins and hold the MIT notice of the text it quotes. The agent tooling writer writes each of these files from its own source. A change to one of them is made at that source and written again, never by hand.

Every other tracked file stays Sumdoor-only under ADR 0001 D2. That covers product code, tests, tooling, `.github/`, `NOTICE.md` and the docs of record: `AGENTS.md`, `REVIEW.md`, `README.md` and `docs/**` outside `docs/agents/`. Every commit message, the PR title, the PR body and the squash commit on `main` stay Sumdoor-only too. A commit of the agent tooling writer is no exception: its subject, its body and its trailers stay Sumdoor-only. The docs of record, this record, `tooling/never-name.ts` and its test cite the five paths only as paths.

The notices in `.astack/NOTICE` are not dependency notices. They get no `NOTICE.md` §2.1 row and no `VENDORED` row, and `NOTICE.md` stays as ADR 0001 D3 says. `.claude/settings.json` is not an agent tooling path, so no tracked file wires the agent plugins in.

`tooling/never-name.ts` skips the five paths in its path scan and in its content scan, and it prints how many agent tooling files it skipped. A path hit in another file keeps its position in the full git listing. The `licenses` leg reads no file under these paths (Verified today), so it skips them with no change. `tooling/never-name.sha256` lists no token of the agent plugins, so review holds the rule outside these paths (`REVIEW.md` §4.6, Open questions). A sixth path needs a new record.

### D2 — The agent docs send agent skills to Sumdoor's register and session flow through the Map, its sub-issues and the session claim

Implements DZ-88. It amends D6 (DZ-6) only by the agent docs and four labels, and GitHub issues on `comonadhq/sumdoor` stay the only register. `docs/agents/issue-tracker.md` is the agent doc for the register (`AGENTS.md` §2). An agent skill follows these Sumdoor rules. Where that file differs from them, the Sumdoor rule wins:

- The Map is the one issue with the GitHub label `wayfinder:map`.
- A wayfinder ticket is a sub-issue of the Map with one `wayfinder:<type>` label and native *blocked by* dependencies. A session claims it as its assignee.
- A research ticket also gets the comment `AFK research started` (`docs/product/programme.md` §6).
- A session claims a session issue `B<nn>/S<n>` with `bun run session start B<nn>/S<n>`. Until B03/S4 lands that command, the session claims by hand in its shape (`docs/product/sessions.md` §0). The claim is the assignee, the `started by` comment and the pushed branch.
- A `decision` issue is the owner's, and the board closes it with its `DZ-n` row (`docs/product/programme.md` §6).
- A Sumdoor spec is a brief or an ADR (DZ-1, `AGENTS.md` §2), and GitHub issues hold the work.
- A decision issue also holds its decide-by date (`docs/product/programme.md` §6). A defect title states what is wrong and how it was measured (`docs/product/programme.md` §7).
- A Sumdoor PR serves one session, and `REVIEW.md` §0 returns a PR that breaks this rule unreviewed (D55).

The triage roles of `docs/agents/triage-labels.md` use GitHub labels, and the role for a bug uses the `defect` label. This record creates the four missing labels: `needs-triage`, `needs-info`, `ready-for-agent` and `ready-for-human`. `docs/product/programme.md` §6 lists them. A triage label adds to the registers of `docs/product/programme.md` §7 and replaces none of them. A defect still carries `defect` and `block:B<nn>`, a stub carries `hidden-work` and a decision carries `decision`.

`docs/agents/` is in the `docs` scope of the `forbidden-words` leg (`docs/product/glossary.md` §Forbidden words), with no exemption.

`AGENTS.md` and `docs/product/sessions.md` decide the Sumdoor session flow over the rules under `.claude/rules/standards/`. That flow is the brief, the Map and `bun run session`.

### D3 — Keep patterns cover Sumdoor's three comment forms, and a new header takes two lines at most

Implements DZ-88. The comment rules that the sessions load are in `.claude/rules/standards/coding.md` and `.claude/rules/standards/comments.md`. Keep patterns in `.astack/profile.json` cover the `ADR NNNN` citation, the `Source:` line and three Sumdoor forms:

- the context header `-- Context: <context> · Block: B<nn>[/S<n>] · Band: NN–NN` of a schema, migration or pgTAP file (`tooling/supabase-layout.test.ts`)
- the first line of a migration, `-- stack lane: <key>`, with a lane key of `tooling/supabase-layout.test.ts`
- the session stub `// TODO(B<nn>/S<m>)` (`docs/product/programme.md` §7, `docs/product/sessions.md` §7)

A new header comment is two lines at most. So a new migration opens with `-- stack lane: <key>` and one context line. A migration that is written from schema files ends that context line with ` · Hand-written from schemas/NN_<name>.sql`, and each further file follows with ` and schemas/…`. `tooling/supabase-layout.test.ts` reads that header as the lane, the context and the claim of one leading block. A migration of reference data has no such claim, and it puts its `Source:` comment next to its values (ADR 0001 D6). A new schema or pgTAP file opens with the context line alone. Prose that follows such a header today moves to the brief, an ADR or a name.

A header that is already on `main` changes only when an edit touches it, and then it takes this shape. When one line of a two-line header is one of the three forms, review judges the other line (`REVIEW.md` §2.1).

### D4 — `pr-review-hardening` keeps every DZ-87 option, with its settings in one profile

Implements DZ-87 as amended by DZ-88. `.claude/skills/pr-review-hardening/SKILL.md` stays the review control that DZ-87 names. It is now a stub, and its settings are in `.claude/pr-review-hardening.profile.md`. `.claude/commands/pr-review-hardening.md` is removed, because the skill serves the same `/pr-review-hardening`. The stub and the profile keep each DZ-87 option. DZ-88 decides these changes:

- A run stops after two iterations, the owner's standing limit. A run that does not stop clean by then is an unclean stop under `REVIEW.md` §6.
- `supabase test db` runs on every PR, as in CI, and not only when `packages/supabase/` changes.
- Until B03/S5 lands `tooling/merge/safe-merge.sh`, the session merges with `gh pr merge <pr> --squash --match-head-commit <head-sha> --subject "<pr-title> (#<pr>)" --body-file <squash-body>`. The body file sits outside the clone. It holds the hardening line, `Part of #<issue>` and the session trailers, and it names no other codebase (`REVIEW.md` §6).

The `never-build`, `never-name` and `licenses` gates are never optional, because each script is on `main` since B01/S2. The rules that the earlier skill file added stay. These are test adequacy for each contract clause and the contract-coverage pass before hardening. They also include an answer to every review-bot thread before merge (`REVIEW.md` §6).

When B03/S5 lands `tooling/merge/safe-merge.sh`, the review settings change through the agent tooling writer, as §D1 says.

## Consequences

- Easier: the sessions load the same rules, skills and review loop, and each change to them happens once, at their source (§D1). `never-name` prints how many agent tooling files it skipped, so each run shows the exception.
- Harder: the five paths hold text that no session edits by hand. The docs of record name those paths and never name the plugins. A new migration header fits in two lines. A hardening run that needs more than two iterations goes to the board.
- Forbidden: a name of an agent plugin, or a third-party notice, in a tracked file outside §D1's paths. A name of an agent plugin in a commit message, a PR title, a PR body or a squash commit. A sixth agent tooling path without a new record. A tracked `.claude/settings.json` that wires the agent plugins in. A `NOTICE.md` or `VENDORED` row for the agent notices. A hand edit under §D1's paths.
- Migrations: none.
- Tests that prove it: `tooling/never-name.test.ts` (this record's PR, and the `never-name` leg from B03/S1) with the cases "the skip list is exactly ADR 0025 D1's five paths", "a token under each agent tooling path is skipped, and the same token one path outside reds", "a path hit after a skipped path keeps its position in git's listing", "the command prints how many agent tooling files it skipped" and "scans tracked text files and skips bun.lock and the agent tooling paths". `tooling/supabase-layout.test.ts` with the case "planted: a two-line migration header with the lane, the context and the claim passes (ADR 0025 D3)". `tooling/licenses.test.ts` shows that the behaviour of the leg does not change (B01/S2). Review holds §D1 outside the five paths, the header shape of §D3 and §D4 (`REVIEW.md` §0, §2.1, §4.6 and §6).
- Landed by: this record's PR, 2026-10-18. It lands §D1's skip in `tooling/never-name.ts` with its tests and the files under §D1's paths. It also lands §D2's four labels, §D3's keep patterns and two-line header case, and §D4's stub and profile. B03/S1 puts §D1's skip inside the `never-name` leg of `docs:check` and runs the `forbidden-words` leg over `docs/agents/`.

## Alternatives considered

- **Rewrite ADR 0001 D1 and D2 in place under an `Amended:` line.** Rejected: ADR 0001 has a `Landed:` line, and ADR 0010 D6 allows that form only for a record that no session has built.
- **Rewrite the rules and agent docs in Sumdoor's own words, with no plugin names and no notices.** Rejected: a copy by hand drifts from its source, and a copy that keeps the substance still owes the notice.
- **Keep the agent tooling out of git, in the settings of each machine.** Rejected: DZ-87 needs the review control at a tracked path, and a session on a fresh clone would run none.
- **Exempt `docs/agents/` from the `forbidden-words` leg as well.** Rejected: the owner exempted only `never-name` and the licences. The agent docs use the words of the glossary like every other doc.
- **Read the skip list from `.astack/profile.json` and not from `tooling/never-name.ts`.** Rejected: the list is the decision of this record, and a file that the writer controls can make it wider.
- **Let the commit of the agent tooling writer name the plugins on a PR branch.** Rejected: ADR 0001 D2 covers commit messages, and the owner kept that rule for every commit.

## Open questions

Each row carries its default and decide-by. A row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Ticket | Question | Default until decided | Decide by |
|---|---|---|---|
| — | Does `tooling/never-name.sha256` list tokens of the agent plugins, so that the gate and not only review holds §D1 outside the five paths? A token that one of the five path strings holds, or a word that Sumdoor's own docs use, cannot be listed, because the leg would then red on the docs of record and on `tooling/never-name.ts`. | No; review holds it (`REVIEW.md` §4.6) | owner · before B03/S1 (mirrored in B03's Open questions) |
| — | Can a PR comment or an issue comment name the agent tooling? Each `## Hardening <n>` comment and each post of an unclean stop prints the gate output, and the gates of `.claude/pr-review-hardening.profile.md` can name the agent tooling. §D1 covers tracked files, commit messages, the PR title, the PR body and the squash commit only. | Yes for the gate output that the review loop posts; a session names no agent plugin in a comment that it writes by hand | owner · before B03/S1 (mirrored in B03's Open questions) |
