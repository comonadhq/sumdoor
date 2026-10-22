# REVIEW.md — how a Nech PR is reviewed

**What:** the reviewer's guide for every kind of PR the Nech programme produces — what to open first, which gates to re-run, which persona pair to walk, and the checks that catch what green gates do not. **Why:** three agent lanes (`a`/`b`/`c`) plus the spine feed one merge queue (D39, D53); review is the bottleneck, so it is aimed at the defect classes personal finance pays for twice — money that is not an integer, a Transfer that shows as spend, a Provider row that resurrects, a read that leaks across Spaces, a secret on the wrong runtime. **How:** run §0, find the PR kind in §1, run its §2 section, then §3 personas, §4 cross-cutting checks, §5 hand-off acceptance, §6 merge. Decisions are cited as `Dnn` (plan table), ADRs as `ADR nnnn`, invariants as `I1`–`I28` (`docs/product/domain/model.md`).

## 0. Before any review

1. Open the block brief `docs/product/blocks/B<nn>.md` and the session `S<m>` the PR title claims (`B07/S2 — …`, D55). The PR does what that session says — no more, no less. Scope creep is a finding.
2. **PR conventions (`D55`).** Branch `alex/b<nn>-s<n>-<slug>` (spine: `alex/s0-<slug>`); title `B07/S2 — <what becomes true>` (spine: `S0 — …`); body first line a plain `Part of #<issue>`, never `Closes` / `Fixes` / `Resolves` (`tooling/merge/safe-merge.sh` refuses closing keywords); body sections Gate · Screens · Doors · Hand-off (`.github/PULL_REQUEST_TEMPLATE.md`); one session per PR; draft first, marked ready only when the hand-off checklist is ticked; squash only through `safe-merge.sh` on a green `check` of the exact tree with every thread resolved (until B03/S5 lands it, the W0 bootstrap in `docs/product/sessions.md` §0); batches through `tooling/merge/merge-queue.sh`. A PR that breaks one of these is returned unreviewed.
3. **Session lifecycle (`D65`).** State lives in GitHub and git, never in a transcript or a scratchpad. `bun run session start B<nn>/S<n>` claims the issue (assignee + comment `started by <runtime> <session-url> on lane <x> at <ts>, branch <name>`) and creates **and pushes** the branch; `bun run session checkpoint "<step>"` commits `wip(B<nn>/S<n>): step <k> — <step>` with the `Claude-Session:` trailer, pushes, ticks that step's box in the brief's `### S<n>` and comments on the issue — the first checkpoint opens the draft PR; `bun run session handoff` appends the five-line session-log row to the brief and posts `## Hand-off` on the PR and the issue; `bun run session resume B<nn>/S<n>` prints the claim, ticked steps, last commit, `check` status, open threads and the next unticked step — never redo a ticked step; `bun run session stale` allows takeover, with a comment, of a claim with no commit or comment for > 24 h; gate `session-log` refuses a non-draft PR without ≥ 1 checkpoint comment and the log row. A PR that cannot be resumed is not reviewed.
4. **Screenshots (`D64`).** `bun run shots --routes <routes>` captures light + dark × desktop 1440 + mobile 390 of every touched route on the lane stack with seeded synthetic data into `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png` (≤ 300 KB each), committed on the PR branch; CI's `screenshots` job renders them as an artefact and `screenshots-publish` (definition from `main`, so PR code never holds the bucket key) uploads them to the public bucket `pr-screenshots/<pr>/<sha>/…` and upserts one `## Screenshots` comment with a before (`main`) / after grid; gate `pr-screenshots` (`check.yml` leg and `safe-merge.sh` refusal) refuses a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` without ≥ 1 changed screenshot and that comment, unless it carries the GitHub label `no-ui-change` and a `no-ui-change: <reason>` line in the body; the body's `## Screens` section lists the routes shot. The reviewer reads the screens from that comment, not from a checkout.
5. One bounded context per PR (`docs/product/domain/context-map.md`) unless the PR names the event or read contract that crosses. A join across contexts is a finding.
6. Every number, threshold, enum value and constant traces to a decision (`Dnn`), an ADR, an invariant or a golden under `packages/<ctx>/goldens/`, with a `Source:` line where the trace is not obvious — a constant with no source is a finding. The diff describes Nech only: a name of, a path into, or an origin or attribution header for another codebase — in code, comments, docs, file names or commit messages — is a finding (D72, §4.6). Only the files under the agent tooling paths of ADR 0025 D1 can name the agent plugins and hold their MIT notices (§4.6). The docs of record, `tooling/never-name.ts` and its test can cite those five paths as paths.
7. Gates run through `tooling/gates.ts`, never `&&`; always `--force`, 0 cached. The author's transcript proof is in the PR body under `Gate`.

