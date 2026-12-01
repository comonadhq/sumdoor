Part of #<issue>

<!--
What: the body every Sumdoor session PR carries. Why: a reviewer, the gates and a resuming agent read the
same first line and four sections, so nothing about the session lives only in a transcript. How: keep the first line
exactly as above, plain and unformatted (`Part of #<the session issue>`), fill each section, delete
nothing; procedure in docs/product/sessions.md, review in REVIEW.md.

The three standing rules, word for word as in AGENTS.md §6, REVIEW.md §0 and docs/product/sessions.md §5:

- **PR conventions (`D55`).** Branch `alex/b<nn>-s<n>-<slug>` (spine: `alex/s0-<slug>`); title `B07/S2 — <what becomes true>` (spine: `S0 — …`); body first line a plain `Part of #<issue>`, never `Closes` / `Fixes` / `Resolves` (`tooling/merge/safe-merge.sh` refuses closing keywords); body sections Gate · Screens · Doors · Hand-off (`.github/PULL_REQUEST_TEMPLATE.md`); one session per PR; draft first, marked ready only when the hand-off checklist is ticked; squash only through `safe-merge.sh` on a green `check` of the exact tree with every thread resolved (until B03/S5 lands it, the W0 bootstrap in `docs/product/sessions.md` §0); batches through `tooling/merge/merge-queue.sh`.
- **Screenshots (`D64`).** `bun run shots --routes <routes>` captures light + dark × desktop 1440 + mobile 390 of every touched route on the lane stack with seeded synthetic data into `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png` (≤ 300 KB each), committed on the PR branch; CI's `screenshots` job renders them as an artefact and `screenshots-publish` (definition from `main`, so PR code never holds the bucket key) uploads them to the public bucket `pr-screenshots/<pr>/<sha>/…` and upserts one `## Screenshots` comment with a before (`main`) / after grid; gate `pr-screenshots` (`check.yml` leg and `safe-merge.sh` refusal) refuses a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` without ≥ 1 changed screenshot and that comment, unless it carries the GitHub label `no-ui-change` and a `no-ui-change: <reason>` line in the body; the body's `## Screens` section lists the routes shot.
- **Session lifecycle (`D65`).** State lives in GitHub and git, never in a transcript or a scratchpad. `bun run session start B<nn>/S<n>` claims the issue (assignee + comment `started by <runtime> <session-url> on lane <x> at <ts>, branch <name>`) and creates **and pushes** the branch; `bun run session checkpoint "<step>"` commits `wip(B<nn>/S<n>): step <k> — <step>` with the `Claude-Session:` trailer, pushes, ticks that step's box in the brief's `### S<n>` and comments on the issue — the first checkpoint opens the draft PR; `bun run session handoff` appends the five-line session-log row to the brief and posts `## Hand-off` on the PR and the issue; `bun run session resume B<nn>/S<n>` prints the claim, ticked steps, last commit, `check` status, open threads and the next unticked step — never redo a ticked step; `bun run session stale` allows takeover, with a comment, of a claim with no commit or comment for > 24 h; gate `session-log` refuses a non-draft PR without ≥ 1 checkpoint comment and the log row.
-->

## Gate

<!-- The brief's Gate line(s) this session proves — one bullet each, with the command and its result.
     Every UI block's gate cites the screenshots gate (D64). -->

-

## Screens

<!-- D64. Routes shot with `bun run shots --routes <routes>`: light + dark × desktop 1440 + mobile 390,
     committed under apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png (≤ 300 KB each).
     CI's `screenshots` job uploads them and upserts the "## Screenshots" comment with a before/after grid.
     Persona review attaches ALLOW/DENY pairs the same way; interaction GIFs are optional.

     No-ui-change rule: a non-draft PR that touches apps/dashboard, apps/website, apps/docs or packages/ui
     must add or change at least one screenshot and carry the "## Screenshots" comment — or carry the
     GitHub label `no-ui-change` and add a line of its own below the list, written as
     "- no-ui-change: " followed by the real one-line reason. The pr-screenshots gate needs both the label
     and that line, and refuses an empty reason or a placeholder in angle brackets. A PR that touches none
     of those paths writes "n/a — no UI paths touched" here. -->

- Routes:
- Persona pairs (ALLOW / DENY):

## Doors

<!-- Every new or changed procedure on all four doors, or its portal-only reason:
     `tRPC name · REST method+path · MCP tool · CLI command · scope`. Snapshots regenerated; parity clean. -->

-

## Hand-off

<!-- What the next session needs; what stays stubbed (`// TODO(B07/S3)` + hidden-work issue);
     the session log row appended to the brief (sessions.md §8); the pending fragment path
     (docs/product/pending/<branch-slug>.md). The checklist is sessions.md §7 — tick it there and here. -->

- Next session starts with:
- Stubbed:
- Session log: appended to docs/product/blocks/B<nn>.md
- Fragment: docs/product/pending/<branch-slug>.md
- [ ] docs/product/sessions.md §7 hand-off checklist ticked
