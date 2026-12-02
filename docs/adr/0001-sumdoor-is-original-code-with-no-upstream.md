# 0001 — Sumdoor is original code with no upstream: no imported tree, no origin headers and no third-party code outside declared dependencies and the vendored shadcn/ui components; `NOTICE.md` carries ownership, dependency notices and the logo and trademark non-affiliation notice; a dependency-licence allowlist keeps copyleft out

- **Status:** Proposed · lands B01 (§D2's `never-name` leg, §D4's `licenses` leg and §D5's `forbidden-words` leg B03/S1; §D2's vendored components B06/S1)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D1, D9 (plan table) as amended by DZ-70, DZ-71, DZ-72 and DZ-79 (open-source posture); T1 (#125), closed 2026-10-08; G7 (#158), closed 2026-10-08 → DZ-79
- **Amends:** none — first record
- **Amended:** 2026-10-08 by DZ-70/DZ-71/DZ-72 — rewritten to its present claim: nothing is imported and there is no upstream (§D1); no origin headers, no attribution files and no other codebase named anywhere in the repository (§D2); `NOTICE.md` holds ownership and third-party notices only (§D3); the dependency-licence allowlist (§D4); the list of shapes Sumdoor does not build moved to ADR 0002; 2026-10-08 by DZ-72 — §D2's naming rule is held by the `never-name` leg (`tooling/never-name.sha256`); 2026-10-08 by DZ-71 — §D2 admits tool-generated permissive source vendored into `packages/ui` (the shadcn/ui components, MIT), listed in `NOTICE.md` §2.1 and in the `licenses` leg's `VENDORED` list, answering B06's open question 6; 2026-10-08 by DZ-79 — open-source posture settled (ADR 0020 D9): §D3's §1 Ownership row records it, the public-repository alternative is rejected and the G7 open question is closed
- **Amended by:** 0020 (DZ-79) — the open-source posture (hosted-only; `@sumdoor/cli` under MIT); 0024 (DZ-87) — §D4's approver: an `EXCEPTIONS` row is approved by the PR's `pr-review-hardening` reviewer and recorded in its `## Hardening <n>` comment, not by the owner in review; 0025 (DZ-88) — §D1 and §D2 for the five agent tooling paths of ADR 0025 D1, which the `never-name` leg skips; 0030 (DZ-102) — §D3's `NOTICE.md` §1 Ownership licence row (`AGPL-3.0` with optional commercial licensing from Comonad Limited; §D4's permissive third-party allowlist stays unchanged)
- **Builds on:** 0002 (the never-build list), 0010 (citation forms)
- **Landed:** in part · B01 — §D1 (B01/S1: the monorepo starts empty of external code — root workspace, `@sumdoor/tsconfig`, `apps/api`, `apps/dashboard`, `apps/website`, written new under `@sumdoor/*`); §D2 `never-name` test over contents and paths, §D3 `NOTICE.md` §2.1 rows and the generated §2.2, §D4 `tooling/licenses.ts` on an all-platform install (B01/S2); §D2's vendored shadcn/ui components in `packages/ui/src/components/`, their `VENDORED` row and their `NOTICE.md` §2.1 row confirmed from the registry's licence (B06/S1); B03 — §D2's `never-name`, §D4's `licenses` and §D5's `forbidden-words` legs of `docs:check` (B03/S1)
- **Context:** — (programme-wide; Platform owns `NOTICE.md`)

## Context