**Review mode (D52 as amended by DZ-87).** The owner does not review PRs. Every PR runs `pr-review-hardening` (`.claude/skills/pr-review-hardening/SKILL.md`, which lands with B01/S2, PR #238): at least two iterations of the review-pr agents plus a fixer, ending with zero Critical/Important findings and a green deterministic gate. The skill file is a stub over `.claude/pr-review-hardening.profile.md`, and the agent tooling writer writes both (ADR 0025 D4). A run stops after two iterations. A run with no clean stop by then goes to the board (§6, ADR 0025 D4). Its proof lives on the PR, never only in a transcript (D65): after each iteration the session posts a comment headed `## Hardening <n>` naming the head SHA the iteration ended on, the iteration number, the blocking-finding count, each gate command with its exit code (`UNAVAILABLE` for a gate the branch does not have yet) and the decision (`continue`, `stop_clean`, `stop_recurring` or `stop_principled_incompletion`). What makes those comments a **clean stop** that a merge can rely on is written once, in §6. This document is the checklist that loop applies (§1–§5), and a violation the reviewer misses is still a finding. Greptile, once installed (T7), adds a bot review whose threads are resolved before merge.

## 1. PR kinds at a glance

| Kind | Open first | Gates to re-run | Persona pair (ALLOW / DENY) | § |
|---|---|---|---|---|
| Schema / RLS | `packages/supabase/supabase/schemas/NN_<ctx>.sql` → the migration → `packages/supabase/supabase/tests/<name>.test.sql` → derived `packages/db/src/schema/*.ts` | `bun run test` (pgTAP from scratch, `schema-drift`, `migration-versions`), `bun run typecheck`, `bun run docs:check` | `owner@` / `other@`; `authenticated` / `nech_jobs` on `private.*` | §2.1 |
| Door | router `.meta({rest, mcp, scope})` → `apps/api/src/services/<ctx>/` → `packages/permissions/src/scopes.ts` → OpenAPI + MCP inventory snapshots → generated CLI command | `typecheck`, `bun run test --filter=@nech/api`, `parity:doors`, snapshots, `docs:check`, evalite tool-selection when a tool is added | `owner@` / `other@`; `owner@` / `pat-read` | §2.2 |
| Money / ledger kernel (`packages/{ledger,finance-math,recurring,matching,merchants,geo}`) | the goldens → the named invariant test → the function | package tests, goldens byte-equal, `model-ids` | n/a (pure) — the reviewer re-derives one number by hand | §2.3 |
| UI | the route folder → the nuqs parser module → page/components → `packages/ui` tokens | `bun run build`, `design-system-check`, `bun run shots --routes <routes>`, e2e lane tag, `docs:check`, axe | `owner@` / `other@`, light + dark | §2.4 |
| Jobs (`apps/jobs`, `packages/jobs`) | task id + zod payload in `packages/jobs` → the thin wrapper → the service body in `apps/api/src/services/<ctx>/` → the trigger site | `typecheck`, task unit test, `trigger dev` dry run, `env-inventory` | `nech_jobs` / `authenticated` on `private.*`; `owner@` / `admin@` | §2.5 |
| Docs / ADR | ADR header + `Dn` numbering → `docs/adr/README.md` row → the brief's session log → `docs/product/decision-log.md` | `bun run docs:check` | — | §2.6 |
| Billing (DZ-79) | the plan-transition test → the webhook idempotency test → `price-lock.test.ts` → `cooling-off-refund.test.ts` → `apps/api/src/services/access/billing/**`, `/webhook/stripe`, `90_billing.sql`, `packages/permissions/src/plans.ts` | `bun run test --filter=@nech/api`, pgTAP, `typecheck`, `parity:doors`, `env-inventory`, `docs:check` | `owner@` / `other@`; `owner@` / `pat-read` (`billing.write`); `owner@` on a `lapsed` Space | §2.1 · §2.2 · §2.3 |

## 2. Per kind

### 2.1 Schema / RLS

- [ ] File `NN` sits inside the owning context's band (`docs/product/programme.md` §3 rule 3) and the header comment names the context (D39); the migration version is in the stack lane's minute decade with its `-- stack lane: <key>` header (`migration-versions.test.ts`). A new header comment is two lines at most (ADR 0025 D3). So a new migration opens with its lane line and one context line. An edit that touches an older header shrinks it to that shape. When one line of a two-line header is one of the three forms of ADR 0025 D3, review judges the other line.
- [ ] `ENABLE` + `FORCE ROW LEVEL SECURITY`; `revoke all … from anon`; an **explicit grants block** naming `authenticated`, `nech_service`, `nech_jobs` — never `nech_api`, which holds nothing itself (ADR 0009 D4, DS-72). No DELETE grant to `authenticated` on Provider-fed tables (`merged_into_id` / `superseded_by_id`, never hard delete — ADR 0014, I14).
- [ ] `private.*` (`api_keys`, `oauth_*`, `provider_credentials`, `saltedge_customers`, `platform_admin`, `platform_audit`, `platform_settings`, `billing_customers`, `billing_events`): **no** grant to `authenticated` or `nech_jobs`; `nech_jobs` reaches it only through `SECURITY DEFINER` functions, and only `nech_service`, the service rungs' role, holds DML on it (DS-72). The missing grant is the control — a `42501` here is correct behaviour, not a bug to fix (ADR 0009, D20).
- [ ] **Data minimisation** (D68): every new column, in any table of the `public` or `private` schema, carries `comment on column … is '<purpose>'` with the purpose the brief's contract row states, and a field without one is not collected — B02's pgTAP `purpose.test.sql` fails on any `public` or `private` column whose comment is missing or empty. Identity data is the User's verified email (Supabase Auth) and `private.saltedge_customers.eula_accepted_at`, nothing more; a new personal-data column needs a new decision and an ADR naming its purpose, and joins the GDPR export/delete cascade in the same PR.
- [ ] Policies use `private.space_ids_for_user()` with `(select auth.uid())`; `space_id` is the leading column of every index the policy needs; no re-derived predicate. Globals (`merchants*`, `institutions`, `provider_routes`, `securities*`, `fx_rates`, `currencies`, global `categories`) are read-all / write-none for users; writes only through the audited superadmin door (I9, D34).
- [ ] Money: `amount_minor bigint` + `currency char(3)` + `currencies(code, exponent)`; rates `numeric(20,10)`; FX snapshot columns (`base_amount_minor`, `base_currency`, `fx_rate`, `fx_rate_date`) on every monetary row (D19, ADR 0003), except a price (`space_billing`, §2.3). A `numeric(10,2)`, a float, or a bare `amount` is a finding.
- [ ] `effective_date` is generated as `coalesce(authorized_date, booked_date)` and is the only date the row's FX, budgets, recurring and Sankey logic read (D50, ADR 0012).
- [ ] Enums are `text + CHECK` from the vocabulary module; activity types are registry, not CHECK.
- [ ] Realtime: `NN_realtime.sql` broadcast triggers + `realtime.messages` policy; no Postgres Changes publication (D46).
- [ ] Storage policies, `security_invoker` views, `SECURITY DEFINER` functions and constraint triggers are hand-written migration SQL, as every migration is: on the pinned Supabase CLI (2.117.0, pg-delta on) `db diff` never reads `schemas/`, and its output is never pasted unread (AGENTS.md §9). Every function states its own `EXECUTE` grant: a function the owner creates outside `util` is executable by no runtime role until then (DS-73).
- [ ] **Additive-only** (D22, `docs/DEPLOYMENT.md` §4). `safe-merge.sh` applies the migration to `staging` and production **before** the squash, so the code already on `main` must run against the new schema: a drop, rename, in-place type change or tightened CHECK is a finding; the contract step ships ≥ 1 release later as its own PR.
- [ ] **Retention** (DZ-81): the new table's comment ends `retention: <json>` with the clause the brief states, and `docs/PRIVACY.md` §3 has its row (`docs:check` leg `retention`; B02/S3's `retention.test.sql` refuses a table without one).
- [ ] **Billing grants** (DZ-79): `spaces.plan` is absent from the `authenticated` and `nech_jobs` UPDATE grants; `space_billing` has no `nech_jobs` write grant.
- [ ] **Market routes** (DZ-78): a PR that inserts or flips a `provider_routes` row cites a closed `market-review` issue with gates a–h ticked, shows the `provider_routes_list` read-back on all four doors, and changes no connect code path (`second-market.test.ts` green).
- [ ] pgTAP persona matrix: `owner@` sees the row; `other@` sees absence; `pat-read` cannot write; `authenticated` and `nech_jobs` cannot read `private.*`; `INSERT … RETURNING` works for the intended role. The reviewer runs `bun run test` on their own lane stack.
- [ ] After merge the author re-seeds their lane stack (`bun run reset && bun run seed`, `docs/RUNBOOK.md` §local).

