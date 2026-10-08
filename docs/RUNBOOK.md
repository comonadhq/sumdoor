# RUNBOOK — Nech

**What:** the operating procedures an agent or the owner runs by hand — local stacks and ports, the hosted Supabase checklist, lane stacks, the Salt Edge and Plaid lifecycles, Resend inbound, the backup/restore drill and incident basics. **Why:** these steps are not gated by CI and therefore drift; written once with the exact ports, commands and dates they keep three lanes off each other's databases and the owner's bank Connections alive through the Salt Edge Test-status clock. **How:** each § is self-contained. The port tables in §local are test fixtures — `tooling/stack/lanes.test.ts` asserts they equal `LANE_PORTS` cell for cell (D63) — so change both or neither. Deployment facts (topology, variables, pipeline) live in `docs/DEPLOYMENT.md`; this file never repeats them.

| § | Section |
|---|---|
| local | ports, portless, bootstrap, seed and reset, personas |
| supabase | hosted project checklist |
| stack:new | per-worktree lane stacks |
| saltedge | Pending → Test → Live/Partner, keys, callbacks, the 90-day clock |
| plaid | sandbox now, Production request for Comonad Limited |
| resend | inbound mail: MX, webhook, limits (R5) |
| backup | backup and restore drill |
| incident | first ten minutes, known failure shapes, data-fix policy |

## §local — development environment

Apps run on fixed ports behind the machine-global portless proxy (TLS on; routes persisted in `~/.portless/routes.json`). Only the Next apps go through portless; **the api and Supabase stay on raw ports** so Realtime, SSE and auth bypass the proxy. Nech owns the `35xx` app block and the `548xx` Supabase block; every other block is used by other local projects on the owner's machine (D63).

**The aliases are already registered** (2026-10-08): `~/.portless/routes.json` carries `nech.localhost → 3500`, `app.nech.localhost → 3501` and `docs.nech.localhost → 3503` beside other local projects' routes, and `~/Projects/portless-up.sh` re-creates them after a proxy reset. Check with `portless list`; run the lines below only if one is missing.

```sh
portless alias nech      3500   # apps/website   → https://nech.localhost
portless alias app.nech  3501   # apps/dashboard → https://app.nech.localhost
portless alias docs.nech 3503   # apps/docs      → https://docs.nech.localhost
```

Default stack (`packages/supabase/supabase/config.toml`, `project_id = "nech"`; `site_url = "https://app.nech.localhost"`, `additional_redirect_urls = ["http://localhost:3501/**", "https://app.nech.localhost/**"]`):

| Service | URL | Port |
|---|---|---|
| website | https://nech.localhost | 3500 |
| dashboard | https://app.nech.localhost | 3501 |
| api | http://localhost:3502 (raw) | 3502 |
| docs | https://docs.nech.localhost | 3503 |
| Supabase shadow · api · db · studio · mailpit · smtp · analytics · vector | http://127.0.0.1:5482x | 54820 · 54821 · 54822 · 54823 · 54824 · 54825 · 54827 · 54828 |

Lane stacks (`bun run stack:new <lane>`, §stack:new). App block: website +0, dashboard +1, api +2, docs +3. Supabase block: the base **is the shadow port**; api +1, db +2, studio +3, mailpit +4, smtp +5, analytics +7, vector +8.

| Lane | `project_id` | website | dashboard | api | docs | shadow | api | db | studio | mailpit | smtp | analytics | vector |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| default | `nech` | 3500 | 3501 | 3502 | 3503 | 54820 | 54821 | 54822 | 54823 | 54824 | 54825 | 54827 | 54828 |
| a | `nech-a` | 3510 | 3511 | 3512 | 3513 | 56720 | 56721 | 56722 | 56723 | 56724 | 56725 | 56727 | 56728 |
| b | `nech-b` | 3520 | 3521 | 3522 | 3523 | 56820 | 56821 | 56822 | 56823 | 56824 | 56825 | 56827 | 56828 |
| c | `nech-c` | 3530 | 3531 | 3532 | 3533 | 56920 | 56921 | 56922 | 56923 | 56924 | 56925 | 56927 | 56928 |
| ops | `nech-ops` | 3540 | 3541 | 3542 | 3543 | 57020 | 57021 | 57022 | 57023 | 57024 | 57025 | 57027 | 57028 |

