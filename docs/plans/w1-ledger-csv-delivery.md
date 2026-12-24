---
plan: w1-ledger-csv-delivery
tier: standard
status: active
home: repo
tracker: none
delegate: on
checkpoints: report
owner-gates: [production merge, hosted migration, money, legal, accounts, secrets, client messages, destructive resets, owner CSV exports]
execute: S1
reviewed: 2026-12-24
---

# Owner can run W1 ledger, categories, FX, accounts, transactions and CSV delivery

This plan unblocks CI on `main`, drains open PR #541, and delivers W1 tickets in dependency order.
Bank providers stay in W5 under DZ-99.
Hosted deploy gates and B03/S2 to S5 stay deferred under DZ-100.
Unblocked W1 tickets run locally on lane stacks using the interim defaults in `docs/product/decision-log.md`.
Execution pauses only when B11 needs owner CSV fixtures from `#134`.

## Goal

Goal. The owner uses Sumdoor across W1 ledger, categories, FX, accounts, transactions and CSV flows on all four Doors.
Decision. Which scope, board cleanup, W0 deferral and delegation rules govern ticket-by-ticket W1 delivery on `main`?
Done when. `bun run docs:check` passes 18 legs on `main`, PR #541 merges, and every unblocked W1 session merges green under DZ-95.

## Scope