### 2.2 Door

- [ ] `.meta({ rest, mcp, scope })` present, or the procedure is on the portal-only list with its reason (credential management, OAuth consent, bank-connect callbacks, Salt Edge EULA acceptance, UI preferences — D21, ADR 0006). `tooling/parity/doors.ts` is green for tRPC + REST `/v1` + MCP + CLI.
- [ ] New scope added to `packages/permissions/src/scopes.ts` with its alias; `merchants.admin` stays non-grantable to third-party tokens (D38); `billing.write` is in no alias (DZ-79).
- [ ] Ladder level is right: `spaceProcedure` (RLS tx) for Space data; `rowScoped` for id-addressed reads with the byte-identical 403 for a missing or foreign row; `privilegedProcedure` only where `private.*` is written and the write is audited; `internalProcedure` only for Trigger → API; `superAdminProcedure(capability)` for globals, AAL2, no act-as (ADR 0009, D34). `spaceProcedure` acts as `authenticated` and the service rungs as `nech_service`, each by `SET LOCAL ROLE` on the `nech_api` connection; a grant to `nech_api` itself is a finding (ADR 0009 D4, DS-72).
- [ ] Router is thin: zod → service → return. Business logic in a router, or a service importing another context's tables, is a finding (`tooling/boundaries.test.ts`).
- [ ] Mutations emit ≥1 audit-band Activity **after commit** with `undo` where the verb is reversible; destructive doors demand the confirm token (I13). Errors follow ADR 0006 D7's one body `{error, code, reason?, requiredScope?, requestId}`: a missing or foreign row → 403 `FORBIDDEN` (byte-identical), a missing scope → 403 `SCOPE_REQUIRED` with `requiredScope`, a state conflict → 409 `CONFLICT`, no confirm token → 412 `CONFIRM_REQUIRED`; never a 500 from a permissive body re-parsed strictly.
- [ ] MCP descriptor carries `readOnlyHint`/`destructiveHint`/`idempotentHint` and the `MCP Tool Called` event name (D62); the view the tool feeds renders exactly the JSON the tool returns.
- [ ] CLI command regenerated from the operationId; `nech <group> <verb> --json` round-trips the same integers.
- [ ] Write path **and** read path shown on all four doors for the ALLOW persona (§4.3).
- [ ] Walk the pair: `owner@` gets the row; `other@` gets absence and the error never names the row; `pat-read` gets 403 with `requiredScope`; naming the tool in the key's `disabled_tools` hides it from `tools/list`.
- [ ] **Merchant governance** (DZ-75): governance doors expose Space-derived text only from submissions or the Promotion-candidate aggregate (I9b), and show Space counts below 3 as "fewer than 3"; no submitter or reviewer id on `merchants` or `merchant_submissions`; every governance write is `confirm: true` with a `platform_audit` row that holds no descriptor or evidence; no `sharp` or other copyleft image library.
- [ ] Logs, Trigger outputs, Sentry context and PostHog properties carry ids and enums only — never an amount, descriptor, Merchant name, email or token (DZ-81).

