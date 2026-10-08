# 0001 — Nech is a permitted fork of midday: the permission is recorded in `NOTICE.md`, every midday-derived file carries a provenance header until the written permission is on file, and a never-port list keeps midday's B2B and dead subsystems out

- **Status:** Proposed · lands B01
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D1, D9 (plan table); wayfinder T1
- **Amends:** none — first record
- **Builds on:** — (ADR 0002 pins the fork; ADR 0010 fixes Nech's own citation forms)
- **Needs:** T1 — the creator's permission in writing (HITL); until it is on file §D2's headers are mandatory and §D1's fallback stays armed
- **Context:** — (programme-wide; Platform owns `NOTICE.md`)

## Context

**What:** on what legal footing Nech copies midday's expression, how a copied file is marked, and which midday subsystems may never be carried over. **Why:** midday is AGPL-3.0 with a non-commercial clause and Nech is a closed, commercial, hosted product; the owner has the creator's permission, but a verbal permission does not tell a later session which files must be rewritten if it is withdrawn or narrowed, and a fork without a never-port list drags midday's invoicing, CRM and dead job copies into every grep. **How:** one regime (fork with permission, written permission as a gate), one header form checked by `docs:check`, one `NOTICE.md` of record, one never-port table with the symbol greps that enforce it.

Verified at `midday@e5f45ed0d` (ADR 0002 D1) and in the owner's repositories:

| Fact | Evidence |
|---|---|
| midday is AGPL-3.0 with a non-commercial clause; commercial use needs a licence from the author | `midday:LICENSE:1` "Copyright (c) 2023-present Midday Labs AB." followed by the unmodified AGPL body; `midday:README.md:82-87` "licensed under the AGPL-3.0 for non-commercial use … contact … engineer@midday.ai" |
| Nech is closed, commercial and hosted (nech.ai), operated by Comonad Limited (UK) from a private repository | D9, D47 |
| The owner has the creator's permission to fork; whether it is written is open | plan §Context ("permission from creator"); plan §Unresolved questions, T1 |
| The sibling programme chose reimplementation because it had only a verbal agreement | `cadae ADR 0041 D1` — "reimplement, never copy"; that regime is Nech's per-subsystem fallback, not its default |
| The header and grep shape Nech reuses | `cadae ADR 0041 D3` (never-port greps in `docs-check.test.ts`), `cadae ADR 0041 D5` (provenance header forms) |
| What is carried, adapted and dropped | ADR 0002 D3–D5 |

## Decisions

### D1 — Regime: fork with permission; the written permission is a gate, not a precondition

Nech forks midday (ADR 0002) now. T1 obtains the permission in writing with this scope: copying and modifying midday's expression into a closed, commercial, hosted product operated by Comonad Limited, without the obligations the AGPL would otherwise attach to a network service. If T1 is not on file by the end of W0, the owner triages every subsystem on the manifest (§D2) into *own expression* (rewritten) or *clean-room* (`cadae ADR 0041 D1` regime: learn from docs, write from a description, never translate line by line); the triage is an amending ADR and each affected block brief gains a session. Nothing in W0 blocks on the reply.

### D2 — Every midday-derived file carries a provenance header; a manifest makes the set checkable

| File kind | First line |
|---|---|
| `.ts`, `.tsx`, `.js`, `.mjs` | `// Derived from midday <path> @e5f45ed0d — <what changed>` |
| `.sql` | `-- Derived from midday <path> @e5f45ed0d — <what changed>` |
| `.css` | `/* Derived from midday <path> @e5f45ed0d — <what changed> */` |
| `.md`, `.mdx` | `<!-- Derived from midday <path> @e5f45ed0d — <what changed> -->` |
| own code after a midday conception | `// Design after midday <path> — own implementation` |

`<path>` is the file's path in midday at the pin; `<what changed>` is one clause ("renamed to spaces", "money → minor units", "unchanged"). B01/S1 writes `tooling/provenance/midday-files.txt` — every path that survives the import — and B01/S3 prunes it after the big-delete. A later lift from midday appends its path to the manifest in the same PR. `bun run docs:check` leg `provenance` asserts: (a) every manifest path that still exists starts with the header; (b) no header names a path outside the manifest; (c) once `NOTICE.md` records `status: written` (§D3), (a) is relaxed to a warning and (b) plus §D4 stay fatal.

### D3 — `NOTICE.md` is the record of the permission

| Field | Value at the docs PR |
|---|---|
| Upstream | midday — Midday Labs AB — AGPL-3.0 + commercial clause — `github.com/midday-ai/midday` @ `e5f45ed0d` |
| Permission | who gave it, date, channel, quoted sentence |
| Status | `verbal` until T1 lands; then `written` with the date and where the document is kept |
| Licensee | Comonad Limited (UK), operator of nech.ai |
| Non-affiliation | Nech is not endorsed by or affiliated with Midday Labs AB |
| Third-party notices | midday's own dependency notices carried over unchanged |

The repository stays private (D9); `NOTICE.md` is the only place the licence facts live, and `docs:check` fails when a field is missing or `Status` is outside `{verbal, written}`. midday's own `LICENSE` — the AGPL-3.0 text with its copyright line `Copyright (c) 2023-present Midday Labs AB.` — is kept verbatim at `LICENSES/midday-AGPL-3.0.txt` from B01/S1 and referenced from `NOTICE.md` §3: a derived work keeps the notice the AGPL requires, and §D1's clean-room fallback keeps its evidence. It is removed only by an amending ADR once `NOTICE.md` records `written` permission whose scope covers its removal.

### D4 — The never-port list, enforced by `docs:check`

Never carried over, under any name; the replacement decision is named so a session does not re-derive it:

| midday symbol or path (at the pin) | Why never | Replacement |
|---|---|---|
| `numericCasted` money type (`packages/db/src/schema.ts:40`, `transactions.amount numeric(10,2)` at `:376`) | float money | ADR 0003 D1–D2 |
| `exchange_rates` latest-only, `rate numeric(10,2)` (`:1155-1160`) | no history, 2 dp | `fx_rates` — ADR 0003 D3 |
| `transactions.internal` boolean + excluded categories as the transfer model | transfers by flag | `transfers` pair table — ADR 0015 |
| `teams`, `users_on_team`, `user_invites`, `withTeamPermission`, `teamCache` | multi-user tenancy | ADR 0004 |
| `ignoreDuplicates: true` upsert (`packages/jobs/src/tasks/bank/transactions/upsert.ts:55`) | never applies `modified` | ADR 0014 |
| `schedules.create` per tenant (`tasks/bank/setup/initial.ts:22`, `scheduler/ensure-bank-schedulers.ts:68`); `TRIGGER_ENVIRONMENT !== "production"` gate (`bank-scheduler.ts:12`, `ensure-bank-schedulers.ts:41`) | schedule caps; staging never syncs | fan-out crons + `gatedCron` — ADR 0005 D4 |
| full-row task payloads (`tasks/bank/sync/account.ts:199` `triggerAndWait({ transactions })`) | PII in a third-party cloud | IDs-only — ADR 0005 D2 |
| `SUPABASE_SECRET_KEY` on jobs (`packages/supabase/src/client/job.ts:7`) | service role off-platform | `nech_jobs` — ADR 0005 D3 |
| `postgres_changes` (`apps/dashboard/src/hooks/use-realtime.ts:75-95`), `useRealtimeRun` (`use-sync-status.ts`) | forbidden realtime shape | Broadcast-from-DB — ADR 0005 D1 |
| `@midday/cache/*` Redis caches (`apps/api/src/rest/middleware/auth.ts:4-5`), `primary-read-after-write.ts` | Redis; replicas | `packages/cache` LRU — ADR 0005 D8, ADR 0009 |
| `OpenAPIHono` / `createRoute` (`apps/api/src/index.ts:5,29`) and `apps/api/src/schemas/*` | second OpenAPI generator | registry — ADR 0006 D1 |
| `@ai-sdk/openai`: `text-embedding-3-small` (`chat/tools.ts:48`), `gpt-4.1-mini` (`chat/assistant-runtime.ts:51`) | vendor set | Anthropic via AI Gateway — D36 |
| `claude-3-haiku-20240307` (`trpc/routers/transactions.ts:276`) and any date-suffixed model id | retired at the pin | `NECH_MODEL_FAST` / `NECH_MODEL_SMART` + `model-ids.test.ts` |
| Postmark inbox webhook (`rest/routers/webhooks/inbox/index.ts`) | wrong provider | Resend inbound — B19 |
| providers `teller`, `enablebanking`; webhooks `polar`, `stripe`, `sendblue`, `telegram`, `whatsapp`, `teller` | out of scope | ADR 0008 D6 |
| `packages/jobs/src/tasks/{inbox,document}` (253 / 95 lines) | stale copies of the worker | `apps/worker` processors ported — ADR 0002 D4 |
| `apps/{worker,desktop,engine,docs}`; packages `invoice`, `accounting`, `customers`, `app-store`, `connectors`, `bot`, `plans`, `workbench`, `desktop-client`, `engine-client`, `job-client` | midday's B2B surface | plan §Out of scope |
| `transaction_enrichments` (`schema.ts:2279`, dead) | unused | `merchants` + `merchant_aliases` — B18 |
| dashboard `output: "standalone"`, `image-loader.ts`, `Dockerfile`, `railway.json` | Railway shape | Vercel — ADR 0005 D8 |

`tooling/docs-check.test.ts` greps `apps/` and `packages/` for `numericCasted`, `exchangeRates`, `ignoreDuplicates`, `postgres_changes`, `useRealtimeRun`, `withTeamPermission`, `OpenAPIHono`, `@ai-sdk/openai`, `claude-3-`, `POSTMARK`, `teller`, `enablebanking`, `@midday/`, `TRIGGER_ENVIRONMENT`, `schedules.create(`. A legitimate occurrence (a fixture, a comment naming the never-port) is allow-listed in the test with a reason; the list only grows.

### D5 — The word "midday" never appears in UI copy, brand assets or emails

Glossary forbidden alias. Permitted only in `NOTICE.md`, `docs/`, provenance headers and test fixtures. `docs:check` leg `forbidden-words` greps `apps/dashboard/src`, `apps/website`, `packages/email`, `packages/ui/src/components` and the brand folder (ADR 0007 D6).

### D6 — Donor citation forms

`midday:<path>@e5f45ed0d` for carried expression (the pin is the only midday revision ever cited); `cadae:<path>` and `shocking-energy:<path>` for the owner's own code, ported as-is with the first line `// ported from cadae:<path> @ <sha> — <what changed>` (or `// ported from shocking-energy:<path> @ <sha> — <what changed>`; `--`, `/* */` and `<!-- -->` forms as in §D2); a cadae decision is `cadae ADR NNNN Dn`, never bare `ADR NNNN` (which `docs:check` resolves against this directory). ADR 0010 fixes Nech's own `ADR NNNN Dn`, `§Dn` and `D<n>` forms.

## Consequences

- Easier: any session can list what came from midday (`midday-files.txt`), see what changed in it (the header clause) and know the day the licence risk closed (`NOTICE.md`).
- Harder: B01 edits the first line of every carried file; later lifts must touch the manifest; the never-port greps make a few test fixtures carry an allow-list reason.
- Forbidden: re-syncing from upstream (ADR 0002 D1); a carried file without a header; a header naming a path outside the manifest; any symbol in §D4; "midday" in copy.
- Tests that prove it: `docs:check` legs `provenance` (manifest ↔ headers), `never-port` (§D4 greps), `forbidden-words` (§D5), `notice` (§D3 fields); B01's PR gate requires a non-empty manifest and a green `apps/api/src/__tests__`.
- Landed by: B01/S1 (import, manifest, headers, `LICENSES/midday-AGPL-3.0.txt`), B01/S3 (big-delete prunes the manifest), docs PR (`NOTICE.md` with `status: verbal`).

## Alternatives considered

- **Reimplement only (`cadae ADR 0041` regime).** Rejected: the permission exists; clean-rooming the dashboard shell, the inbox matcher and the MCP server would consume W0–W2.
- **`NOTICE.md` alone, no headers.** Rejected: if T1 fails nobody can tell which files must be rewritten.
- **Wait for the written permission before forking.** Rejected: W0 would block on an external reply; §D1's gate gives the same protection.
- **Public repository under AGPL.** Rejected: D9; the open-source posture is G7, revisited before B34.

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Ticket | Question | Default until decided | Decide by |
|---|---|---|---|
| T1 | Is the permission written, and does its scope cover a closed commercial hosted product? | `verbal`; headers mandatory | before B01/S1 |
| — | If T1 fails: which subsystems are rewritten first? | dashboard shell last; `packages/documents` and inbox matching first | end of W0 |
| G7 | Open-source / self-host posture | hosted-only, private | before B34 |
