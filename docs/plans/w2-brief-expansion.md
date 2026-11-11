---
plan: w2-brief-expansion
tier: standard
status: active
home: repo
tracker: ["#391", "#124", "#186"]
delegate: on
checkpoints: report
owner-gates: [production merge, hosted migration, money, legal, accounts, secrets, client messages, destructive resets]
execute: [S1]
reviewed: 2026-11-11
---

# Six W2 briefs define implementable Sessions

One spine board PR expands the six existing stubs and restores their required current-date document checks.
The board preserves settled product decisions, estimates, completion state and milestone commitments.

## Goal

Goal. B14 through B19 contain complete contracts and ordered implementable Sessions.
Decision. Expand the overdue W2 prerequisites in one separate board PR.
Done when. Current-date brief checks, semantic controls, current proof, bounded review and independent specification verification pass.

## Scope

- In. The six briefs, necessary programme/dependency correspondence, Session issue records, this plan and current formal proof artifacts.
- Out. Application capabilities, runtime code, managed tooling, dependencies, schemas, production data and the held B03 candidate.
- Out. Gate waivers, clock substitution, milestone changes and an automatic additional B03 execution.

## Decisions

| # | Kind | Decision | Rejected | Door | Settled | Record |
|---|---|---|---|---|---|---|
| D1 | goal | Expand B14 through B19 in one spine board PR. | Leave the overdue prerequisite unresolved. | two-way | user R1 | plan |
| D2 | rule | Preserve settled decisions, estimates, statuses, completion and committed dates. | Redefine delivery scope to satisfy a document check. | two-way | user R1 | plan |
| D3 | rule | Require normal current proof, gates, bounded review and independent specification verification. | Accept BASE attribution as gate admission. | two-way | user R1 | plan |
| D4 | decision | Freeze initial Inbox eval minima from independently reviewed labelled goldens. Every deterministic case passes and later regression fails. | Invent numeric targets before measurement. | two-way | user R2 | plan |
| D5 | decision | Keep retired Inbox addresses permanently unavailable through a private non-routing hash without a Space or email link. | Permit a later allocation to reuse a retired address. | one-way | user R3 | ADR 0027 D1 |
| D6 | decision | Apply only the first Rule in displayed priority order while preserving locked fields. | Combine actions from later matching Rules. | two-way | user R4 | DS-189 |

## Sessions

### S1 Six W2 briefs can guide their implementers

State. now
Depends on. None.
Lane. integrator
Exit.
- All six briefs define contracts and complete ordered Sessions with direct acceptance obligations.
- Session records and programme dependencies agree with each expanded brief.
- Current-date checks, proof, review and independent specification verification pass.
Proof. `bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Expand the six contract and Session records | W1 | integrator | docs/product/blocks/B14.md, docs/product/blocks/B15.md, docs/product/blocks/B16.md, docs/product/blocks/B17.md, docs/product/blocks/B18.md, docs/product/blocks/B19.md, docs/product/programme.md | D1, D2 | Each Session has scope, named files, direct Gates, Hand-off and prerequisite ownership. | `bun run docs:check` | report |
| 2 | Bind document obligations to current proof | W2 | integrator | formal/w2-briefs/, .astack/proof.json, docs/plans/w2-brief-expansion.md | D2, D3 | Positive, named negative and restored proof pass with preserved document obligations. | `astack check proof` | report |
| 3 | Publish and verify the board PR | W3 | integrator | docs/product/blocks/, docs/product/programme.md, formal/w2-briefs/, .astack/proof.json | D1, D2, D3 | Current gates, bounded review, independent verification and standard readiness conditions pass. | `bun run docs:check` | report |

## Proof

Use the real current-date brief checker with BASE and negative controls.
Walk the contracts as each Session implementer and affected User or runtime role.
Bind typed document parsing, pure validation, effects, equality, abstraction and governing ADRs to the current finite model.
Keep model assumptions separate from implementation and factual authority.
Require the normal profile commands, two-iteration review limit and independent whole-specification verification before standard merge.

## Risks

Unsettled product choices can block a Session contract. Research the governing decisions before asking an owner-only question.
Cross-context contracts can disagree. Name the owning read contract or integration event before defining dependent work.

## Unresolved questions

None.
