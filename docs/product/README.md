# docs/product — the spec of record for Nech

**What:** the index of the documents a session builds from — the programme, the words, the domain model, the block briefs and the registers — and the rule that binds them. **Why:** Nech is built by agent sessions that start cold; the planning transcript, the workflow journal and chat history are not available to them, so everything a session needs to build a block must be in these files or in the GitHub issue it was handed. **How:** read the first table in order once, then the brief you were handed; cite decisions as `D12` (the plan table, mirrored in `decision-log.md`) and `ADR 0003 D2`; when a brief cannot answer a question, fix the brief in the same PR.

**The rule: a session must be able to work from these files with no access to chat history.** GitHub issues are the only register (map issue labelled `wayfinder:map`; blocks = milestones; sessions = issues labelled `block:B<nn>`); `docs/product/` is the spec of record; nothing lives only in a transcript, a scratchpad or an agent's memory (D65).

| Read first | Purpose |
|---|---|
| [`../../AGENTS.md`](../../AGENTS.md) | Entry point: pointers, commands, ports, standing rules, traps, canonical session and resume prompts (`CLAUDE.md` is its symlink, D52) |
| [`programme.md`](./programme.md) | §1 rationale · §2 waves W0–W5 × lanes A/B/C + spine · §3 coordination (schema bands, routers, append-only files, stack lanes, minute decades) · §4 milestones M0–M6 (M4 = the owner uses Nech daily, committed 2027-01-22 by DZ-83; Date and Forecast columns) · §5 block ledger B01–B34 + B22b (copied from the briefs) · §6 ticket map · §7 registers (GitHub issues, never markdown tables) |
| [`glossary.md`](./glossary.md) | The ubiquitous language — Term · Identifier · Meaning · Aliases to avoid; the aliases are forbidden words gated by `docs:check` |
| [`domain/context-map.md`](./domain/context-map.md) | The fourteen bounded contexts, their tables and packages, lane-reserved schema and router ranges, and the arrows between them |
| [`domain/model.md`](./domain/model.md) | Entities with key fields, design rules, invariants I1–I28, the Sankey / transfer / recurring / dedup / FX rules |
| [`sessions.md`](./sessions.md) | How to run one session end to end: §0 canonical prompts (implement, resume, spine PR, board), §2 worktree and lane stack, §3 session CLI, §4 step order and gates, §5 PR conventions with the D55 / D64 / D65 rules, §7 hand-off, §9 release checklist (replaces a wave exit) |
| [`../../REVIEW.md`](../../REVIEW.md) | How a PR of each kind is reviewed; persona pairs; write path vs read path; hand-off acceptance; merge rules |
| [`../../.github/PULL_REQUEST_TEMPLATE.md`](../../.github/PULL_REQUEST_TEMPLATE.md) | The PR body: `Part of #<issue>` · Gate · Screens · Doors · Hand-off, with the D55 / D64 / D65 rules word for word |

| Then by area | |
|---|---|
| [`blocks/`](./blocks/) | One brief per block, `B01 … B35` and `B22b`: At-a-glance · Goal · Contracts · S1..Sn (Scope / Files / Gate / Hand-off, each step a checkbox) · Open questions · session log. B01–B06 (W0) are complete; B07–B35 are stubs (At-a-glance + Goal) that the board expands at least five working days before their wave's forecast Window (programme §2, DZ-83) — B35, which has no wave, at least five working days before its trigger starts it (DZ-86) |
| [`decision-log.md`](./decision-log.md) | Settled decisions DZ-n (DZ-1…DZ-72, one per plan decision D1–D72, and DZ-73…DZ-84, the grilling questions the owner delegated on 2026-10-08) with owner, date, status and landing block; open questions with their default |
| [`../adr/README.md`](../adr/README.md) | ADR index 0001–0022 (number · claim · status · lands · contexts) and the next free number; ADR 0010 is the process |
| [`domain/events.md`](./domain/events.md) | Integration-event catalogue (`<context>.<past-tense>`) |
| [`design-system.md`](./design-system.md) | Tokens, Geist / Geist Mono, lucide, 6px radii, gates (token mirror, contrast, raw palette, `StatusChip`), the `/design-system` gallery, brand (D24, D51, D61) |
| [`module-map.md`](./module-map.md) | Connection and plan states; "not enabled" ≠ £0 |
| [`pending/README.md`](./pending/README.md) | Register fragments: a session writes its block's `programme.md` §5 status line and any new `DS-n` rows to `pending/<branch-slug>.md`, numbered from its stack lane's id block; the board's docs PR folds them with `registers:fold` |
| [`../DEPLOYMENT.md`](../DEPLOYMENT.md) | §1 topology and sizing · §5 per-runtime secrets (Fly / Vercel / Trigger / CI), enforced by the env-inventory gate |
| [`../RUNBOOK.md`](../RUNBOOK.md) | §local ports (D63), seed and personas · §supabase hosted checklist and auth-template push · §stack:new lane stacks · §saltedge, §plaid, §resend · §backup restore drill · §incident |
| [`../../NOTICE.md`](../../NOTICE.md) | Dependency licences that require notice, the dependency-licence allowlist (`tooling/licenses.ts`, D71) and the bank/merchant logo and trademark non-affiliation notice |

Conventions: British English; kebab-case filenames; every document opens with **What / Why / How**; one page where possible (block briefs ≤ 2 pages, `AGENTS.md` ≤ 300 lines); glossary terms word for word and never their forbidden aliases; every stored field has a documented purpose (D68); identifiers in backticks; tables over prose; no narrative history — a register row, not a paragraph; every table, door, scope, event and gate named here must exist in a block brief that creates it. The approved plan and the workflow journal under `~/.claude-cad/` are inputs to these files, never a substitute for them.
