---
plan: defer-providers-and-initial-deploy
tier: standard
status: active
home: repo
tracker: none
delegate: off
checkpoints: report
owner-gates: [production merge, hosted migration, money, legal, accounts, secrets, client messages, destructive resets]
execute: S1
reviewed: 2026-11-24
---

# Owner can deploy Sumdoor live and build all core functionality before bank providers

The owner decided to integrate Salt Edge, Plaid and other bank providers only after all core functionality is complete.
This plan re-sequences the programme so initial deployment lands in a few days through the relaxed B04 chain.
Waves W1 to W4 run on CSV and manual input without waiting on bank providers.
Unblocked W0 Sessions run now while the owner completes the updated setup guide.

## Goal

Goal. The owner deploys Sumdoor live, builds all CSV and manual functionality across W1 to W4, and integrates bank providers last.
Decision. How should the programme decouple notifications, provider interfaces and the B06/S1b hold so core work never blocks on providers?
Done when. `bun run docs:check` reports 16 PASS and 0 FAIL after re-sequencing, and 0 blocks in W1 to W4 depend on provider blocks.

## Scope

- In. Re-sequence `docs/product/programme.md`, `docs/product/decision-log.md` and affected block briefs so bank providers move to a final wave.
- In. Decouple Notification core (`B16/S9` to `B16/S12`) from Salt Edge, update the owner setup guide and run unblocked W0 Sessions.
- Out. Change the runtime stack, drop Salt Edge or Plaid permanently, or bypass owner gates for hosted accounts and deployments.

## Decisions

| # | Kind | Decision | Rejected | Door | Settled | Record |
|---|---|---|---|---|---|---|
| D1 | goal | Defer Salt Edge, Plaid and all bank provider integrations until after all core CSV and manual functionality is complete | Keep B13 in W1 and B16/B17 in W2 before core features | two-way | user R0 | plan |
| D2 | decision | Split Notification core (`B16/S9`, `S10`, `S12`) into standalone non-provider block `B16b` (`W2·B; S3 W3·B`, 3 sessions) | Defer all notifications together with bank providers | two-way | user R1 | plan |
| D3 | decision | Move `B13`, `B16` provider Sessions (10 sessions), `B17`, `B25/S11` to `S12` and `B32` into W5 | Keep B13/S1 to S2b schema and interface stubs inside W1 | two-way | user R1 | plan |
| D4 | decision | Port the clean `packages/ui` primitives from branch `alex/b06-s1b-primitives` onto `origin/main` without obsolete formal files | Rebuild B06/S1b from scratch and discard the audited candidate | two-way | user R1 | plan |

## Sessions

### S1 Board docs PR re-sequences programme and decouples providers

State. now
Depends on. None.
Exit.
- Given `docs/product/programme.md`, `docs/product/decision-log.md` and the block briefs, when `bun run docs:check` runs, then 16 legs pass and 0 W1 to W4 blocks depend on provider blocks.
Proof. `bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Record DZ-99 for provider deferral and split Notification core out of B16 | W1 | ops | docs/product/decision-log.md, docs/product/programme.md | D1, D2, D3 | `decision-log` and `briefs ↔ programme` legs pass | `bun run docs:check` | report |
| 2 | Update affected block briefs so `deps-symmetry` holds with providers in the final wave | W1 | ops | docs/product/blocks/*.md | D1, D2, D3 | `deps-symmetry` and `brief shape` legs pass with 0 failures | `bun run docs:check` | report |

### S2 Unblocked W0 delivery while owner completes initial deployment setup

State. next
Depends on. None.
Exit.
- Given `B05/S3` (#198), `B04/S1` (#190) local code and `B06/S1b` (#213), when all gates run on each branch, then 0 failures occur.
Proof. `bun run typecheck && bun run lint && bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Implement and verify B05/S3 OAuth 2.1 AS protocol, `.well-known` and 401 challenge | W1 | a | apps/api/src/services/access/oauth.ts, apps/api/src/rest/routers/oauth.ts, apps/api/src/rest/routers/well-known.ts, apps/api/src/utils/pkce.ts | D1 | OAuth tests pass for DCR, PKCE S256, replay, rotation, revoke and 401 challenge | `bun test apps/api` | report |
| 2 | Implement local code and tests for B04/S1 Fly API health, redaction, Docker/Fly configs and per-IP rate limit | W1 | ops | packages/health/*, apps/api/src/routes/health.ts, apps/api/src/logger.ts, apps/api/src/instrument.ts, apps/api/Dockerfile, apps/api/fly.toml, apps/api/src/api/rate-limit.ts | D1 | Health, redaction and 301st-call 429 rate-limit tests pass | `bun test apps/api packages/health` | report |
| 3 | Port and harden B06/S1b primitives onto `origin/main` after D4 settles | W1 | b | packages/ui/src/components/*, packages/ui/src/read.ts, tooling/lint/logo-img.test.ts | D4 | Primitive tests, StatusChip word guard and logo-img lint pass | `bun test packages/ui tooling/lint` | report |

## How each step runs

Each code Session follows `docs/product/sessions.md` and `REVIEW.md`.
A Session writes a failing test first, implements the slice, runs cleanup and code review, and completes the DZ-95 review loop before merge.

## Proof

- `bun run docs:check` passes with 16 PASS and 0 FAIL.
- `bun test tooling/forecast/graph.test.ts tooling/ledger.test.ts tooling/b03-preservation.test.ts` passes with 0 failures.

## Unresolved questions

None.