- In. Board docs PR with DZ-103 wave re-date, pending fold, issue cleanup and deletion of `docs/plans/defer-providers-and-initial-deploy.md`.
- In. Fixing and merging PR #541 so lint and format docs match `bun fmt` and `oxlint`.
- In. Delivering unblocked W1 sessions and spine prerequisites (`B07/S8`, `T27`, `T31`, `T37`, `B10`, `B12`, `B08`, `T33`, `T36`, `T39`, `B09`, and `B11` after `#134`).
- In. Keeping `brief shape` green ahead of the W2 cutoff by expanding W2 stubs or running the next DZ-93 re-date once six W1 sessions merge.
- Out. Resuming deferred W0 tooling (`B03/S2–S5`, draft PR #388, `B04/S4b`, `B04/S6`, `B06/S6`) or bank providers (`B13`, `B16`, `B17`, `B32`).
- Out. Bypassing owner gates (`#134`, hosted accounts, secrets or destructive resets).

## Decisions

| # | Kind | Decision | Rejected | Door | Settled | Record |
|---|---|---|---|---|---|---|
| D1 | goal | Use a standard plan for W1 delivery through M1 on `docs/product/programme.md` and expanded briefs | Build a duplicate programme index or plan only one slice before B08 and B12 | two-way | user R1 | plan |
| D2 | decision | Re-date W2 to W5 forecast starts (DZ-103), fold all 27 pending fragments, close merged issues and delete the completed plan | Leave pending fragments unfolded or expand five W2 stubs before unblocking CI | two-way | user R1 | plan |
| D3 | decision | Fix and merge PR #541 first so docs match `bun fmt` and `oxlint`, while keeping DZ-100 deferrals active | Resume draft PR #388 before W1 or leave stale Biome instructions in `AGENTS.md` | two-way | user R1 | plan |
| D4 | decision | Build unblocked W1 tickets with the recorded interim defaults, and stop for `#134` only when `B11` needs it | Re-grill open defaults first or build B11 on synthetic fixtures that break `G28` | two-way | user R1 | plan |
| D5 | decision | Run continuously ticket by ticket with `delegate: on`, `checkpoints: report` and merge authority under DZ-95 | Pause for manual approval after each ticket PR | two-way | user R1 | plan |
| D6 | decision | Start W1 code with `B07/S8` (#286) and `T27` (#277) before `B10/S2–S5`, `B08`, `B12` and `B09` | Start `B10/S2` before closing B07 and wiring `T27` | two-way | user R1 | plan |

## Sessions

### S1 Board docs PR unblocks CI, folds pending fragments and deletes finished plan

State. now
Depends on. None.
Exit.
- Given `docs/product/programme.md`, `docs/product/decision-log.md` and `docs/product/pending/`, when `bun run docs:check` runs, then 18 legs pass and 0 fragments remain.
Proof. `bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Record DZ-103 wave re-date and fold all 27 pending fragments into `programme.md` and `decision-log.md` | W1 | ops | docs/product/programme.md, docs/product/decision-log.md, docs/product/pending/*, docs/product/blocks/*.md | D1, D2 | `brief shape`, `decision-log`, `briefs ↔ programme` and `ledger` pass with 0 failures | `bun run docs:check` | report |
| 2 | Commit `docs/plans/w1-ledger-csv-delivery.md`, delete `docs/plans/defer-providers-and-initial-deploy.md` and close merged session issues | W1 | ops | docs/plans/w1-ledger-csv-delivery.md | D1, D2 | Plan checks clean and all 18 `docs:check` legs pass | `bun run docs:check` | report |

### S2 Drain open PR #541 so lint and format docs match bun fmt and oxlint

State. next
Depends on. S1.
Exit.
- Given PR #541 updated from `main`, when CI `check` runs on its head SHA, then all required jobs pass and PR #541 merges.
Proof. `bun run docs:check && bun run lint`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Merge `origin/main` into PR #541, fix its `change-proof` failure on `AGENTS.md`, run DZ-95 review and merge | W1 | ops | AGENTS.md, REVIEW.md, docs/product/sessions.md, formal/review-loop/contract.md | D3 | CI `check` passes on exact head SHA and PR #541 merges | `bun run docs:check` | report |

### S3 Complete B07 ledger invariants, core W1 spine prerequisites and W2 cutoff guard

State. later
Depends on. S2.
Exit.
- Given `B07/S8`, `T27`, `T31`, `T37` and the pre-cutoff W2 board PR, when full gates run, then 0 failures occur and `brief shape` stays green past the W2 cutoff.
Proof. `bun run typecheck && bun run lint && bun run test && bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Implement and merge `B07/S8` (#286) invariant suite, lane A seed, model cross-check and boundary switch | W1 | a | packages/db/__tests__/invariants/*, packages/supabase/supabase/seed/lanes/a.sql, packages/supabase/supabase/tests/ledger_seed.test.sql, tooling/boundaries.test.ts | D1, D4, D6 | All 6 invariant tests, seed replay and boundary switch pass | `bun run test` | report |
| 2 | Implement and merge spine `T27` (#277) wiring `afterMutation`, job runner and superadmin tee to `emit()` | W1 | ops | apps/api/src/api/after-mutation.ts, apps/api/src/services/jobs/* | D1, D4, D6 | Mutation and job events emit catalogued activities and pass full suites | `bun run test` | report |
| 3 | Implement and merge spine `T31` (#302) `today()` helper and `T37` (#308) base-currency switch on `profile.update` | W1 | ops | packages/permissions/src/*, apps/api/src/services/access/* | D1, D4 | `T31` and `T37` tests pass and unblock `B08/S2`, `B12/S3` and `B12/S4` | `bun run test` | report |
| 4 | Run a board docs PR before the W2 cutoff to expand W2 stubs (`B14`, `B15`, `B16b`, `B18`, `B19`) or re-date W2 to W5 per DZ-93 | W1 | ops | docs/product/programme.md, docs/product/decision-log.md, docs/product/blocks/*.md | D1, D2 | `checkBriefShape` passes with 0 failures on the cutoff date and 18 `docs:check` legs pass | `bun run docs:check` | report |

### S4 Complete B10 categories block and B12 FX block

State. later
Depends on. S3.
Exit.
- Given `B10/S2–S5` and `B12/S1–S4`, when each PR passes DZ-95 review and CI, then both blocks merge with 4-door parity green.
Proof. `bun run typecheck && bun run lint && bun run test && bun run parity:doors && bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Implement and merge `B10/S2` (#288), `B10/S3` (#289), `B10/S4` (#290) and `B10/S5` (#291) in order | W1 | b | packages/categories/*, apps/api/src/services/categories/*, apps/api/src/trpc/routers/categories.ts, apps/dashboard/src/app/[locale]/(app)/(sidebar)/settings/categories/* | D1, D4, D5 | I6 test, coverage gate, categories UI and 4-door parity pass | `bun run test` | report |
| 2 | Implement and merge `B12/S1` (#340), `B12/S2` (#341), `B12/S3` (#342) and `B12/S4` (#343) in order | W1 | c | packages/ledger/src/fx/*, apps/api/src/services/fx/*, apps/api/src/trpc/routers/fx.ts, packages/supabase/supabase/schemas/26_* | D1, D4, D5 | I10 missing-rate test, base-currency recompute and `sumdoor fx` pass | `bun run test` | report |

### S5 Complete B08 accounts block and remaining W1 spine prerequisites

State. later
Depends on. S4.
Exit.
- Given `B08/S1–S5`, `T33`, `T36` and `T39`, when each PR passes DZ-95 review and CI, then all merge with 0 failures.
Proof. `bun run typecheck && bun run lint && bun run test && bun run parity:doors && bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Implement and merge `B08/S1` (#320) through `B08/S5` (#324) in order | W1 | a | apps/api/src/services/ledger/*, apps/api/src/trpc/routers/accounts.ts, apps/dashboard/src/app/[locale]/(app)/(sidebar)/accounts/* | D1, D4, D5 | Named test I7, accounts and wallets doors, net worth v0 and e2e pass | `bun run test` | report |
| 2 | Implement and merge spine `T33` (#304), `T36` (#307) and `T39` (#356) for LLM seam, undo handlers and CI Storage API | W1 | ops | packages/llm/*, apps/api/src/services/notifications/*, .github/workflows/check.yml | D1, D4, D5 | Model seam, undo handlers and CI Storage API gates pass | `bun run test` | report |

### S6 Complete B09 transactions block and B11 CSV import after owner CSV exports

State. later
Depends on. S5.
Exit.
- Given `B09/S1–S9` and `B11/S1–S5` after `#134` closes, when full gates and e2e run, then all W1 sessions merge for M1.
Proof. `bun run typecheck && bun run lint && bun run test && bun run build && bun run parity:doors && bun run docs:check`

| # | Step | Wave | Lane | Files | Covers | Exit | Proof | Checkpoint |
|---|---|---|---|---|---|---|---|---|
| 1 | Implement and merge `B09/S1` (#325) through `B09/S6` (#330) on lane A and `B09/S7` (#331) through `B09/S9` (#333) on lane C | W1 | a | apps/dashboard/src/app/[locale]/(app)/(sidebar)/transactions/*, apps/api/src/trpc/routers/transactions.ts, packages/cli/src/* | D1, D4, D5 | Transactions table, filters, bulk actions, sheet, export, onboarding and `sumdoor tx` pass | `bun run test` | report |
| 2 | Pause at owner gate `#134` if still open, then implement and merge `B11/S1` (#334) through `B11/S5` (#339) | W1 | b | packages/import/*, apps/api/src/services/import/*, apps/api/src/trpc/routers/import.ts | D1, D4, D5 | I19 undo, presets, model mapping fallback and M1 Playwright journey pass | `bun run test` | report |

## How each step runs

Each ticket runs in its own branch and PR under `docs/product/sessions.md` and `REVIEW.md` (DZ-95).
Docs PRs run `bun run docs:check`, one independent review, fixes and one targeted re-check.
Product PRs run local gates (`lint`, `typecheck`, `test`, `build`, `docs:check`, pgTAP), two hardening iterations, targeted re-check if needed and green CI.
Merges use the W0 squash command on the exact verified head SHA.

## Proof

- `bun run docs:check` passes 18 of 18 legs on `main` after S1.
- `bun run typecheck && bun run lint && bun run test && bun run parity:doors` passes on every merged PR.

## Unresolved questions

None.