### 2.3 Money / ledger kernel

- [ ] Pure: no I/O, no `@nech/db`, no `Date.now()`, no env; inputs are plain data (ADR 0003, ADR 0015, ADR 0016).
- [ ] Integers only: minor units in, minor units out; `allocate()` for splits (Σ exact), `round_half_even` for FX (`base_amount_minor = round_half_even(amount × rate × 10^(exp_base − exp_src))`); no float touches money; a `BigInt` leaking past `minorUnits()` is a finding (P7).
- [ ] The invariant the PR implements is a named test (`I2`, `I3b`, `I4b`, `I6`, `I7`, `I8`, `I11`, `I17`, `I18`, `I20` …) and its thresholds trace to a golden built from the owner's anonymised history (P8–P11, D58), never to a guess.
- [ ] `fx_spread_minor` is derived on `transfers` at the outflow `effective_date`, never a synthetic Transaction row; `fee_txn_ids[]` reference real Provider fee rows only (I2, ADR 0015).
- [ ] `flow_type` precedence is D46 and refunds net against the purchase category, never income (I6, ADR 0013); Sankey Σ sources = Σ sinks per period (I3b).
- [ ] `finance-math` uses `financial` as the test oracle; card interest is the transactor/revolving state machine with per-bucket ADB × DPR (I11, ADR 0016); loan interest is recognised exactly once (I17).
- [ ] The reviewer re-derives one published number by hand from the fixture (a transfer spread, one card cycle's interest, one month's I3b balance) and writes the arithmetic in the review.
- [ ] Budgets (ADR 0017, DZ-73): I22 holds for every currency on every day of the goldens; Budgets reads Ledger only through `budgetRows` / `balanceOn`.
- [ ] Investments (DZ-80): a quantity or price as a JS number, or stored outside `numeric(38,18)`, is a finding; a cost-basis method, matching window or country in code is a finding — it is a `cost_basis_rules` row; a quote-unit shift applied anywhere but ingest or the trade and price Doors is a finding; a Disposal computed against zero or missing cost is a finding (missing acquisitions are `not_available`).
- [ ] Exception: `space_billing.price_minor` + `currency` is a price, not a ledger amount — integer minor units, no FX snapshot (DZ-79).