`tooling/stack/lanes.ts` `FORBIDDEN_BASES = [54320, 54330, 54420, 54520, 54620, 54720, 56020, 56120, 56220, 56320, 56420, 56520, 56620]` (D63, measured 2026-10-08): `54320` is the Supabase CLI default; `54330`, `54420`, `54520`, `54620`, `54720` and `56020`–`56620` are used by other local projects on the owner's machine. `stack:new` refuses them whatever `--base` says. App ports are taken too: `30xx` (framework defaults); `31xx`, `32xx`, `33xx` and `3400`–`3479`, used by other local projects on the owner's machine; `8899` (`subdomain.localhost`).

**Bootstrap** (`bun run dev-bootstrap` → `tooling/scripts/dev-bootstrap.sh`): checks `.bun-version`, Docker, the pinned Supabase CLI and the three portless aliases (prints the lines above if missing); renders the root `.env` from `.env.example` for the default stack; `supabase start` on 5482x; `supabase migration up`; `bun run seed`; prints the port map. Then:

```sh
bun dev                                  # all apps on the default stack
bun run dev:web | dev:app | dev:api | dev:docs
bun run dev:jobs                         # trigger dev — default stack only (one TRIGGER_PROJECT_REF per machine)
bun run test · bun run docs:check · bun run typecheck · bun run build   # gates, via tooling/gates.ts, never &&
bun run shots --routes /transactions,/flow                              # D64 screenshots on your lane stack
bun run session start|checkpoint|handoff|resume|stale B07/S2           # D65
```

**Seed and reset** (skill `seed-and-reset`, B04): `bun run seed` and `bun run reset` run freely on a lane stack you own. On the **shared default stack, never** `bun run supabase:reset` / `supabase db reset` — it belongs to the owner's browser sessions and the only `trigger dev` worker; to start clean, reset your own lane (`bun run stack:down <lane> --purge && bun run stack:new <lane>`). Re-seed after every `bun run test` on any stack (`bun run test ; bun run seed` — pgTAP and query suites write). Seed data is synthetic only — the `pr-screenshots` bucket is public (D64); the owner's CSV fixtures (T10, D58) live in the private fixtures folder outside the repo and reach the repo only as anonymised goldens.

**Seeded personas** (names fixed here so REVIEW §3 and briefs can cite them; B04 lands the seed). Sign-in is email OTP read from Mailpit (`http://127.0.0.1:54824`); e2e injects session cookies.

| Persona | Who | Proves |
|---|---|---|
| `owner@nech.localhost` | the owner's Space, GBP / UK / `Europe/London` (D58), 12 months of synthetic Transactions across Monzo-, Revolut-, Amex-, EU- and US-shaped Accounts | ALLOW rows |
| `other@nech.localhost` | a second User with their own Space and three Accounts | DENY = absence |
| `admin@nech.localhost` | a User whose row is in `private.platform_admin` (`governance`), TOTP enrolled | the `(admin)` plane at AAL2; FORBIDDEN below AAL2 |
| `pat-read` | API key `nech_pat_…` on the owner's Space, scopes `*.read`, printed by `seed` and written to `.env.seed` | 403 with `requiredScope`; `disabled_tools` |
| `nech_jobs` | the Postgres role, local password `nech_jobs` | cannot read `private.*` except via `SECURITY DEFINER` |

**LLM locally:** the `fake` extraction/enrichment provider replays goldens; set `AI_GATEWAY_API_KEY` in your `.env` only when you need a real call, and never in CI.

## §supabase — hosted project checklist

