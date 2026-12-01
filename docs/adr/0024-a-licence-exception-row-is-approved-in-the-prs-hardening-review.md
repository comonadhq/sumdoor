# 0024 — A dependency-licence exception row is approved by the PR's `pr-review-hardening` reviewer and recorded in its `## Hardening <n>` comment, not by an owner read

- **Status:** Accepted · docs PR
- **Date:** 2026-10-09
- **Deciders:** Alex (owner)
- **Implements:** DZ-87 (PR review is a proof-carrying loop, not the owner)
- **Amends:** 0001 — ADR 0001 D4: who approves an `EXCEPTIONS` row in `tooling/licenses.ts` (its "Anything else" row) and the matching Consequences "Harder" line; the allowlist, the refused families, the expression rules and the `licenses` leg are unchanged
- **Builds on:** 0001 (D4 the dependency-licence allowlist), 0010 (D6 changing a decision)
- **Context:** — (programme-wide; Platform owns `NOTICE.md`)

## Context

**What:** who approves a dependency whose licence ADR 0001 D4's allowlist does not name, and where that approval is recorded. **Why:** ADR 0001 D4 passes such a package only with an `EXCEPTIONS` row "approved by the owner in review", but DZ-87 removes the owner from PR review, so a row would wait for an approval no process gives; ADR 0001 already carries a `Landed:` line, so ADR 0010 D6 records the change in a new record instead of rewriting the old one. **How:** the reviewer of the PR's `pr-review-hardening` run approves each new row, and the PR's `## Hardening <n>` comment names each package and its reason, so the approval lives in GitHub (D65).

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| ADR 0001 D4 passes an unlisted licence only with an `EXCEPTIONS` row "approved by the owner in review" | `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:62` | the approver is what this record changes |
| ADR 0001 carries `Landed: in part · B01 — §D1` from B01/S1 | `docs/adr/0001-sumdoor-is-original-code-with-no-upstream.md:11` | ADR 0010 D6 allows an in-place rewrite only for a record no session has built, so the change is this record |
| DZ-87: the owner does not review PRs; every PR runs `pr-review-hardening` and posts a `## Hardening <n>` comment per iteration | `docs/product/decision-log.md:99` | an owner read would never come |
| B01/S2 (PR #238) landed the `caniuse-lite` (`CC-BY-4.0`) `EXCEPTIONS` row before this record: that PR's review under owner delegation accepted it under ADR 0001 D4 as it then read, and none of that PR's `## Hardening <n>` comments names it | `EXCEPTIONS` in `tooling/licenses.ts`, `docs/product/blocks/B01.md:98` and PR #238's comments, read 2026-10-10 | the row predates this record and stands as accepted there (§D1); the first row approved under this record is the next one a PR adds |

## Decisions

### D1 — An `EXCEPTIONS` row is approved in the PR's hardening review

Implements DZ-87. A package that ADR 0001 D4 passes only with an `EXCEPTIONS` row is admitted when the `pr-review-hardening` reviewer of the PR that adds the row approves it, and that PR's `## Hardening <n>` comment names each such package and its reason (`REVIEW.md` §4.6). Every other rule of ADR 0001 D4 stands: the row carries `{ package, licence, reason }` with the licence read by hand from the package's own files, and the GPL family, SSPL, BUSL and the non-commercial and source-available terms are never excepted. The `caniuse-lite` row predates this record: B01/S2 (PR #238) landed it, accepted in that PR's review under owner delegation under ADR 0001 D4 as it then read, and it stands; this record governs every row a PR adds from here on.

## Consequences

- Easier: an exception no longer waits for an owner read that DZ-87 removed; its approval sits on the PR that adds it.
- Harder: the hardening reviewer reads the licence of each new row's package.
- Forbidden: approving an `EXCEPTIONS` row added after this record anywhere but the hardening review of the PR that adds it; excepting a refused family under this record.
- Migrations: none.
- Tests that prove it: none in code — the `licenses` leg's behaviour is unchanged (`tooling/licenses.test.ts`, B01/S2); the record of each approval under §D1 is the PR's `## Hardening <n>` comment.

## Alternatives considered

- **Rewrite ADR 0001 D4 in place under an `Amended:` line.** Rejected: ADR 0001 has a `Landed:` line, and ADR 0010 D6 allows that form only for a record no session has built.
- **Keep the owner read as a recorded owner act.** Rejected: DZ-87 removes the owner from PR review, so every PR that needs a row would stall on an act no process schedules.