### 2.4 UI

- [ ] Data paths are exactly two: tRPC to the Fly API and supabase-js with the user JWT (auth, signed URLs, Realtime broadcast). Any `DATABASE_*`, `SUPABASE_SECRET_KEY` or Drizzle import under `apps/dashboard` is a finding (ADR 0005).
- [ ] nuqs for every piece of URL state; no raw `useSearchParams`; server prefetch + `HydrateClient` for every suspense query; no `useEffect` state sync.
- [ ] Tokens only — no raw palette classes; 6px radii on controls/cards/sheets, square dense tables, system theme default, amounts in Geist Mono tabular figures (D24, D51, ADR 0007). `StatusChip` = colour + word.
- [ ] State vocabulary `loading | updating | partial | not_available | empty | error`; `partial` and `not_available` never render as 0; `history_complete_from` draws the hatched pre-history region (final §7 shared contract).
- [ ] Every chart is a `'use client'` island with a deterministic initial size, a `DataTableTwin`, an `aria-label` and `prefers-reduced-motion` honoured.
- [ ] Merchant and Institution logos render as plain `<img loading="lazy" referrerpolicy="origin">`, never `next/image`; identification-only ≤128px; never on auth screens.
- [ ] Copy comes from `packages/i18n` catalogue keys (ICU; one key per whole sentence; ICU plurals; no fragments or injected inflecting words; names from `Intl.DisplayNames`; DZ-86, ADR 0023), with en-GB as the source; glossary terms verbatim; the `docs:check` forbidden-words leg (scope `ui`, catalogues included; `docs/product/glossary.md` §Forbidden words) is green; numbers, dates and money formatted per User with `Intl`.
- [ ] Empty / loading / error / denied states reachable in the e2e lane tag; mobile 390 checked; axe clean; kbd hints where the spec lists keys.
- [ ] Home (`/`) keeps DZ-74: Assistant input (top from md, bottom below md), Attention strip only when non-empty and never for suggestions, Widgets safe to spend · upcoming bills · money flow · net worth at fixed heights, Sample preview never written.
- [ ] Assistant changes (DZ-74): every new mutation Door is classified in `CHAT_WRITE_POLICY`; confirm and `approve` Doors wait for Approval and the model never sees a confirm token (I23); an injected-descriptor fixture runs no gated call; markdown renders no images and no non-Nech links; the prompt keeps information-not-advice.
- [ ] The two persona links side by side (`owner@`, `other@`), light + dark, in the `## Screenshots` comment (D64).

### 2.5 Jobs

- [ ] Payload zod schema carries **IDs and cursors only** — no rows, no descriptors, no tokens (ADR 0005); outputs are counts and ids, tags are opaque ids, metadata and `ctx.log` lines carry ids only, and `apps/jobs` has no `console.*` — Trigger.dev Cloud stores run data in AWS `us-east-1` (D66, R15). Idempotency key `task:entity:cursorOrHash`.
- [ ] `queue.concurrencyLimit ≤ 10` on DB-touching tasks; per-run pool `max: 1`; crons via `gatedCron` on `NECH_CRONS_ENABLED`; one fan-out cron per family, never a per-Space schedule.
- [ ] Database as `nech_jobs`; no read of `SUPABASE_SECRET_KEY`, `NECH_ENCRYPTION_KEY` or a Provider key (`env-inventory` refuses them on Trigger). Anything needing a decrypted token or Storage calls the API through `internalProcedure` with `connection_id`.
- [ ] Email and push only through `internalProcedure notifications.send`; no Resend or VAPID key on Trigger (DZ-76).
- [ ] Logs, Trigger outputs, Sentry context and PostHog properties carry ids and enums only — never an amount, descriptor, Merchant name, email or token (DZ-81).
- [ ] Triggered **after commit** with the inline fallback for local/CI runs; status via `sync_runs` + Broadcast-from-DB; failure leaves a visible state, never a silent retry.
- [ ] Post-upsert fan-out order honoured: enrich → transfers → duplicates → recurring → inbox.match → rollup → broadcast.
- [ ] Webhook routes write `provider_webhooks` first, verify over raw bytes, answer 200 on drop, never throw at module scope.
- [ ] `trigger dev` dry run recorded in the PR; task id unique; secrets rows added to `docs/DEPLOYMENT.md` §5.3.

### 2.6 Docs / ADR