**What:** where Sumdoor's code comes from, what the repository may say about it, what `NOTICE.md` records, and how a dependency's licence is admitted. **Why:** Sumdoor is a closed, commercial, hosted product (D9); the only third-party terms it may carry are those of the packages it declares, and a session that cannot tell from the repository which obligations exist either over-complies (headers, attribution files nobody needs) or under-complies (a copyleft package arriving through a lockfile update nobody reads). **How:** one rule for origin (written to Sumdoor's own specifications, nothing imported), one rule for what the repository names (Sumdoor only), one `NOTICE.md` of record, and one allowlist checked by a test from the first dependency anyone adds.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| After T2's repo reset (an orphan `main`, DZ-5), `comonadhq/sumdoor` `main` holds the docs of record (`AGENTS.md`, `docs/`, `NOTICE.md`, `README.md`, `REVIEW.md`, `.github/`) and no application code | `ls <repo-root>` (2026-10-08) | B01 scaffolds the monorepo from nothing; there is no tree to import, rename or prune (§D1) |
| Sumdoor is closed, commercial and hosted (sumdoor.com), operated by Comonad Limited (UK) from a private repository | D9, D47 | `NOTICE.md` §1 reserves all rights and grants no licence (§D3) |
| The owner decided Sumdoor is written new to its own specifications with no upstream, carries no licence obligations beyond its declared dependencies, and that docs, code and comments name no other codebase | DZ-70, DZ-71, DZ-72 (`docs/product/decision-log.md` §1); T1 (#125) closed | §D1–§D2; this record has no `Needs:` line |
| The GPL family attaches source-disclosure duties a closed product cannot meet — on distribution (a browser bundle is distribution) and, in its Affero variant, on network use; SSPL extends them to offering the program as a service; BUSL restricts production use | the SPDX licence texts (`spdx.org/licenses`) | §D4 refuses them and never excepts them |
| Bun records every resolved package in `bun.lock`; each installed package's `package.json` declares a `license` value, usually an SPDX expression, sometimes none or `SEE LICENSE IN <file>` | `bun.lock`; the npm `package.json` `license` field | `tooling/licenses.ts` reads both and fails closed on a missing or non-SPDX value (§D4) |
| Merchant and Institution logos are third-party marks shown at identification size | ADR 0007 D5; D46 | `NOTICE.md` §3 carries the non-affiliation notice (§D3) |
| The `shadcn` CLI writes MIT-licensed component source from its registry into the repository instead of installing a package, and B06 generates the base components that way | the shadcn/ui documentation; B06 contracts (base components) | §D2 admits that source as vendored, listed and allowlist-checked (§D4) |

## Decisions

### D1 — Sumdoor is written to its own specifications; nothing is imported and there is no upstream

Implements D1 as amended by DZ-70. Every module is written new by the block that owns it, to the behaviour its brief and the ADRs describe, and meets Sumdoor's rules from its first commit: bigint minor units (ADR 0003), one Space per User (ADR 0004), strict types, tests, the glossary's vocabulary and the doors registry (ADR 0006). B01 is a fresh monorepo scaffold under the `@sumdoor/*` scope; no external source tree is imported, no `upstream` remote exists, and nothing is ever synced from another repository. Whatever informed a design, the brief states the behaviour, the contract, the algorithm and the target path, so a session builds it from the brief alone; a brief that cannot is a defect in the brief, fixed there first (`AGENTS.md` §10).

### D2 — No origin headers, no attribution files; the repository describes Sumdoor only

Implements D9 as amended by DZ-71 and DZ-72. No file carries an origin or attribution header, no manifest lists files by origin, no reference digest or third-party source licence text is committed, and there is no clean-room regime because nothing is derived. Docs, code, comments, file names, ADR titles, gate names, commit messages and `NOTICE.md` name no other codebase and cite no path inside one; a design is described by what it does ("zero-based envelope budgeting"), never attributed to another product. Third-party code enters Sumdoor as a declared dependency in a `package.json`, admitted by §D4, with one exception: tool-generated source under a permissive licence vendored into `packages/ui` — the shadcn/ui components the `shadcn` CLI writes into `packages/ui/src/components/` (MIT; B06/S1), owned and edited in-repo from then on. Vendored source is listed in `NOTICE.md` §2.1 with its licence and the notice it keeps — a dependency notice, never a header on a file — and in the `VENDORED` list of `tooling/licenses.ts`, judged by §D4's allowlist like a dependency; a vendored path without its §2.1 row fails the `licenses` leg, and nothing outside the allowlist is ever vendored. The `never-name` leg holds the naming rule mechanically: `tooling/never-name.sha256` lists tokens of codebases the docs must not name (DZ-72) as one SHA-256 per line — the owner adds a hash, never a word — and `tooling/never-name.test.ts` lowercases every git-tracked text file (`bun.lock` and binaries skipped), splits it on `/[^a-z0-9]+/`, hashes each token and fails on a match, printing `file:line` and the hash's first 8 hex characters, never the word; it lands standalone in B01/S2 and B03/S1 folds it into `docs:check`. The PR conventions (`docs/product/sessions.md` §5, "Sumdoor only") and the hand-off checklist (§7) hold this rule in review.

### D3 — `NOTICE.md` is the record of ownership and third-party notices

| Section | Holds | Kept current by |
|---|---|---|
| §1 Ownership | Comonad Limited (UK), operator of sumdoor.com; copyright, all rights reserved; private repository, no public licence (D9); the contracting entity (D47); the open-source posture settled by DZ-79 (ADR 0020 D9): hosted-only, all rights reserved; only `@sumdoor/cli` is published, under MIT | the owner |
| §2.1 Dependencies whose licence asks for a notice | one row per such dependency or vendored component (§D2): component, licence, use, the notice to keep, the block that confirms the licence from the installed package | the PR that adds the dependency; the confirming block |
| §2.2 Dependency licences (generated) | rendered by `bun tooling/licenses.ts --write` between `<!-- licenses:begin -->` and `<!-- licenses:end -->`: counts per licence for the packages the deployed apps ship, and one row per shipped package outside MIT, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, CC0-1.0 and Unlicense | the `licenses` leg fails when it is stale (§D4) |
| §2.3 Data sources and services | data licences and supplier terms with the obligation each carries (attribution, key restriction, hotlink-only) | the block that adds the source; the release checklist (`docs/product/sessions.md` §9) |
| §3 Logos and trademarks | the non-affiliation notice for Merchant, Institution and Provider names and marks | B25 publishes the public notice (T8) |
| §4 Licence policy | §D4's allowlist, refused families, expression rule and exception rule, in plain words | this record |

`NOTICE.md` names no other codebase (§D2) and records no permission, because none is needed.

### D4 — A dependency-licence allowlist keeps copyleft out

Implements DZ-71. `tooling/licenses.ts` walks every package resolved in `bun.lock` — shipped or not, direct or transitive — reads its installed `package.json` `license` value and judges it:

| Rule | Detail |
|---|---|
| Allowed | `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, `CC0-1.0`, `Unlicense`; `OFL-1.1` only for a package named in the tool's `FONT_PACKAGES`; `MPL-2.0` only unmodified — a `patchedDependencies` patch of an MPL-2.0 package fails, because its copyleft is per file and a patched file would have to be published |
| Refused, never excepted | every SPDX id containing `GPL` (the GPL family, its Lesser and Affero variants included), `SSPL-*`, `BUSL-*`, and non-commercial or source-available terms (`CC-BY-NC-*`, `Elastic-2.0`, a Commons Clause) |
| Expressions | `A OR B` passes if either side passes; `A AND B` only if both do; `A WITH <exception>` and `-or-later` forms are judged by the base licence |
| Anything else | another permissive licence, a missing `license` value or a non-SPDX value passes only with an `EXCEPTIONS` row in `tooling/licenses.ts` — `{ package, licence, reason }`, the licence read by hand from the package's own files — approved by the owner in review; expect such rows for permissive terms the Next and Bun toolchains pull in (for example `CC-BY-4.0` browser-support data, `BlueOak-1.0.0` or `Python-2.0` utilities) |
| Output | a table on stdout; `--write` renders `NOTICE.md` §2.2; `--check` exits 1 when §2.2 is stale or any package fails |

A `VENDORED` list `{ path, component, licence }` in the same tool holds §D2's vendored source; each row is judged by these rules and must have its `NOTICE.md` §2.1 row. `tooling/licenses.test.ts` runs `--check` on the repository and on planted fixture packages. It lands standalone in B01/S2 and B03/S1 folds it into `docs:check` as the `licenses` leg, behaviour unchanged.

### D5 — Product copy names Sumdoor; another product is named only where Sumdoor interoperates with it

UI copy, brand assets, emails, the website, the docs site and the CLI banner carry Sumdoor's name and brand only (ADR 0007 D6). Another product or company is named only where Sumdoor works with it: a Provider, an Institution or a Merchant on the User's own ledger, an import format (YNAB, Monarch and Lunch Money exports), a supplier in legal copy. A feature is described by its method, never as another product's style. The `forbidden-words` leg of `docs:check` (B03/S1) enforces the glossary rows; review enforces the rest.

### D6 — Numbers, enum values and constants come from the spec of record

A threshold, window, enum value, rate or limit in code comes from a brief, an ADR or a research note, and a `Source:` comment beside it names which. A value with no source in the spec of record is a gap in the brief, fixed there first; it is never taken from elsewhere because it looked right.

## Consequences

- Easier: every file in the repository is Sumdoor's and meets Sumdoor's rules from its first commit; there is no header bookkeeping and no licence question beyond declared dependencies, which one command answers (`bun tooling/licenses.ts`).
- Harder: every module is built and tested by the block that owns it, so those blocks carry the sessions for work they write themselves (`docs/product/programme.md` §5 estimates); a dependency with unusual terms costs an exception row and an owner read.
- Forbidden: importing an external source tree or copying files from another codebase (tool-generated components vendored under §D2 are listed, not copied); an `upstream` remote; an origin or attribution header, comment, file name or doc that names another codebase or cites a path inside one; a dependency outside the allowlist without an exception row; any package of a refused family, ever; a patched MPL-2.0 package; an OFL-1.1 package that is not a font.
- Migrations: none.
- Tests that prove it: `tooling/licenses.test.ts` (B01/S2; the `licenses` leg of `docs:check` from B03/S1) — a fixture package declaring `GPL-3.0-only` reds, `(MIT AND GPL-3.0-only)` reds, `(MIT OR GPL-3.0-only)` passes, a missing `license` reds, `OFL-1.1` on a non-font package reds, a patched `MPL-2.0` package reds, a `VENDORED` row without its §2.1 row reds, a stale `NOTICE.md` §2.2 reds; `tooling/never-name.test.ts` (B01/S2; the `never-name` leg from B03/S1) — a fixture token whose hash a test-only list carries reds and the report shows the hash prefix, never the token; the `forbidden-words` leg (B03/S1) for §D5; §D2 and §D6 in review (`REVIEW.md`, `docs/product/sessions.md` §5 and §7).
- Landed by: the docs PR (`NOTICE.md` §1, §2.1, §2.3, §3, §4), B01/S1 (§D1: the scaffold), B01/S2 (§D2's `never-name` list and test, §D4 and `NOTICE.md` §2.2), B03/S1 (the `never-name`, `licenses` and `forbidden-words` legs), B06/S1 (§D2's vendored shadcn/ui components, their `VENDORED` row and `NOTICE.md` §2.1 row).

## Alternatives considered

- **Start from an existing open-source finance codebase and prune it.** Rejected (DZ-70): an imported tree carries a licence position, a per-file record of origin, a renaming pass and a deletion pass before the first feature, and code that meets none of Sumdoor's rules — decimal money, multi-user tenancy, loose types, a second OpenAPI generator.
- **Per-file origin headers kept as a record of what changed.** Rejected (DZ-71, DZ-72): no file has an origin outside Sumdoor, and a header naming another codebase is the very reference DZ-72 removes.
- **Licences checked in review only.** Rejected: a transitive copyleft package arrives in a lockfile update nobody reads; the test is cheap and fails closed.
- **A denylist of copyleft licences instead of an allowlist.** Rejected: a custom, non-SPDX or source-available licence would pass silently; an allowlist with hand-read exceptions fails closed.
- **A public repository under an open licence.** Rejected by DZ-79 (ADR 0020 D9): bank Connections run under Comonad's FCA agent listing and Provider contracts, which a copy cannot use.

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Ticket | Question | Default until decided | Decide by |
|---|---|---|---|
| — | Where do shipped browser bundles carry the full licence texts of their dependencies? | `licenses.ts --texts` renders `third-party-notices.txt` for each Next app, served from its `public/` | owner · before B34/S1 (mirrored in B01's Open questions) |