After the `migrate` job has applied the schema (DEPLOYMENT §4), configure Auth in the Dashboard — never `supabase config push`, it would write local values. No SQL is ever run in the Dashboard SQL editor: schema and role passwords come from the `migrate` job, data fixes from §incident.

1. **Site URL** `https://app.nech.ai`. **Redirect allow-list**: `https://app.nech.ai/**` only. The local origins (`http://localhost:3501/**`, `https://app.nech.localhost/**`, D63) belong in `packages/supabase/supabase/config.toml`, never on the hosted project; preview branches get their own `site_url` from `preview.yml`.
2. **JWT signing keys**: ES256 current, HS256 shared secret retired; the api verifies through JWKS (`SUPABASE_JWKS_URL`).
3. **Custom auth domain** `auth.nech.ai` (Pro add-on): CNAME per the Dashboard, verify, activate. The custom domain is project-wide — once active, `SUPABASE_URL` (Fly) and `NEXT_PUBLIC_SUPABASE_URL` (Vercel) become `https://auth.nech.ai` and the Google/Apple callbacks are re-registered as `https://auth.nech.ai/auth/v1/callback` (keep the `<ref>.supabase.co` form too).
4. **Providers**: Email (OTP) on; Google (client id/secret; both callback forms allowed); Apple (`Services ID`, `Key ID`, Apple `Team ID`, `.p8` → ES256 client secret, **expires every 6 months** — DEPLOYMENT §6; record the expiry in the table below). Passkeys stay behind the `passkeys` flag as a first factor only (D13, module-map §7): Supabase passkeys are in beta, need supabase-js ≥ 2.105 with `auth.experimental.passkey`, and a passkey sign-in is only `aal1`; passkeys as MFA are not GA ([R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)). The RP ID is `nech.ai`, set once and never changed, because changing it breaks every enrolled passkey.
5. **MFA → TOTP**: enrol + verify on; TOTP is the only AAL2 factor Nech uses (the WebAuthn MFA factor stays off, R8). AAL2 is required by the `(admin)` route group and credential views (D34); `admin@` must enrol before the plane answers.
6. **Sign-up policy.** W0–W4 private beta: *Allow new users to sign up* **off**; the owner's User and the review personas are minted through the admin API by `tooling/auth/mint-user.ts` [lands B04] — leave the **Email** provider **on** (`[auth.email] enable_signup` is the trap: off disables OTP for every existing User). W5 (B34): switch on, after the privacy/ToS pages (B25) and rate limits (B31) are live. Never turn sign-up on "for a minute" to bootstrap.
7. **Email templates by script, never typed into the Dashboard.** `bun run email:auth` renders `packages/email/emails/auth/*` into `packages/supabase/supabase/templates/*.html` (subjects in `config.toml`; `magic_link`, `confirmation`, `recovery`, `email_change`, `reauthentication`; the sign-in code first as text; links `{{ .SiteURL }}/auth/confirm?token_hash=…` that sign in on a button, never on the GET). Push and read back:

   ```sh
   SUPABASE_ACCESS_TOKEN=… bun tooling/auth/push-hosted-auth.ts --ref <project-ref>           # dry run: diff of the managed keys only
   SUPABASE_ACCESS_TOKEN=… bun tooling/auth/push-hosted-auth.ts --ref <project-ref> --apply   # PATCH, GET again, byte-compare; exit 1 on any difference
   ```

   `--apply` refuses before any PATCH unless the project's `site_url` is exactly `https://app.nech.ai`. Then send yourself a code: six digits as text, the Nech wordmark (D61), the link signing in from another browser.