- [ ] ADR header per ADR 0010 (Status · Date · Deciders · Implements · Amends/Builds on · Context); decisions numbered `### Dn`; index row in `docs/adr/README.md`; `Accepted · B<n>` stamped only by the PR that lands the decision in code, never by a docs-only PR.
- [ ] Block brief: session log row appended (`docs/product/sessions.md` §8). The block's `programme.md` §5 status line and any new `DS-n` row arrive as a pending fragment `docs/product/pending/<branch-slug>.md` (`programme.md` §3 rule 9); a session PR that edits `programme.md` §5 Status or `decision-log.md` directly is a finding. New open questions go in the brief's `## Open questions` with a default.
- [ ] Glossary terms used verbatim; `docs:check` forbidden-word leg green; identifiers in backticks; British English.

## 3. Persona pairs (seeded by B04 `seed-and-reset`; `docs/RUNBOOK.md` §local)

| Question the PR raises | ALLOW | DENY | What DENY must look like |
|---|---|---|---|
| The owner's own rows (Accounts, Transactions, Transfers, Inbox items …) | `owner@` | `other@` (a second User with their own Space) | absence in lists; on an id-addressed door the 403 byte-identical to a missing row (ADR 0006 D7, ADR 0009 D2) — never a body that confirms existence |
| A write with a read-only token | `owner@` (Supabase JWT) | `pat-read` (API key scoped `*.read`) | 403 `{code:"SCOPE_REQUIRED", requiredScope:"<ctx>.write"}`; the MCP tool is absent from `tools/list` when in `disabled_tools` |
| `private.*` — tokens, API keys, OAuth rows, Salt Edge customer ids | the Fly API inside `privilegedProcedure` (as `nech_service`) | a raw `authenticated` read; a raw `nech_jobs` read; `nech_api` without its role switch | `42501`; `nech_jobs` succeeds only through the named `SECURITY DEFINER` function |
| Platform Admin doors (`merchants_review_queue\|approve\|reject\|update\|retire\|takedown\|merge`, the `(admin)` route group) | `admin@` at AAL2 | `owner@`; `admin@` without AAL2 | FORBIDDEN; a Platform Admin never sees a User's Transactions |
| A destructive door (`duplicates_merge`, `transactions_delete`, `imports_undo`, `connections_disconnect`) | `owner@` with the confirm token | `owner@` without it | refused with the confirm-token error; nothing written; no Activity |
| Jobs | `nech_jobs` on `public` Space tables | `nech_jobs` on `private.*` | denied except via `SECURITY DEFINER` |
| A real-bank connect before the Live cut-over (Test access, DZ-84) | `owner@` (the Space named in `saltedge.test_access`, client status `test`, country in `countries`) | `other@`, plus `owner@` for a country outside `countries` | `not_enabled` / `provider_unsupported` with the CSV sentence on all four doors; no Provider call made; no Connection row |
| Erasure (`profile_delete`, `profile_delete_cancel`, DZ-81) | `owner@` (Supabase JWT; scope `profile.delete`) | `pat-read`, an `all` key, an OAuth token | 403 `SCOPE_REQUIRED` with `requiredScope: "profile.delete"`; nothing written; no Activity |

`admin@` alone proves nothing — it is also a User with a Space.

## 4. Cross-cutting checklists

### 4.1 Boundary
- [ ] One context per PR or a named event; `packages/<ctx>` pure; routers thin; `packages-never-import-apps` and `api-never-imports-apps` green (`tooling/boundaries.test.ts`).

### 4.2 Money and dates (THE Nech defect class)
- [ ] Every amount is an integer in the Account's currency; `original_*` carries a Provider's foreign amount; a row that cannot be reconciled is `status=needs_review`, never silently converted (I12).
- [ ] FX at `effective_date` for spend, at report date for balances and holdings; a missing rate blocks the row, never defaults 1:1 (I10). Cost basis converts each trade at its own date into the tax currency; holdings convert at the report date (DZ-80).
- [ ] `kind ∈ {transfer, cc_payment, cash_advance, balance_transfer, loan_payment, cash_withdrawal}` never counts as spend or income (I3); in budgets it follows ADR 0017 D3 — no effect between counted Budget Accounts in one currency, `cc_payment` uses up its Card payment Envelope, boundary Transfers use up a linked Envelope or reach the pool (I16); `locked_fields` survive sync, enrichment and Rules (I5).
- [ ] "not available" and "partial" are states, not zeros.

### 4.3 Write path vs read path
The write is right; the read-back is absent, projected wrong, or hidden by RLS. Tests asserting on what was written do not catch it.
- [ ] After the mutation the PR shows the same data coming back through tRPC, REST `/v1`, the MCP tool and `nech … --json` for the ALLOW persona — the same integers on all four.
- [ ] Encoded vs raw ids agree between URL, body and row (double-decode = 500).
- [ ] A second capability on the same screen (list + count, card + sheet) was exercised — the second 403 is invisible to a green gate.
- [ ] Parity where a read model exists: `render == API == stored` (Sankey node totals, calendar chips, net worth hero).

### 4.4 Secrets and runtimes
- [ ] `docs/DEPLOYMENT.md` §5 has a row for every new variable in every runtime whose code reaches it; Vercel carries no `DATABASE_*` / `SUPABASE_SECRET_KEY`; Trigger carries no `NECH_ENCRYPTION_KEY` / Provider key (`tooling/env-inventory.test.ts`).
- [ ] Model ids come from `NECH_MODEL_FAST` / `NECH_MODEL_SMART`; no date-suffixed or retired literal (`model-ids.test.ts`, D36).
- [ ] Every Gateway call goes through `gatewayOptions()` (`zeroDataRetention: true`), and none uses the Files API, Batches or code execution (DZ-81).

### 4.5 Data minimisation (D68)
- [ ] Every new stored field — column, jsonb key, Storage object, Activity payload, job output or log field — has a documented purpose; a field without one is not collected. A column states it as a non-empty `comment on column` taken from the brief's contract row (`purpose.test.sql` covers every column of every `public` and `private` table). Personal data beyond the User's email and the Salt Edge EULA timestamp needs a new decision and an ADR naming its purpose.

### 4.6 Nech only (D71, D72)
- [ ] Code, comments, docs, file names and commit messages describe Nech only: no other codebase named, no path into one, no origin or attribution header on a file, no licence text for copied code. A constant or an algorithm is justified by the brief, an ADR or a golden. Only the files under the agent tooling paths of ADR 0025 D1 can name the agent plugins and hold their MIT notices. No session edits those files by hand. The docs of record, `tooling/never-name.ts` and its test can cite the five paths as paths, and a citation is not a finding (ADR 0025 D1).
- [ ] A new dependency's licence is on the allowlist (`licenses` leg, D71), or its `EXCEPTIONS` row is approved by this review and recorded in the PR's `## Hardening <n>` comment with each package named and its reason (ADR 0024, DZ-87); nothing listed in `tooling/never-build.txt` returns (`never-build` leg, ADR 0002); no tracked file holds a token whose SHA-256 `tooling/never-name.sha256` lists (`never-name` leg, ADR 0001 D2) — that list holds tokens of codebases the docs must not name (DZ-72), and the owner adds a hash, never a word. The `never-name` leg skips the agent tooling paths of ADR 0025 D1. The list holds no token of the agent plugins, so this review keeps their names out of every other file and every commit message.

### 4.7 Notifications and mail (D76)
- [ ] A row in `NOTIFICATION_DEFINITIONS` (`packages/notifications/src/registry.ts`, ADR 0019) for every new notify-band type, with `class` `service|security|legal`, `copyKey` and `entityScope`.
- [ ] No promotional content or tips in any email.
- [ ] Subject test green: no amounts, names or identifiers in a subject or push text; a `legal` notice's body carries its statutory fields (amount, due date, how to cancel) whatever `email_detail` says, its subject none.
- [ ] The minimal-mode body shown in a Mailpit screenshot beside full mode.
- [ ] No signed URL or account identifier in mail.
- [ ] RFC 8058 `List-Unsubscribe` headers on service-class mail, never on security or legal notices; the HMAC token names the Space and its types.
- [ ] Render deterministic (the Resend `Idempotency-Key` is the delivery id); quiet hours, caps and freshness respected.
- [ ] Push payload: ids, `count` and the type's fixed `title` and `body`, rendered by the API in the recipient's copy locale — never an amount or a name (ADR 0019 D10).

## 5. Session hand-off acceptance

A session PR is accepted when all of these are true:
1. Gates green in the transcript: `typecheck`, `biome format .` then `bunx turbo lint --force`, `test`, `build`, lane-tagged e2e, `docs:check`, plus the kind-specific gates of §1.
2. The brief's `### S<m>` checklist is ticked by checkpoint commits and the 5-line session log row is committed (D65).
3. `## Screenshots` comment present or `no-ui-change` justified (D64); `## Hand-off` comment on PR and issue.
4. Pending fragment written (`docs/product/pending/<branch-slug>.md`: the block's §5 status line, any `DS-n` rows from the stack lane's id block); the ADR(s) the session implements are cited as `ADR nnnn Dn` in code or tests and stamped `Accepted · B<n>` (or given a `Landed:` line) by this PR if it lands them.
5. Seed extended for new tables and personas; `docs/RUNBOOK.md` updated if an operating procedure changed; `docs/DEPLOYMENT.md` §5 updated if a variable was added.
6. Every commit pushed; migration filenames re-stamped after each merge of the base; append-only shared files edited only inside the lane's section, any other shared file only by a spine PR (`programme.md` §3 rules 5–6).
7. The next session in the brief can start from the brief alone — hand it to a fresh agent in plan mode; a question it must ask is a gap to fix before merge.