8. **SMTP**: Resend on `mail.nech.ai` — host `smtp.resend.com`, port 465, user `resend`, password = a Resend API key restricted to sending from `mail.nech.ai`, sender `Nech <auth@mail.nech.ai>`; raise the Auth email rate limit above the default if OTP mail throttles during e2e against staging.
9. **Extensions** `pg_trgm`, `unaccent` — created by `NN_extensions.sql` so local and hosted match; confirm in Database → Extensions.
10. **Spend cap on**; compute Micro; no IPv4 add-on (the api reaches the direct host over IPv6, DEPLOYMENT §1.1); daily backups (Pro, 7-day retention) — §backup.
11. **Storage**: buckets `vault` (private), `media` (public), `pr-screenshots` (public) created by `NN_storage.sql` — verify after the first `migrate`; create **S3 access keys** for the CI `screenshots` job (DEPLOYMENT §5.4).
12. **Realtime**: no publication for Postgres Changes; private channels only; `realtime.messages` policy comes from `NN_realtime.sql` (D46).
13. **Branching**: one persistent branch `staging` following `main`; PR branches only on the `preview` label (D40). Branching needs only the Supabase GitHub integration. Never connect the Supabase Vercel integration, and never create the Supabase organisation through the Vercel Marketplace (T6, T7, [R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)): the integration would sync database URLs and secret keys onto Vercel, and the Marketplace variant cannot serve `auth.nech.ai`. `preview.yml` hands a branch's URL and publishable key to `vercel build` itself (DEPLOYMENT §5.4).
14. Record the hosted facts below the day they happen (non-secret; the project ref is also the CI variable `SUPABASE_PROJECT_REF`):

| Fact | Value | Date |
|---|---|---|
| Project ref · region | — · `eu-west-2` | — |
| `staging` branch ref | — | — |
| Custom domain `auth.nech.ai` active | — | — |
| JWT signing keys switched to ES256 | — | — |
| Apple client secret **expires** (= generated + 6 months) | — | — |
| Sign-up switched on (B34) | — | — |

## §stack:new — per-worktree lane stacks (D39, D63)

The default stack is committed, is what CI starts, and `stack:new` never touches it. It belongs to the main checkout (`~/Projects/nech`): the owner's browser sessions and the only `trigger dev` worker (`programme.md` §3 rule 7). Every lane worktree, `ops` included, runs its own stack.

```sh
bun run stack:new  <a|b|c|ops> [--base <n>] [--app-base <n>] [--trigger-ref <ref>] [--no-start] [--force]
bun run stack:down <lane> [--purge]
```