## 6. Merge rules

- **Draft first.** The draft PR opens at the first checkpoint, not at the end, so CI, Greptile threads and screenshots accumulate on it (D65). `ready_for_review` arms the `pr-screenshots` and `session-log` gates.
- **Squash via `tooling/merge/safe-merge.sh <pr>`**, never the GitHub button and never `--admin` — except in W0 before B03/S5 lands the script, when the session checks the same conditions by hand and runs `gh pr merge <pr> --squash --match-head-commit <head-sha>` (`docs/product/sessions.md` §0, the W0 merge row). It refuses unless: the PR is not a draft; a **clean stop** covers the head; the **exact-tree rule** holds; every review thread, Greptile's included, is resolved; the body opens with `Part of #<issue>` and contains no closing keyword; and `pr-screenshots` and `session-log` are satisfied. The squash title is `<pr-title> (#<pr>)`, and the squash commit keeps the `Claude-Session:` trailers. These merge conditions, the clean stop and the exact-tree rule are written here and nowhere else; every other document points here. The W0 command also takes `--subject "<pr-title> (#<pr>)"` and `--body-file <squash-body>`. Without them, the repository default puts the commit title or every commit message of the branch into the squash commit. `<squash-body>` is a new file outside the clone. It holds the line `Hardened with pr-review-hardening (DZ-87): clean final gate after <n> iterations. Part of #<issue>.`, an empty line and the session trailers. The subject and the file name no other codebase (ADR 0025 D4).
- **Clean stop (DZ-87).** The PR's latest `## Hardening <n>` comment (§0) records n ≥ 2, zero blocking findings, every available gate at exit 0 and the decision `stop_clean`, and it **covers** the head: the merged head is the hardened head (the SHA that comment names), or is reached from it only by merges of the base that applied without conflict and without hand edits. B03/S5's `tree-gate.ts` implements this check and its fixtures (including a conflicted merge resolved by hand, refused). Anything else — any other commit after the hardened head, or a head that does not descend from it — needs a new hardening iteration on the new head.
- **Exact-tree rule.** `check` is green on the **exact head SHA**, and right before the squash, after `git fetch`, that head contains the current base branch (`git merge-base --is-ancestor origin/<base> <head-sha>` holds), so the tree CI tested is the tree that lands. Branch protection is unavailable on this private repository (its API answers 403), so the script — in W0, the session — checks it, never GitHub. If the base has moved, merge it in, push, and check every condition again. Before B01/S1 puts `check.yml` on `main`, a branch without it has no `check`; it merges instead on the hardening deterministic gate re-run on that exact head, its exit codes posted on the PR.
- **Taking the base in.** A branch takes its base's changes — a stacked branch, its parent's — by merging the base in (`git merge origin/<base>`), never by a rebase or a force-push (DZ-87): a rebase rewrites the hardened SHA out of the head's history, so no clean stop covers the new head. A clean merge of the base keeps the clean stop; a merge with a conflict or a hand edit, a migration filename re-stamped after it, or any other commit needs a new hardening iteration.
- **A non-clean stop never merges.** A hardening run that ends `stop_recurring` or `stop_principled_incompletion` returns the PR to draft, adds the GitHub label `hardening-blocked` (creating it with `gh label create hardening-blocked` if it is missing) and posts its unresolved findings with the exact reason, as the skill's final report states them, on the PR and on the session issue. The board decides each such PR at its next docs PR — fix the brief, split the session or close the PR — and no later session reads "hardening ran" as permission to merge (DZ-87).
- **Migrations merge after they are applied.** For a PR that adds files under `packages/supabase/supabase/migrations/`, `safe-merge.sh` dispatches `production.yml`'s `migrate` job (definition from `main`, `migrate_pr=<n>`), waits for the `staging` and production read-back, and only then squashes (D22, `docs/DEPLOYMENT.md` §4). If the squash then fails, that PR merges next — production now holds its versions (`docs/DEPLOYMENT.md` §8).
- **Batches go through `tooling/merge/merge-queue.sh`**: serial — merge the base in, re-run `check`, merge — one PR at a time. **Red-`main` hold:** nothing merges while `main`'s `check` is red; the fixing PR goes first.
- **Review threads** — Greptile's, the hardening reviewer's and any a person opens — are answered on the PR and resolved before merge; resolving a thread with neither a fix nor a reply is a finding against the session (DZ-87).
- **After merge** the author re-seeds their lane stack and posts the `## Hand-off` comment if it is not already there.