`stack:new` resolves the lane and both port bases from the §local table, refuses anything that would collide (the shared stack by name and by port, a base in `FORBIDDEN_BASES`, another lane's block, a port already listening, a lane already rendered on a different block), and only then writes:

1. `packages/supabase/.stack/<lane>/supabase/config.toml` rendered from `packages/supabase/supabase/config.toml.template` (`project_id = "nech-<lane>"`, the lane's ports, `site_url` and redirect list from the lane's dashboard port) — gitignored, so a lane's PR carries no config diff.
2. Symlinks from that rendered `supabase/` back to the committed `packages/supabase/supabase/{migrations,schemas,seed.sql,seed,templates,tests}` — one set of SQL for every lane, never a copy.
3. The worktree's root `.env`, **rendered from `.env.example`** with the lane's ports and origins (`NECH_API_URL`, `NECH_APP_URL`, `NECH_CORS_ORIGINS`, `NEXT_PUBLIC_*`, `DATABASE_URL`, `SUPABASE_URL`, `SMTP_URL`, `TRIGGER_PROJECT_REF=` empty), plus the `apps/*/.env` symlinks. An existing `.env` is refused unless `--force` (moved to `.env.bak-<ISO>`). A copied `.env` is how a lane writes to another lane's database — the tool never copies one.
4. Unless `--no-start`: `supabase start`, the minted keys rewritten into `.env`, `migration up`, `seed`; then the port map.

Rules: every Supabase CLI command for a lane runs from `packages/supabase` with `--workdir .stack/<lane>` (`supabase db push --local --workdir .stack/<lane>`, then `supabase migration list --local --workdir .stack/<lane>`) — a bare `--local` acts on the shared default stack (AGENTS.md §9). A lane runs `bun dev` with its own `.env` and reaches its dashboard at `http://localhost:3511` (`a`), `3521` (`b`), `3531` (`c`) or `3541` (`ops`) — no portless alias per lane; `trigger dev` runs on the default stack only; `stack:down <lane> --purge` before re-rendering a lane on a different block (Supabase identifies a stack by `project_id`, so a re-render attaches, it does not move). `lanes.test.ts` fails if the §local tables and `LANE_PORTS` differ in any cell.

## §saltedge — Pending → Test → Live/Partner (D25, D26, D49, D50)

| Status | What it allows | Limits | Nech uses it for | When |
|---|---|---|---|---|
| **Pending** | fake providers only (`fakebank_simple_xf`, `demo_with_custom_data_client_xf` — CSV-driven), full API shape | categorisation quota (≈ 10k Transactions/month; R2 confirms) | CI fixtures, adapter snapshot tests, local dev, previews, `staging` | T3, W0 |
| **Test** | real Institutions, the owner's own banks | **90 days, ≤100 Connections** | the owner's daily use from W2 (open: G16 (#208); default until answered: the owner's own Test-status Connections run before T11 through the seeded `GB → saltedge` route with `enabled` off), Trips/Recurring/Debts data | requested at the end of W1 with a chosen start date (G11, D50) |
| **Live / Partner** | production; Partner Program = Salt Edge's AISP licence; customer creation needs only the User's verified email and the EULA acceptance (DZ-68) | per contract (R2) | launch: **UK Accounts only** (G14 (#177) → DZ-69) | application package filed in **W3** (B25); go-live gate ≤ grant + 75 days (B32); live UK Connections also wait for T11 (#174), the FCA registration of Comonad as Salt Edge Limited's agent — connect flows route by the Institution's country (`institutions.country_codes`, narrowed to the country the User picked) through `provider_routes` (B13); its row `GB → saltedge` is seeded by B16 and enabled once T11 is done; every other market stays disabled until its legal review (B32), and EU or other Accounts use CSV/manual import meanwhile |

**The clock** (`docs/product/module-map.md` §5). Test expires 90 days after grant. The app's copy of the dates lives in `private.platform_settings` (`saltedge.test_requested_at`, `test_granted_at`, `live_applied_at`, `live_granted_at`), written through the superadmin door the day each event happens; the table below is the owner's note of the same dates. `platform.consent_watch` raises `test_status_expiring` at T−30, T−14 and T−7 days, and the connection-health page shows the expiry and the go-live gate from the day Test is granted (B16). Fallback if Live is late: CSV/manual import (D43), plus Plaid UK once a Custom contract exists (D47). GoCardless Bank Account Data is closed to new sign-ups, so Nech has no GoCardless adapter (D26, R1; the never-build list, ADR 0002).

| Event | Date | Owner note |
|---|---|---|
| Pending registration, RSA public key uploaded | — | T3 |
| Test requested · chosen start date | — | G11 |
| Test granted → **expires** (= grant + 90 d) | — | |
| Live/Partner application filed | — | B25 |
| Go-live gate (= grant + 75 d) | — | B32 |

**Keys and signing.** Generate one keypair per Salt Edge client — the Pending client (local, previews, `staging`) and the Test → Live client (production) — and keep the production private key only on Fly:

```sh
openssl genrsa -out saltedge.pem 2048
openssl rsa -in saltedge.pem -pubout -out saltedge.pub       # upload saltedge.pub in Salt Edge → Client → Public keys
fly secrets set -a nech-api SALTEDGE_PRIVATE_KEY="$(base64 < saltedge.pem)" SALTEDGE_APP_ID=… SALTEDGE_SECRET=…
```

Every request carries `App-id`, `Secret`, `Expires-at` (unix, ≤ +60 s) and `Signature` = base64(RSA-SHA256(`expires_at|METHOD|url|body`)) over the raw body; required for Live, used from day 1 so nothing changes at cut-over. Salt Edge has no Node SDK — the client is generated from `swagger-v6.json` in `packages/banking/src/providers/saltedge` (B16).

**Salt Edge customer (D49 as amended by DZ-68, G13 (#176)).** Nech holds only what Salt Edge requires: the User's verified email (already in Supabase Auth, never copied) and the End User Licence acceptance timestamp. `POST /customers` is sent once the email is verified, after the EULA-acceptance step on the User's first Salt Edge Connection (B16) — there is no identity form; `customer_id` and `eula_accepted_at` live per Space in `private.saltedge_customers(space_id, customer_id, eula_accepted_at, created_at …)`; Nech does not collect name, date of birth, citizenship or account type, because every stored field has a documented purpose and a field without one is not collected. `DELETE /customers/{id}` runs in the GDPR delete cascade (B31). Connect: `POST /connections/connect` with `categorization = "personal"`, `fetch_from_date` = 24 months, `background_refresh` ≤4/day, popup never iframe; `from_id` cursor in `connections.sync_cursor`; the pending set is replaced on every fetch (pending ids are never keys, I4).

**Callbacks.** `success`, `fail`, `notify`, `destroy`, `provider_changes`, `consent_status` → `POST https://api.nech.ai/webhook/saltedge/<kind>`, registered in the Salt Edge dashboard per client (a lane uses the preview app's origin or a tunnel). The connect popup's `return_to` is `https://app.nech.ai/api/saltedge/callback` (`apps/dashboard/src/app/api/saltedge/callback`), which only hands control back to the api. Verified with `SALTEDGE_CALLBACK_PUBLIC_KEY` (`Signature-key-version: 6.0`) over raw bytes; written to `provider_webhooks` first; idempotent on the 1–3 repeats Salt Edge sends; 200 on drop. A reconnect that yields a new Salt Edge connection id sets `supersedes_connection_id` and runs `bank.relink_merge` (I4b) — it never produces a user-visible duplicate.

**Status page.** Subscribe the owner's address to Salt Edge's status page (T3); an incident there is the first thing to check when `sync_failed` activities cluster.

## §plaid — sandbox in W1, production behind the Custom contract (D2, D47)

- **Sandbox now (B13):** `PLAID_CLIENT_ID`, `PLAID_SECRET` (sandbox), `PLAID_ENV=sandbox` on Fly and in `.env`; sandbox users `user_transactions_dynamic` (moving data) and `user_custom` (scripted). Link opens from the dashboard's connect flow (B13/S5–S5b: Institution search → Plaid Link → account selection, steps held in URL state); `/transactions/sync` with the cursor saved only after the batch commits; `days_requested = 730`; `persistent_account_id` as the Account identity tier 1; `modified[]`/`removed[]` forwarded to the canonical row after a merge (I4).
- **Webhooks:** `POST https://api.nech.ai/webhook/plaid`; verify the `Plaid-Verification` ES256 JWT against Plaid's JWKs cached by `kid`, compare the body sha256, reject >5 min skew; `provider_webhooks` first; 200 on drop. Register the webhook URL and the OAuth redirect URI (`NEXT_PUBLIC_APP_URL` + the connect callback path) in the Plaid dashboard per environment.
- **UK/EU relink:** update mode is not available; consent renewal = `/item/remove` + a new link + `bank.relink_merge` under `supersedes_connection_id` (I4b). Call `/item/remove` on every disconnect — dormant Plaid Connections cost money.
- **Production request (T9, R3, R17):** file the Production access form for **Comonad Limited (UK)** in W1 to learn the Custom-contract terms and minimum; UK/EU entities get no Trial/PAYG. `PLAID_ENV=production` and the production secret go on Fly only when the contract is signed (B32, W5); until then the Plaid Provider is sandbox-only and the connect UI hides it for real Institutions. Plaid Liabilities / Investments / Enrich / Recurring are US/CA only — UK Debts and Investments are manual-first (D31, D48).
- **Logos:** Plaid `logo_url` is hotlinked through plain `<img>`; nothing is mirrored until R3 answers the caching terms.

## §resend — inbound mail on `inbox.nech.ai` (D44, D57, R5)

1. **Domains:** verify `nech.ai`; `mail.nech.ai` is the only sending domain (SPF, DKIM, DMARC; also the Supabase Auth SMTP sender); `inbox.nech.ai` is the receiving domain — add the MX record Resend's receiving page shows at the **lowest** priority, nothing else on that subdomain.
2. **Addresses:** one per Space, `{slug}@inbox.nech.ai`, random and rotatable (`spaces.inbox_slug`, `inbox_slug_rotated_at`, door `inbox_rotate_address`); the old slug stops matching the moment it rotates. Catch-all routing on the subdomain is what R5 measures first.
3. **Webhook:** one webhook URL, `https://api.nech.ai/webhook/resend-inbound`, event `email.received`, signing secret → `RESEND_WEBHOOK_SECRET`. The event is **metadata-only**: the handler verifies the Svix headers (`svix-id`, `svix-timestamp`, `svix-signature`) over the raw body, maps `to` → Space by slug, is idempotent on `message_id`, stores the SPF/DKIM verdict, writes `provider_webhooks`, answers 200 on drop, and enqueues `inbox.ingest` — which fetches the body with `emails.receiving.get` and the files with `attachments.list` (signed URLs expire → retry on 403 with backoff), applies the size cap and mime allow-list, skips non-PDF files under 100 KB, SSRF-allow-lists Resend hosts only, and uploads to `vault/{space}/inbox/` through the api's Storage door (Trigger never holds the Storage key).
4. **Limits (R5)** — fill in with the measured values and date; until measured the adapter assumes the smaller of the two columns:

| Limit | Assumed | Measured (date) |
|---|---|---|
| max message size | 25 MB | — |
| max attachment size / count | 10 MB / 10 | — |
| attachment `download_url` lifetime | 1 h | — |
| received-mail retention at Resend | 7 d | — |
| catch-all on a subdomain | supported | — |
| inbound counts against the sending quota | yes | — |

5. **Test after any change:** forward a PDF receipt and an HTML-only e-receipt to your own address; both become Inbox items (`type` receipt, extracted amount/date/Merchant guess, line items) and the receipt matches a seeded Transaction with a Match suggestion, never an auto-match (flag `auto_match_receipts` stays off until ≥ 20 labelled pairs exist — `docs/product/module-map.md` §7, `decision-log.md` §3). If R5 rules Resend inbound out, a replacement inbound supplier is an owner decision that amends ADR 0002 row 6 (Postmark is on the never-build list); no fallback adapter is built.

## §backup — backup and restore drill (B31; first run before M4)

Supabase Pro keeps daily backups for 7 days; PITR is not purchased (DEPLOYMENT §8). Storage objects (`vault`) are **not** in database backups. The drill proves a restore works and how long it takes — run it quarterly and after every release that changes `packages/supabase/supabase/schemas/`, on the `ops` lane stack, never on production.

1. Download the latest backup (Dashboard → Database → Backups) and, monthly, a logical dump of our own: `pg_dump --no-owner --no-privileges --schema=public --schema=private --schema=util "$SUPABASE_DB_URL" | gzip > nech-$(date +%F).sql.gz` into the encrypted owner store [B31 fixes the store] — the URL is exported for that one command from the password manager, never written to `.env` (DEPLOYMENT §4); copy `vault` to a second bucket the same way [B31 fixes the tool].
2. `bun run stack:new ops --no-start && supabase start` on the ops block; `psql postgresql://postgres:postgres@127.0.0.1:57022/postgres < nech-<date>.sql`.
3. `bun run test` (pgTAP + query suites) against it; `bun dev:app` with the ops `.env`; open the owner's Space; compare `select count(*) from transactions` and the latest `sync_runs.finished` with production's numbers from the same day.
4. Record date, backup id, bytes, minutes to usable, result and any gap in the table below. A drill that cannot restore `private.*` (encrypted with `NECH_ENCRYPTION_KEY`) is a failed drill — the key's escrow is part of the backup.

| Date | Backup | Size | Minutes to usable | Result | Gap found |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

GDPR export (`export.space`, B31) is the per-Space twin of this drill: the zip must reopen as a complete ledger.

## §incident — basics

**First ten minutes.** `curl https://api.nech.ai/health/dependencies` → `fly status -a nech-api` and `fly logs -a nech-api` → Supabase Dashboard → Reports (connections, CPU) → Trigger `prod` runs (failed/queued) → Sentry → Salt Edge / Plaid / Resend status pages. Open the `defect` issue (§Record, below) with its first line before fixing anything.

| Shape | Looks like | Do |
|---|---|---|
| Fly suspend / stale socket | first request after idle fails, then recovers | reconnect-on-error should absorb it; if not, `fly machine restart`; check pool `max: 8` was not raised |
| Fly IPv6 egress lost | `/health/ready` reports the database `not_available` while Supabase's status is green; precedent: machines in `fra` lost public IPv6 egress on 2026-05-06, and Fly's advice was to recreate them ([R8](https://github.com/nech-ai/nech/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)) | recreate the machine (`fly machine clone`, then `fly machine destroy` the old one); if it persists, set `DATABASE_URL` to the session-pooler URL as `nech_api` for one machine only (the pooler's per-user pool would queue two × 8) and revert when IPv6 is back |
| Pool exhaustion | `remaining connection slots are reserved`, Trigger tasks stuck | `select usename, count(*) from pg_stat_activity group by 1`; pause crons (`NECH_CRONS_ENABLED=false` on Trigger), restart the api, then DEPLOYMENT §1.1 |
| Sync storm / Provider outage | `sync_failed` activities cluster; callbacks repeat | check the Provider status page; `NECH_CRONS_ENABLED=false`; never delete `provider_webhooks` rows; resume when green — replays are idempotent |
| Bad migration | `migrate` red on the pre-merge dispatch: the PR stays unmerged, nothing deployed; or red on `staging` before production was touched | fix the migration on the PR and re-run `safe-merge.sh`; if production already holds it, forward-fix with a new migration (DEPLOYMENT §4, §8); never `db reset`; if production code is already broken by a schema it cannot read, roll the api back to the previous image and ship the fix |
| Secret leaked | — | rotate per DEPLOYMENT §6 the same hour; `NECH_ENCRYPTION_KEY` is the one that cannot be hot-rotated — treat as re-consent of every Connection |
| Duplicate storm after relink / CSV overlap | review queue fills | this is an I4b / I18 bug, not an ops event: stop the sync for that Connection (`connections_disconnect` is wrong — use `sync_from_date`), open a `defect` issue on B17 / B21, never bulk-delete |
| Wrong money shown | a float, a `BigInt`, a 1:1 FX | `P7` regression — `model-ids`/`schema-drift` green does not excuse it; hotfix is a kernel PR with a golden |

**Data-fix policy.** Never an ad-hoc `UPDATE` on a hosted database, and never DDL outside the `migrate` job (DEPLOYMENT §4 rule 7). Use a Door (so an audit-band Activity with `undo` exists), or commit `tooling/ops/<date>-<name>.sql` through a normal PR (idempotent, batched, with a `select count(*)` precondition) and run it as the owner with `psql "$SUPABASE_DB_URL"` exported for that one command, then log it as a `private.platform_audit` row. Provider rows are soft-deleted only; a merged row keeps `merged_into_id`.

**Record.** There is no markdown incident table (`docs/product/programme.md` §7). Each incident is one GitHub issue labelled `defect` + `block:B<nn>`, titled with what broke and how it was measured; the body carries date, shape, detection → recovery minutes, cause, and the gate or test that would have caught it, with the PR that adds it linked when it merges. Until launch the only User is the owner, so there is no external communication step; from W5 (B34) the status page carries it.
