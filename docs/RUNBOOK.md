# RUNBOOK — Sumdoor

**What:** the operating procedures an agent or the owner runs by hand — local stacks and ports, the hosted Supabase checklist, lane stacks, the Salt Edge and Plaid lifecycles, enabling a Market, Resend sending and inbound mail, billing, market-data prices, Merchant takedowns, the backup/restore drill, incident and breach basics and privacy requests. **Why:** these steps are not gated by CI and therefore drift; written once with the exact ports, commands and dates they keep three lanes off each other's databases and the owner's bank Connections alive through the Salt Edge Test-status clock. **How:** each § is self-contained. The port tables in §local are test fixtures — `tooling/stack/lanes.test.ts` asserts they equal `LANE_PORTS` cell for cell (D63) — so change both or neither. Deployment facts (topology, variables, pipeline) live in `docs/DEPLOYMENT.md`; this file never repeats them.

| § | Section |
|---|---|
| local | ports, portless, bootstrap, seed and reset, personas |
| supabase | hosted project checklist |
| stack:new | per-worktree lane stacks |
| saltedge | Pending → Test → Live/Partner, keys, callbacks, the 90-day clock, Test access, start checklist, grant day, expiry drill |
| plaid | sandbox now, Production request for Comonad Limited |
| markets | enabling a Market: `market-review` gates a–h, dry run, enable, turn-off (DZ-78) |
| i18n | copy locales: releasing one, the weekly review batch, legal-text updates (lands B35; DZ-86) |
| resend | sending on `mail.sumdoor.com` (region, Apple relay, delivery events, suppressions) and inbound mail on `inbox.sumdoor.com` (R5) |
| billing | Stripe: Price versions, refunds, Event replay, `comp`, VAT watch, route turn-off, a new sales market (DZ-79) |
| fx | FX rates: the daily load, and how to run or re-run the backfill by hand (B12) |
| prices | market-data vendor, held closes, backfill, manual fallback (DZ-80) |
| merchants | Merchant takedown, erasure and retire (DZ-75) |
| backup | backup and restore drill |
| incident | first ten minutes, known failure shapes, data-fix policy |
| breach | personal-data breach: contain, assess, report, record (DZ-81) |
| privacy-requests | `privacy@` triage, identity, one-month answer, Salt Edge forwarding, erasure alert (DZ-81) |

## §local — development environment

Apps run on fixed ports behind the machine-global portless proxy (TLS on; routes persisted in `~/.portless/routes.json`). Only the Next apps go through portless; **the api and Supabase stay on raw ports** so Realtime, SSE and auth bypass the proxy. Sumdoor owns the `35xx` app block, the `548xx` Supabase block of the default stack and the four lane blocks in the table below. Other local projects on the owner's machine use the `FORBIDDEN_BASES` blocks and the app ranges listed under the table (D63).

**The aliases are already registered** (2026-10-08): `~/.portless/routes.json` carries `sumdoor.localhost → 3500`, `app.sumdoor.localhost → 3501` and `docs.sumdoor.localhost → 3503` beside other local projects' routes, and `~/Projects/portless-up.sh` re-creates them after a proxy reset. Check with `portless list`; run the lines below only if one is missing.

```sh
portless alias sumdoor      3500   # apps/website   → https://sumdoor.localhost
portless alias app.sumdoor  3501   # apps/dashboard → https://app.sumdoor.localhost
portless alias docs.sumdoor 3503   # apps/docs      → https://docs.sumdoor.localhost
```

Default stack (`packages/supabase/supabase/config.toml`, `project_id = "sumdoor"`; `site_url = "https://app.sumdoor.localhost"`, `additional_redirect_urls = ["http://localhost:3501/**", "https://app.sumdoor.localhost/**"]`):

| Service | URL | Port |
|---|---|---|
| website | https://sumdoor.localhost | 3500 |
| dashboard | https://app.sumdoor.localhost | 3501 |
| api | http://localhost:3502 (raw) | 3502 |
| docs | https://docs.sumdoor.localhost | 3503 |
| Supabase shadow · api · db · studio · mailpit · smtp · analytics · vector | http://127.0.0.1:5482x | 54820 · 54821 · 54822 · 54823 · 54824 · 54825 · 54827 · 54828 |

Lane stacks (`bun run stack:new <lane>`, §stack:new). App block: website +0, dashboard +1, api +2, docs +3. Supabase block: the base **is the shadow port**; api +1, db +2, studio +3, mailpit +4, smtp +5, analytics +7, vector +8. The rendered `config.toml` also gives the edge inspector +6 and the pooler, which stays off, +9. Measured on Supabase CLI 2.120.0 (B04/S5), a lane that is up listens on +1 to +5 and +7. Its shadow (+0) and vector (+8) ports do not listen.

| Lane | `project_id` | website | dashboard | api | docs | shadow | api | db | studio | mailpit | smtp | analytics | vector |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| default | `sumdoor` | 3500 | 3501 | 3502 | 3503 | 54820 | 54821 | 54822 | 54823 | 54824 | 54825 | 54827 | 54828 |
| a | `sumdoor-a` | 3510 | 3511 | 3512 | 3513 | 56720 | 56721 | 56722 | 56723 | 56724 | 56725 | 56727 | 56728 |
| b | `sumdoor-b` | 3520 | 3521 | 3522 | 3523 | 56820 | 56821 | 56822 | 56823 | 56824 | 56825 | 56827 | 56828 |
| c | `sumdoor-c` | 3530 | 3531 | 3532 | 3533 | 56920 | 56921 | 56922 | 56923 | 56924 | 56925 | 56927 | 56928 |
| ops | `sumdoor-ops` | 3540 | 3541 | 3542 | 3543 | 57020 | 57021 | 57022 | 57023 | 57024 | 57025 | 57027 | 57028 |

`tooling/stack/lanes.ts` `FORBIDDEN_BASES = [54320, 54330, 54420, 54520, 54620, 54720, 56020, 56120, 56220, 56320, 56420, 56520, 56620]` (D63, measured 2026-10-08): `54320` is the Supabase CLI default; `54330`, `54420`, `54520`, `54620`, `54720` and `56020`–`56620` are used by other local projects on the owner's machine. `stack:new` refuses a Supabase block (base to base + 9) that overlaps one of their blocks, whatever `--base` says. App ports are taken too: `30xx` (framework defaults); `31xx`, `32xx`, `33xx` and `3400`–`3479`, used by other local projects on the owner's machine; `8899` (`subdomain.localhost`). `stack:new` refuses an app block (base to base + 3) that overlaps a block of the default stack, a `FORBIDDEN_BASES` block, a block of another lane or the lane's own Supabase block. It also refuses a block with a port that listens. It does not refuse these ranges by number, so pick an `--app-base` outside them (DS-128).

**Bootstrap** (`bun run dev-bootstrap` → `tooling/scripts/dev-bootstrap.sh`, DS-127) starts the shared default stack in a new cloud container or in the main checkout. It refuses with exit 2 and starts nothing when one of these is true:

- `.env` names a lane (`SUMDOOR_STACK_LANE`).
- `git`, `supabase`, `bun` or `curl` is missing.
- `docker` is missing, and the script does not run as root with `apt-get`, so it cannot install Docker.
- `node_modules` is missing. Run `bun install` first.
- The checkout is a linked git worktree, because its git dir is not the common git dir. A new lane worktree has no `.env`, so this check keeps it off the shared stack. Run `bun run stack:new <lane>` there.
- The Docker daemon does not run, and no `dockerd` can start it.

Otherwise it does these steps. Exit 1 names the step that failed.

1. As root with `apt-get`, it installs `docker.io` when `docker` is missing (log `.cache/dev-bootstrap/apt-get.log`). Then it starts `dockerd` when the daemon does not run.
2. It runs `supabase start` on 5482x. On a new volume, that start also applies the migrations and `seed.sql`.
3. It writes the four keys from `supabase status` into the root `.env`. When `.env` is missing, it renders `.env` from `.env.example` first. When `.env` holds other values for these keys, it first moves that file to `.env.bak-<ISO>`. It also writes a random `SUMDOOR_ENCRYPTION_KEY` when `.env` has none or a blank one, and it never replaces a key that is there. That write alone moves no file aside, because it loses no value.
4. It links each missing `apps/<app>/.env` to the root `.env`.
5. It starts the api and the dashboard with `bun run dev` in the background, but not an app that already answers. Then it waits up to 60 s for `/health` and up to 180 s for the dashboard.
6. It gets a one-time sign-in link for `owner@sumdoor.localhost` from the Auth admin API, with `tooling/auth/sign-in-link.ts` and the secret key from `supabase status`. It sends no mail. The link opens `http://localhost:3501/verify?token_hash=…`. It refuses a `SUPABASE_URL` that is not `http://127.0.0.1:<port>` and sends nothing. The step fails when GoTrue refuses. It also fails when no User had that email: GoTrue then creates one, and the helper deletes that User again.
7. It prints the URL map: `http://localhost:3501`, the sign-in link, `http://localhost:3502`, the Supabase, db, Studio and Mailpit URLs from `supabase status`, and the log folder `.cache/dev-bootstrap/`.

A second run starts nothing and prints the same map with a new sign-in link. The link of the earlier run then stops working, and GoTrue answers `otp_expired`. The script does not examine `.bun-version`, the Supabase CLI version or the portless aliases. Then:

```sh
bun dev                                  # api, dashboard and website on the default stack
bunx turbo dev --filter=@sumdoor/dashboard  # one app; also @sumdoor/api and @sumdoor/website (@sumdoor/docs lands B04/S2)
# trigger dev in apps/jobs [lands B04/S3]: default stack only (one TRIGGER_PROJECT_REF per machine)
bun run test · bun run typecheck · bun run build   # gates, never &&; tooling/gates.ts and bun run docs:check land B03/S1
bun run shots --routes /transactions,/flow         # D64 screenshots on your lane stack [stub B04/S6, full B06/S6]
bun run session start|checkpoint|handoff|resume|stale B07/S2           # D65 [lands B03/S4]
stripe listen --forward-to http://localhost:3502/webhook/stripe        # B34: Stripe test-mode Events to the local api (DZ-79)
```

**Billing locally** (B34, DZ-79): `stripe listen` prints the webhook signing secret for `STRIPE_WEBHOOK_SECRET` in your `.env`; trial end, renewal reminders and cooling-off are exercised on Stripe test clocks — one clock per scenario (trial → `lapsed`; renewal → reminder; cooling-off cancel → refund), advanced in test mode — never by editing dates in the database. §billing has the hosted procedures.

**Seed and reset** (skill `seed-and-reset` [lands B03/S5]): `bun run seed` and `bun run reset` work only on a lane stack that this worktree rendered. Each one reads `SUMDOOR_STACK_LANE` from `.env`. It refuses unless `packages/supabase/.stack/<lane>/supabase/config.toml` holds `project_id = "sumdoor-<lane>"` (DS-130). `seed` runs `psql` on each file of the lane's `[db.seed] sql_paths`, so it loads the same files as `supabase start` and `reset`. `reset` runs `supabase db reset --local --workdir .stack/<lane>`. In the main checkout, `bun run --cwd packages/supabase db:seed` runs `seed.sql` again on the default stack.

On the **shared default stack, never** run `supabase db reset` or the `db:reset` script of `packages/supabase`. The default stack belongs to the owner's browser sessions and the only `trigger dev` worker. A new volume of the default stack gets its seed from `supabase start`, from the `sql_paths` of the committed `config.toml`. To start a lane clean, run `bun run stack:down <lane> --purge && bun run stack:new <lane> --force`. The `--force` is necessary because `stack:down` keeps `.env`. Re-seed your lane after every `bun run test` (`bun run test ; bun run seed`), because pgTAP and query suites write. Seed data is synthetic only — the `pr-screenshots` bucket is public (D64); the owner's CSV fixtures (T10, D58) live in the private fixtures folder outside the repo and reach the repo only as anonymised goldens.

**Seeded personas** (names fixed here so REVIEW §3 and briefs can cite them). B04/S5 lands the seed. Every stack and CI load `seed.sql`, then every `seed/lanes/*.sql` in name order, then `seed/screenshots.sql` (B07 Open question 47, DS-91, DS-130). A persona signs in on `/login` with a code that the local Auth sends to Mailpit (**Sign-in** below). Mailpit is `http://127.0.0.1:54824` on the default stack, and base + 4 on a lane. e2e signs each of the five seeded Users in with a one-time link from `tooling/auth/sign-in-link.ts`, which sends no mail. A sign-in writes Auth rows only and no `public` row. An e2e that onboards or adds data mints its own User for each test through `tooling/auth/mint-user.ts`. It never writes `fresh@` or `empty@` (AGENTS.md §9, test residue).

| Persona | Who | Proves |
|---|---|---|
| `owner@sumdoor.localhost` | the owner's Space, onboarded GBP / GB / `en-GB` / `Europe/London` (D58). Its seven Accounts in GBP, EUR and USD, one Wallet and twelve months of synthetic Transactions (2025-11 to 2026-10) are in `seed/lanes/a.sql`, which every stack loads (DS-130) | ALLOW rows |
| `other@sumdoor.localhost` | a second User with their own Space, onboarded EUR / DE / `de-DE` / `Europe/Berlin`, with three Accounts and one Transaction on each in `seed/lanes/a.sql` | DENY = absence |
| `admin@sumdoor.localhost` | The seed gives this User `governance` in `private.platform_admin` and no TOTP factor (DS-131, DS-314). The User has GBP / GB / `en-GB` / `Europe/London`. | The governance Door requires AAL2. See **Local TOTP** below. |
| `fresh@sumdoor.localhost` | signed up, not onboarded (`home_country`, `base_currency` and `onboarded_at` null; DZ-77); in `seed/screenshots.sql`; read-only, never written by a test | `/onboarding` screenshots |
| `empty@sumdoor.localhost` | onboarded `US` / `USD` / `en-US` / `America/New_York`, no Accounts; in `seed/screenshots.sql`; read-only, never written by a test | empty-state screenshots on non-UK formats (`design-system.md` §4.1) |
| `pat-read` | the synthetic API key `sumdoor_pat_seedPatReadLocalStacksOnlySyntheticKey00000` on the owner's Space and User, with the 18 `<context>.read` scopes of ADR 0011 D4. `private.api_keys` holds its sha256 in hex and the hint `0000`. The key is in `seed.sql`, and no file `.env.seed` exists (DS-132) | 403 with `requiredScope`; `disabled_tools` |
| `sumdoor_jobs` | the Postgres role, local password `sumdoor_jobs` | cannot read `private.*` except via `SECURITY DEFINER` |

**Sign-in** (B04/S5b). The dashboard serves its pages under `/en-GB/…`, and `proxy.ts` rewrites a path with no `en-GB` prefix. It sends a request with no session to `/login?next=<path and query>`, unless the page is `/login`, `/verify` or `/oauth-callback`.

1. `/login` asks the local Auth for a code with `shouldCreateUser: false`, so it never creates a User. An email with no User gets the same answer as a known one: the browser goes to `/verify`.
2. Mailpit gets `Your Sumdoor sign-in code`, rendered from the committed `templates/magic_link.html`. The six-digit code is its first text. Its one link opens `/verify?token_hash=…`, which signs in only when you press "Sign in", never on the GET.
3. The code typed on `/verify` signs in and goes to the `next` of `/login`. `safeNext` keeps only a path on the dashboard's own origin, so an off-origin `next` lands on `/`. A sign-in from the link lands on `/`.
4. `/login` shows a Google or Apple button only when `NEXT_PUBLIC_AUTH_GOOGLE` or `NEXT_PUBLIC_AUTH_APPLE` is `true` (DEPLOYMENT §5.2). Both are unset on every local stack, and the local Auth has no Google or Apple provider.

**Local TOTP for a Platform Admin** (T45, DS-314). Both local configurations enable enrolment and verification under `[auth.mfa.totp]`. The seed stores no TOTP secret.

1. Sign in as `admin@sumdoor.localhost` on your lane with the email code. The session starts at AAL1.
2. Open `/settings/developer` and select **Set up or verify authenticator**. Add the setup key to your authenticator app.
3. Enter the six-digit code and select **Verify**. Auth issues a new JWT with `aal: "aal2"`. At the next sign-in, use the same app when the dashboard requests a code.

For a test, use `withLocalTotpUser("governance", ...)` in `apps/api/src/__tests__/local-totp.ts`. The fixture creates its own Platform Admin. Call `await enrolTotp()` in the callback to get the AAL2 token. The fixture deletes the User and factor when the callback ends. Run `(cd apps/api && bun test src/__tests__/local-totp.test.ts </dev/null)` on your lane. The governance Door must return `403` for the original token and for a User without the capability at AAL2.

The local Auth has no `[auth.email.smtp]` and sends to Mailpit, so `[auth.rate_limit] email_sent = 2` does not stop its mail (measured on lane `ops`). The rendered config sets `[auth.rate_limit]` to 30 sign-in requests and 30 code or link verifications in 5 minutes. The local Auth applies neither limit, because its container has no `GOTRUE_RATE_LIMIT_HEADER`: 33 wrong codes in a row each got `403 otp_expired`, and none got `429` (measured on lane `ops`). On the hosted project (`nkloldnzhxtjtptpepnu`, measured 2026-11-29 via `/config/auth`), Supabase Auth enforces `rate_limit_email_sent = 2` per hour, `rate_limit_otp = 30` and `rate_limit_verify = 30` per 5 minutes, and `rate_limit_token_refresh = 150` per 5 minutes behind Supabase's edge proxy (`X-Forwarded-For` client IP).

```sh
bun tooling/auth/mint-user.ts --email <email>                    # a confirmed User and its Space on your lane stack
bun tooling/auth/mint-user.ts --email <email> --platform-admin governance,support   # also grants private.platform_admin + audit row
(cd apps/dashboard && bunx playwright install chromium)         # once per machine: the browser of the pinned Playwright
(cd apps/dashboard && bun run build)                             # the e2e serves this build with next start, never next dev
(cd apps/dashboard && bunx playwright test --grep @lane:spine)   # login.spec.ts on your lane stack
```

Playwright refuses to start while `SUMDOOR_TODAY` is no calendar date in the shell or in the root `.env` (DS-162). A lane rendered before that line was in `.env.example` has none: add `SUMDOOR_TODAY=2026-10-31` to its `.env`.

`mint-user.ts` works by default only on a lane stack that this worktree rendered, as `bun run seed` does. It reads `SUMDOOR_STACK_LANE`, `SUPABASE_URL` and `SUPABASE_SECRET_KEY` from the root `.env`. It refuses a `SUPABASE_URL` that is not `http://127.0.0.1:<[api] port>` of that render. So it never reaches the shared default stack, another lane or a hosted project unless `--hosted` is passed explicitly with `HOSTED_SUPABASE_URL` (`https://`, non-local, no embedded credentials) and `HOSTED_SUPABASE_SECRET_KEY` (plus `HOSTED_SUPABASE_DB_URL` and optional `HOSTED_SUPABASE_CA_FILE` when combined with `--platform-admin`).

It creates the User through the Auth admin API with `email_confirm: true`, and the sign-up trigger creates the `public.users` row and the Space. With `--platform-admin <capabilities>` (comma-separated subset of `governance` and `support`), it also inserts the `private.platform_admin` row as the table owner and records a system write through `private.record_platform_operation` in the same transaction. Exit 0 prints `{"id":"<uuid>","email":"<email>"}` (plus `capabilities` and `auditId` when `--platform-admin` is given). Exit 1 names the GoTrue or database answer, for example `422 email_exists` for an email that has a User. Exit 2 prints the usage line or a refusal, and sends nothing. The User stays on the lane: `login.spec.ts` deletes each User that it mints, and `bun run reset` removes the others.

**LLM locally:** the `fake` extraction/enrichment provider replays goldens; set `AI_GATEWAY_API_KEY` in your `.env` only when you need a real call, and never in CI.

## §supabase — hosted project checklist

After the `migrate` job has applied the schema (DEPLOYMENT §4), configure Auth in the Dashboard — never `supabase config push`, it would write local values. No SQL is ever run in the Dashboard SQL editor: schema and role passwords come from the `migrate` job, data fixes from §incident.

1. **Site URL** `https://app.sumdoor.com`. **Redirect allow-list**: `https://app.sumdoor.com/**` only. The local origins (`http://localhost:3501/**`, `https://app.sumdoor.localhost/**`, D63) belong in `packages/supabase/supabase/config.toml`, never on the hosted project; preview branches get their own `site_url` from `preview.yml`.
2. **JWT signing keys**: ES256 current, HS256 shared secret retired; the api verifies through JWKS (`SUPABASE_JWKS_URL`).
3. **Custom auth domain** `auth.sumdoor.com` (Pro add-on): CNAME per the Dashboard, verify, activate. The custom domain is project-wide — once active, `SUPABASE_URL` (Fly) and `NEXT_PUBLIC_SUPABASE_URL` (Vercel) become `https://auth.sumdoor.com` and the Google/Apple callbacks are re-registered as `https://auth.sumdoor.com/auth/v1/callback` (keep the `<ref>.supabase.co` form too).
4. **Providers**: Email (OTP) on; Google (client id/secret; both callback forms allowed); Apple (`Services ID`, `Key ID`, Apple `Team ID`, `.p8` → ES256 client secret, **expires every 6 months** — DEPLOYMENT §6; record the expiry in the table below). Passkeys stay behind the `passkeys` flag as a first factor only (D13, module-map §7): Supabase passkeys are in beta, need supabase-js ≥ 2.105 with `auth.experimental.passkey`, and a passkey sign-in is only `aal1`; passkeys as MFA are not GA ([R8](https://github.com/comonadhq/sumdoor/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)). The RP ID is `sumdoor.com`, set once and never changed, because changing it breaks every enrolled passkey.
5. **MFA → TOTP**: enrol + verify on; TOTP is the only AAL2 factor Sumdoor uses (the WebAuthn MFA factor stays off, R8). AAL2 is required by the `(admin)` route group and credential views (D34); `admin@` must enrol before the plane answers.
6. **Sign-up policy.** W0–W4 private beta: *Allow new users to sign up* **off**; the owner's User and the review personas are minted through the admin API by `tooling/auth/mint-user.ts` [lands B04] — leave the **Email** provider **on** (`[auth.email] enable_signup` is the trap: off disables OTP for every existing User). W5 (B34): switch on, after the privacy/ToS pages (B25) and rate limits (B31) are live. Never turn sign-up on "for a minute" to bootstrap.
7. **Email templates by script, never typed into the Dashboard.** `bun run email:auth` renders `packages/email/emails/auth/*` into `packages/supabase/supabase/templates/*.html`, and `config.toml` holds their subjects. It renders three templates: `magic_link` for the sign-in code, `email_change` and `reauthentication`. Each one shows its code first, as text. The one link is in `magic_link`: `{{.SiteURL}}/verify?token_hash={{.TokenHash}}`. It signs in on a button, never on the GET. Push and read back:

   ```sh
   SUPABASE_ACCESS_TOKEN=… bun tooling/auth/push-hosted-auth.ts --ref <project-ref>           # dry run: diff of the managed keys only
   SUPABASE_ACCESS_TOKEN=… bun tooling/auth/push-hosted-auth.ts --ref <project-ref> --apply   # PATCH, GET again, byte-compare; exit 1 on any difference
   ```

   `--apply` refuses before any PATCH unless the project's `site_url` is exactly `https://app.sumdoor.com`. Then send yourself a code: six digits as text, the Sumdoor wordmark (D61), the link signing in from another browser.
8. **SMTP**: Resend on `mail.sumdoor.com` — host `smtp.resend.com`, port 465, user `resend`, password = a Resend API key restricted to sending from `mail.sumdoor.com`, sender `Sumdoor <auth@mail.sumdoor.com>`; raise the Auth email rate limit above the default if OTP mail throttles during e2e against staging.
9. **Extensions** `pg_trgm`, `unaccent` — created by `NN_extensions.sql` so local and hosted match; confirm in Database → Extensions.
10. **Spend cap on**; compute Micro; no IPv4 add-on (the api reaches the direct host over IPv6, DEPLOYMENT §1.1); daily backups (Pro, 7-day retention) — §backup.
11. **Storage**: buckets `vault` (private), `media` (public), `pr-screenshots` (public) created by `NN_storage.sql` — verify after the first `migrate`; create **S3 access keys** for the CI `screenshots` job (DEPLOYMENT §5.4).
12. **Realtime**: no publication for Postgres Changes; private channels only; `realtime.messages` policy comes from `NN_realtime.sql` (D46).
13. **Branching**: one persistent branch `staging` (`gxtjwvzmlxapwkffopkl`) following `main`, whose session pooler URL lives in `SUPABASE_STAGING_DB_URL` of GitHub environment `Production` so `.github/workflows/production.yml` (`migrate`) applies and reads back every migration on `staging` before production; PR branches only on the `preview` label (D40). Branching needs only the Supabase GitHub integration. Never connect the Supabase Vercel integration, and never create the Supabase organization through the Vercel Marketplace (T6, T7, [R8](https://github.com/comonadhq/sumdoor/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)): the integration would sync database URLs and secret keys onto Vercel, and the Marketplace variant cannot serve `auth.sumdoor.com`. `preview.yml` hands a branch's URL and publishable key to `vercel build` itself (DEPLOYMENT §5.4).
14. Record the hosted facts below the day they happen (non-secret; the project ref is also the CI variable `SUPABASE_PROJECT_REF`):

| Fact | Value | Date |
|---|---|---|
| Project ref · region | `nkloldnzhxtjtptpepnu` · `eu-west-2` | 2026-11-29 |
| `staging` branch ref | `gxtjwvzmlxapwkffopkl` | 2026-11-29 |
| Custom domain `auth.sumdoor.com` active | `https://auth.sumdoor.com` (`5_services_reconfigured`) | 2026-11-29 |
| JWT signing keys switched to ES256 | ES256 `b9fde219-c0e5-42b8-b195-be2a6f43bd8c`; legacy HS256 secret revoked, legacy keys disabled | 2026-11-29 |
| Google OAuth provider | Google Cloud `sumdoor` (`extreme-wind-516323-i6`), Web client `117350379269-e7osqbbh0frcrmch9tvotarnqpkvr8fc.apps.googleusercontent.com` (prod + staging, `NEXT_PUBLIC_AUTH_GOOGLE=true`) | 2026-11-29 |
| Apple client secret **expires** (= generated + 6 months) | — | — |
| Sign-up switched on (B34) | — (`disable_signup = true`) | — |

## §stack:new — per-worktree lane stacks (D39, D63)

The default stack is committed, is what CI starts, and `stack:new` never touches it. It belongs to the main checkout (`~/Projects/sumdoor`): the owner's browser sessions and the only `trigger dev` worker (`programme.md` §3 rule 7). Every lane worktree, `ops` included, runs its own stack.

```sh
bun run stack:new  <a|b|c|ops> [--base <n>] [--app-base <n>] [--no-start] [--force]
bun run stack:down <a|b|c|ops> [--purge]
```

`stack:new` resolves the lane and its two port bases. A flag wins, then the render of the lane in this worktree, then the §local table. Then it refuses each of these, and only then writes (DS-128):

- the shared stack by name (`default`, `sumdoor`) and by port;
- a Supabase or app block that overlaps a block of the default stack, a `FORBIDDEN_BASES` block, a block of another lane or the lane's other block;
- a port that already listens;
- a lane that this worktree rendered on a different block;
- a lane that this worktree did not render while Docker holds volumes of its project (label `com.supabase.cli.project=sumdoor-<lane>`), or while `docker volume ls` cannot answer;
- an existing `.env`, or a file where a `.env` link goes, without `--force`. The same holds for `.env.local`, `.env.test` and the other files that bun or Next loads over `.env`, in the root or in a linked folder (`.env.{local,development,development.local,test,test.local,production,production.local}`);
- a name in `.env.example` that it does not render and whose value names a `sumdoor.localhost` alias, or a port of the default stack, of another lane or of a `FORBIDDEN_BASES` block, with or without a host.

A refusal exits 2, names each problem and writes nothing. `--force` moves the existing `.env` files aside and overrides no other refusal. `stack:new` writes these:

1. `packages/supabase/.stack/<lane>/supabase/config.toml`, rendered from `packages/supabase/supabase/config.toml.template`. It holds `project_id = "sumdoor-<lane>"`, the lane's ports, and a `site_url` and redirect list from the lane's dashboard port. Its `[db.seed] sql_paths` is the list of the committed `config.toml`: `./seed.sql`, each `./seed/lanes/<lane>.sql` in name order, then `./seed/screenshots.sql`. Git ignores it, so a lane's PR carries no config diff.
2. Symlinks from that rendered `supabase/` back to each of the committed `packages/supabase/supabase/{migrations,schemas,seed.sql,seed,tests}` that exists. So every lane uses one set of SQL, never a copy (DS-129). The auth email templates are the one copy: `stack:new` copies `templates/` into the render. Supabase CLI 2.120.0 does not start when a `content_path` goes through a symlink to a file outside the workdir (measured, B04/S5b). After `bun run email:auth`, run `stack:down <lane>` and then `stack:new <lane> --force`.
3. The worktree's root `.env`. Its first line is `SUMDOOR_STACK_LANE=<lane>`. Then comes `.env.example` with three lane values: `PORT` (the api), `DATABASE_URL` (`sumdoor_api` on the lane's db port) and `SUMDOOR_CORS_ORIGINS` (the dashboard origin). Then come `SUMDOOR_WEBSITE_PORT` and `SUMDOOR_DASHBOARD_PORT`, the lane's website and dashboard ports (DS-135), and `NEXT_PUBLIC_API_URL`, the lane's api origin, which the dashboard's tRPC client calls (B05/S2b). Last comes `SUMDOOR_ENCRYPTION_KEY`, a new random key of 64 hex characters. The api signs Confirm tokens with it, and from B13 it also encrypts Provider credentials with it. A Session that adds a name to `.env.example` with a default-stack value also adds its lane value to `tooling/stack/render.ts`, or `stack:new` refuses (DS-129). Then `stack:new` links `.env` into each `apps/<app>/` with a `package.json` and into `packages/db/`. A `bun` process reads only the `.env` of its own folder. `--force` moves each of these files to `<file>.bak-<ISO>`. A copied `.env` is how a lane writes to another lane's database, so the tool never copies one.
4. Unless `--no-start`, `stack:new` runs `supabase start` and writes the minted `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` into `.env`. Then it runs `migration up` and `bun run seed`. Then it prints the port map, also with `--no-start`. Exit 1 names the step that failed.

Rules: run every Supabase CLI command for a lane from `packages/supabase` with `--workdir .stack/<lane>`. Examples are `supabase db push --local --workdir .stack/<lane>` and then `supabase migration list --local --workdir .stack/<lane>`. A bare `--local` acts on the shared default stack (AGENTS.md §9). `stack:new` and `stack:down` run under `bun --no-env-file`, so an old `.env` never gets to the CLI. Keep one worktree for each lane key (sessions.md §2). Two worktrees that render the same lane share its `project_id`, and so its containers and volume. So `stack:new` refuses a lane that this worktree did not render while Docker holds volumes of `sumdoor-<lane>` (DS-128).

On a lane, the api binds the lane's api port from `PORT` in the linked `.env` (measured with `bun src/index.ts` in `apps/api` on lane `a`). The lane's auth `site_url` and `SUMDOOR_CORS_ORIGINS` name its dashboard origin: `http://localhost:3511` (`a`), `3521` (`b`), `3531` (`c`) or `3541` (`ops`). No lane gets a portless alias. `apps/website` and `apps/dashboard` bind `SUMDOOR_WEBSITE_PORT` and `SUMDOOR_DASHBOARD_PORT` from the `.env` in their own folder, or `3500` and `3501` when it has none. Their scripts read the file with `sed`, because `bun run` does not give the shell of a script the values in `.env` (DS-135). So `bun dev` on lane `a` binds `3510`, `3511` and `3512`. `trigger dev` runs on the default stack only.

On a lane, the root `bun run test` still runs `tooling/stack/db-types.test.ts` and `tooling/stack/schema-drift.test.ts`, which use the shared default stack. So on a lane, name the packages or test files that you run, until a Session moves those two files to the lane.

`stack:down <lane>` refuses a lane that this worktree did not render, and a render whose `project_id` is not `sumdoor-<lane>`. It runs `supabase stop --workdir .stack/<lane>` and keeps the volumes and the render. `--purge` adds `--no-backup`, which removes the containers and volumes, and then removes `.stack/<lane>` (DS-133). `stack:down` stops only Supabase, so stop the api or `bun dev` first. Before you render a lane on a different block, run `stack:down <lane> --purge`. Supabase identifies a stack by its `project_id`, so a new render attaches to the old stack and does not move it.

A lane rendered before a change to `config.toml.template`, the seed list, the lane `.env` keys or the `.env` links keeps its old render. To get the change, run `stack:down <lane>` and then `stack:new <lane> --force`. The new `.env` has a new `SUMDOOR_ENCRYPTION_KEY`, but the volumes keep the rows that the old key encrypted. To read those rows, copy the old key from `.env.bak-<ISO>`. To start clean, use `stack:down <lane> --purge`. `lanes.test.ts` fails if the §local tables and `LANE_PORTS` differ in a cell. `new.test.ts` fails if the usage block above differs from the flags of the two tools.

## §saltedge — Pending → Test → Live/Partner (D25, D26, D49, D50, DZ-82, DZ-84)

| Status | What it allows | Limits | Sumdoor uses it for | When |
|---|---|---|---|---|
| **Pending** | fake providers only (`fakebank_simple_xf`, `demo_with_custom_data_client_xf` — CSV-driven), full API shape | 1,000 categorised Transactions a day (R2); fake Connections capped (10 in the v6 docs, 100 simulated in Partner ToU §4.1) | CI fixtures, adapter snapshot tests, local dev, previews, `staging` | T3, W0 |
| **Test** | real Institutions, the owner's own banks | **90 days, ≤100 Connections** | Test access (DZ-84): the owner's Space only, for the markets in `saltedge.test_access.countries`, from the grant — requested only once Salt Edge's written confirmation is on file — until the Live cut-over or the end of Test access; Trips/Recurring/Debts data | Test-access application and written request with the chosen start date by M1 (2026-11-25); Request Test Access pressed within one working day of B17's full merge, with G16's confirmation on file (DZ-82) |
| **Live / Partner** | production; Partner Program = Salt Edge's AISP licence; customer creation needs only the User's verified email and the EULA acceptance (DZ-68) | per contract (R2) | launch: **UK Accounts only** (G14 (#177) → DZ-69) | application package filed by M4 (B25/S11) and submitted for Live review ≥ 7 days before the go-live gate; go-live gate = grant + 75 days (B32, DZ-82); live UK Connections also wait for T11 (#174), the FCA registration of Comonad as Salt Edge Limited's agent — connect flows route by the Institution's country (`institutions.country_codes`, narrowed to the country the User picked) through `provider_routes` (B13); its row `GB → saltedge` is seeded by B16 and enabled once T11 is done; every other market stays disabled until it is enabled through §markets (DZ-78), and EU or other Accounts use CSV/manual import meanwhile |

**The clock** (`docs/product/module-map.md` §5; DZ-82). Test ends at `greatest(grant + 90 days, saltedge.test_extension.until)`, computed only in `private.provider_access('saltedge')` (B13/S2, extended in B16/S8b); the go-live gate is grant + 75 days, fixed (DZ-50). The app's copy of the dates lives in `private.platform_settings` (`saltedge.test_requested_at`, `test_granted_at`, `test_extension`, `live_applied_at`, `live_granted_at`, and DZ-84's `test_access`), written through `superadmin.settings.*` in `(admin)/admin/settings` the day each event happens; the table below is the owner's note of the same dates. Readiness checks: T11 filed complete by grant + 15 days; at grant + 45 days and at each release checklist — SPA agreed, Live review submitted or passed, B32/S1 due by the gate; on the first miss, and by grant + 60 days at the latest, the owner asks Salt Edge in writing to extend, and the answer is stored as `saltedge.test_extension = {until, confirmation_ref}`. `platform.consent_watch` raises `test_status_expiring` at T−30, T−14 and T−7 days before the Test end, and the connection-health page shows the end and the go-live gate from the day Test is granted (B16). Fallback if Live is late: CSV/manual import (D43), plus Plaid UK only through the GB → plaid standby route (R3 fill, a contract naming GB, Comonad registered as Plaid Financial Ltd's FCA agent; DZ-78, §markets). GoCardless Bank Account Data is closed to new sign-ups, so Sumdoor has no GoCardless adapter (D26, R1; the never-build list, ADR 0002).

| Event | Target (DZ-82) | Date | Owner note |
|---|---|---|---|
| Pending registration, RSA public key uploaded | now | — | T3 |
| Test-access application and written request (chosen start, G16's confirmation, extension terms, SPA, T11 filing) | ≤ 2026-11-25 (M1) | — | T24 |
| Test-access confirmation received (Salt Edge reference, markets covered) · `saltedge.test_access` written through the superadmin door | before Request Test Access is pressed | — | DZ-84 |
| Request Test Access pressed | within one working day of B17's full merge (target 2026-12-16) | — | T3 (#127) |
| Test granted (`test_granted_at`) | 2026-12-18 | — | |
| T11 filed complete (grant + 15 d) | ≤ 2026-12-31 | — | T11 (#174) |
| Live/Partner package filed | by M4 (2027-01-22); DZ-83's forecast P85 for B25/S11 replaces this target | — | B25/S11 |
| Readiness check (grant + 45 d) | 2027-02-01 | — | |
| Expiry drill (M5 release checklist) | ≤ 2027-02-12 | — | B32/S10 |
| Extension asked if any check missed (grant + 60 d at the latest) | ≤ 2027-02-16 | — | `saltedge.test_extension` |
| Live review submitted (≥ 7 d before the gate) | ≤ 2027-02-24 | — | B25/S11 |
| Go-live gate (= grant + 75 d) | 2027-03-03 | — | B32/S1 |
| Test end (= `greatest(grant + 90 d, test_extension.until)`) | 2027-03-18, or the extension date | — | |
| Test access ended (Test end, Live granted or withdrawal) · record deleted; Test Connections removed at Salt Edge | at the Test end, B32/S1 or Salt Edge's withdrawal | — | DZ-84 |

Write `saltedge.test_access` only after the confirmation is filed here; delete it at B32/S1 or on Salt Edge's withdrawal.

**Test start checklist** (B17's last session posts it on T3, #127; the owner presses Request Test Access, or confirms the deferred activation, within one working day of it going green):

1. B16 and B17 merged and deployed.
2. `platform.consent_watch` running behind `gatedCron` with `SUMDOOR_CRONS_ENABLED` on.
3. `superadmin.settings.*` live.
4. G16's `saltedge.test_access` written with its `confirmation_ref`.
5. I4b, I18 and `test_clock_expiry` green.
6. The owner's CSV history imported for the Accounts to be connected.

**Test grant day:**

1. Write `saltedge.test_granted_at` from Salt Edge's grant notice.
2. Connect Monzo, Starling, Barclays and Amex.
3. Confirm that the I18 cutover leaves zero duplicates.
4. Record each Institution's `max_fetch_interval`, `max_consent_days`, `extra.id` fill and whether `fetch_from_date` was honoured, on T3 and in B16's Open questions.

**Test-expiry drill** (lane stack, fake provider, clock override; M5's release checklist and B32/S10):

1. `platform.consent_watch` expires a `provider_status = test` Connection (`test_status_expired`).
2. Its history stays `ready`.
3. A CSV import into the same Account adds no duplicate.
4. A reconnect under `supersedes_connection_id` merges (`bank.relink_merge`, I4b).

**Keys and signing.** Generate one keypair per Salt Edge client — the Pending client (local, previews, `staging`) and the Test → Live client (production) — and keep the production private key only on Fly:

```sh
openssl genrsa -out saltedge.pem 2048
openssl rsa -in saltedge.pem -pubout -out saltedge.pub       # upload saltedge.pub in Salt Edge → Client → Public keys
fly secrets set -a sumdoor-api SALTEDGE_PRIVATE_KEY="$(base64 < saltedge.pem)" SALTEDGE_APP_ID=… SALTEDGE_SECRET=…
```

Every request carries `App-id`, `Secret`, `Expires-at` (unix, ≤ +60 s) and `Signature` = base64(RSA-SHA256(`expires_at|METHOD|url|body`)) over the raw body; required for Live, used from day 1 so nothing changes at cut-over. Salt Edge has no Node SDK — the client is generated from `swagger-v6.json` in `packages/banking/src/providers/saltedge` (B16).

**Salt Edge customer (D49 as amended by DZ-68, G13 (#176)).** Sumdoor holds only what Salt Edge requires: the User's verified email (already in Supabase Auth, never copied) and the End User Licence acceptance timestamp. `POST /customers` is sent once the email is verified, after the EULA-acceptance step on the User's first Salt Edge Connection (B16) — there is no identity form; `customer_id` and `eula_accepted_at` live per Space in `private.saltedge_customers(space_id, customer_id, eula_accepted_at, created_at …)`; Sumdoor does not collect name, date of birth, citizenship or account type, because every stored field has a documented purpose and a field without one is not collected. `DELETE /customers/{id}` runs in the GDPR delete cascade (B31). Connect: `POST /connections/connect` with `categorization = "personal"`, `fetch_from_date` = 24 months, `background_refresh` ≤4/day, popup never iframe; `from_id` cursor in `connections.sync_cursor`; the pending set is replaced on every fetch (pending ids are never keys, I4).

**Callbacks.** `success`, `fail`, `notify`, `destroy`, `provider_changes`, `consent_status` → `POST https://api.sumdoor.com/webhook/saltedge/<kind>`, registered in the Salt Edge dashboard per client (a lane uses the preview app's origin or a tunnel). The connect popup's `return_to` is `https://app.sumdoor.com/api/saltedge/callback` (`apps/dashboard/src/app/api/saltedge/callback`), which only hands control back to the api. Verified with `SALTEDGE_CALLBACK_PUBLIC_KEY` (`Signature-key-version: 6.0`) over raw bytes; written to `provider_webhooks` first; idempotent on the 1–3 repeats Salt Edge sends; 200 on drop. A reconnect that yields a new Salt Edge connection id sets `supersedes_connection_id` and runs `bank.relink_merge` (I4b) — it never produces a user-visible duplicate.

**Status page.** Subscribe the owner's address to Salt Edge's status page (T3); an incident there is the first thing to check when `sync_failed` activities cluster.

## §plaid — sandbox in W1, production behind the Custom contract (D2, D47)

- **Sandbox now (B13):** `PLAID_CLIENT_ID`, `PLAID_SECRET` (sandbox), `PLAID_ENV=sandbox` on Fly and in `.env`; sandbox users `user_transactions_dynamic` (moving data) and `user_custom` (scripted). Link opens from the dashboard's connect flow (B13/S5–S5b: Institution search → Plaid Link → account selection, steps held in URL state); `/transactions/sync` with the cursor saved only after the batch commits; `days_requested = 730`; `persistent_account_id` as the Account identity tier 1; `modified[]`/`removed[]` forwarded to the canonical row after a merge (I4).
- **Webhooks:** `POST https://api.sumdoor.com/webhook/plaid`; verify the `Plaid-Verification` ES256 JWT against Plaid's JWKs cached by `kid`, compare the body sha256, reject >5 min skew; `provider_webhooks` first; 200 on drop. Register the webhook URL and the OAuth redirect URI (`NEXT_PUBLIC_APP_URL` + the connect callback path) in the Plaid dashboard per environment.
- **UK/EU relink:** update mode is not available; consent renewal = `/item/remove` + a new link + `bank.relink_merge` under `supersedes_connection_id` (I4b). Call `/item/remove` on every disconnect — dormant Plaid Connections cost money.
- **Production request (T9, R3, R17):** file the Production access form for **Comonad Limited (UK)** in W1 to learn the Custom-contract terms and minimum; UK/EU entities get no Trial/PAYG. `PLAID_ENV=production` and the production secret go on Fly only when the contract is signed (B32, W5); until then the Plaid Provider is sandbox-only and the connect UI hides it for real Institutions. Plaid Liabilities / Investments / Enrich / Recurring are US/CA only — UK Debts and Investments are manual-first (D31, D48). US/CA, the Plaid EU option and the GB standby follow DZ-78 (§markets); GB also needs Comonad on the FCA Register as Plaid Financial Ltd's agent.
- **Logos:** Plaid `logo_url` is hotlinked on Plaid rows only (from B32/S4); Brandfetch is a browser hotlink; `media` holds only Platform Admin uploads until the R4 mirror (B32/S8).

## §markets — enabling a Market (DZ-78)

A Market opens bank connections when its `provider_routes` row is enabled, and a row is enabled only when its `market-review` issue records gates a–h: (a) counsel's opinion on who provides AIS to the User and Comonad's status; (b) a Provider contract naming the market; (c) approved connect, privacy and marketing wording; (d) privacy notice, controller roles, transfer basis and, for the EEA, a GDPR Art 27 representative (T18); (e) consumer-law and language clearance for the residents the route serves; (f) the Assistant's AI disclosure live, allowance-headroom copy cleared or hidden; (g) verified seeds and synced Institutions; (h) a preview dry run with `second-market.test.ts` green. Priority picks which review is funded first — US → plaid; IE, NL, DE → one EU route; FR, ES, IT and CA routes on their own reviews, their residents only after B35 releases their copy locale (DZ-86); GB → plaid only as a standby while GB → saltedge is off — and a market whose gates pass may open ahead of a stalled one. One opinion may cover several countries; GB's reference stays T11 (#174).

1. Open a `market-review` issue from the template.
2. Collect gates a–h on it, each with its evidence; for FR, ES, IT or CA the Availability evidence also links the copy-locale release PR and counsel's approval of the legal texts in that locale (DZ-86, §i18n).
3. Land any missing seeds (`country_profiles`, taxonomy, wrappers, `tax_rules`) through a B10 data PR:
   1. Edit the reference files in `packages/supabase/supabase/seed/reference/`. Never edit `seed/markets/*.sql` or a generated seed migration by hand.
   2. Write a record that has no public source yet with `verified: false` and a `note`. Leave out the facts that no source states. The record generates no row. Add its name to the list in the test `name the records that generate no row` of `tooling/seed-reference.test.ts`, and remove the name when the record gets its source. Gate g reads the names that the command prints.
   3. Keep the key of a record for life. A changed fact changes its row in place.
   4. For an allowance that changes, add a record with the same `code` and a later `effective_from`. Give the old record its `effective_to`.
   5. Give a wrapper that is closed to new contracts its `available_to`, and keep the record.
   6. On a lane stack, run `bun run seed:generate <slug> <B<nn>/S<n>> <NN–NN>` with the Block and the band of the PR, for example `bun run seed:generate markets_ie B10/S6 30–32`. It writes `seed/markets/*.sql` and one migration `<version>_seed_<slug>.sql` in the minute decade of the stack lane.
   7. Push the migration to the lane stack, then run `bun run test`. `tooling/seed-reference.test.ts` reds on drift, and `market_seeds.test.sql` holds the rows.
   8. Regenerate after a merge of `main` that brings another generated seed migration. First delete the unmerged seed migration of the branch, because the newest one must hold all rows. Then run the command, `bun run reset` and `bun run seed`, because the lane stack already holds the deleted version. Do the same to change rows that the branch generated before.
   9. To remove a record, write an idempotent migration by hand in the same PR, after the generated one. It deletes the row by its key. A wrapper or a global Category leaves only with a board decision.
4. Run `platform.sync_institutions` for the country.
5. Dry-run on a `preview` Supabase branch: `provider_routes_set` for the row, then `second-market.test.ts` green.
6. In production, at AAL2: `sumdoor provider-routes set <CC> <provider> --consent-kind <uk90|eu180|plaid> --enable --review comonadhq/sumdoor#<n>`; read the confirm token's effect sentence and confirm (`superAdminProcedure('governance')`, scope `markets.admin`).
7. Read back `provider_routes_list` on all four doors.
8. Update the privacy and marketing copy the same day.
9. Invite waitlisted residents of that country (non-owner invitations go only where gates d–f pass; residents of FR, ES, IT and CA only once B35 has released the country's copy locale, together with its `SALES_MARKETS` row, DZ-86).
10. Turn-off is the same command with `--disable`: new connects, reconnects and Consent renewals are refused; existing Connections sync until their Consent ends, and Provider removal always runs; Connected Plans in that country renew as Core after notice (§billing).

## §i18n — copy locales and translation (lands B35; DZ-86, ADR 0023)

Until B35, en-GB is the only released copy locale and this section is a plan; B35/S6 writes the commands it names.

1. **Releasing a copy locale:** the locale's catalogues are 100 % `reviewed` (`bun run i18n:status <tag>`); every `legal.*` key is `counsel_approved`; the catalogue gate, the `en-XA` sweep and the locale's smoke e2e are green; `bun run shots --locale <tag>` is committed; a PR sets the tag `released` in `packages/i18n/locales.json` with its `review_ref`; the same day the country's `market-review` issue records the Availability evidence and its `SALES_MARKETS` row lands (§markets, §billing).
2. **New and reworded keys, then the weekly review batch:** the PR that adds or rewords an en-GB key outside `legal.*` runs `bun run i18n:draft --changed`, which drafts exactly those keys as `machine` in every released locale (Anthropic through the AI Gateway, zero data retention) and commits them, so the coverage and staleness legs stay green; each week `bun run i18n:export <tag>` writes the XLIFF of the `machine` strings that the linguist's CAT tool imports; the linguist post-edits in context with the locale's screenshots; `bun run i18n:import` writes the edits back as `reviewed`; the board's docs PR reports the `machine` count and the stale legal texts per locale.
3. **Legal-text update:** counsel first. An en-GB change ships at once; every released locale's text becomes stale (derived: its `source_version` is behind the en-GB `version`, never a stored status), keeps serving its last approved version, and one `legal-sync` issue per locale opens; counsel adapts, a translator translates and a second linguist revises; the locale's new version carries its `approval_ref`, and DZ-79's notice rules apply in that locale when its own version changes. A legal text is never `machine`.

## §resend — sending on `mail.sumdoor.com`, inbound mail on `inbox.sumdoor.com` (D44, D57, R5, DZ-76, T15)

1. **Domains:** verify `sumdoor.com`; add `mail.sumdoor.com` with region Ireland (`eu-west-1`) and open and click tracking off — a region cannot be changed later without deleting and re-adding the domain; `mail.sumdoor.com` is the only sending domain (SPF, DKIM, DMARC; also the Supabase Auth SMTP sender; notices go from `notifications@mail.sumdoor.com`, ADR 0019); `inbox.sumdoor.com` is the receiving domain — add the MX record Resend's receiving page shows at the **lowest** priority, nothing else on that subdomain.
2. **Apple relay:** in Apple Developer → Certificates, Identifiers & Profiles → Sign in with Apple for Email Communication, register `mail.sumdoor.com`, Resend's return-path subdomain, `notifications@mail.sumdoor.com` and `auth@mail.sumdoor.com`, so mail reaches Users who signed in with Apple's private relay address.
3. **Addresses:** one per Space, `{slug}@inbox.sumdoor.com`, random and rotatable (`spaces.inbox_slug`, `inbox_slug_rotated_at`, door `inbox_rotate_address`); the old slug stops matching the moment it rotates. Catch-all routing on the subdomain is what R5 measures first.
4. Configure `https://api.sumdoor.com/webhook/resend-inbound` for `email.received`. Set `RESEND_WEBHOOK_SECRET` and the separate `RESEND_RECEIVING_API_KEY` on Fly. The API authenticates the raw body with the Svix signature. It stores the callback once per `message_id` before it starts `inbox.ingest`. Fly skips non-PDF files below 100 KB. It saves each original in the Vault and records the SPF and DKIM verdict on the Inbox item.
5. **Delivery events (B29):** a second webhook, `https://api.sumdoor.com/webhook/resend-events`, for `email.bounced`, `email.complained` and `email.suppressed`, with its own signing secret → `RESEND_EVENTS_WEBHOOK_SECRET`; a bounce, complaint or suppression pauses that Space's email (`email_paused`, ADR 0019 D8).
6. **Limits (R5)** — fill in with the measured values and date; until measured the adapter assumes the smaller of the two columns:

| Limit | Assumed | Measured (date) |
|---|---|---|
| max message size | 25 MB | — |
| max attachment size / count | 10 MB / 10 | — |
| attachment `download_url` lifetime | 1 h | — |
| received-mail retention at Resend | 7 d | — |
| catch-all on a subdomain | supported | — |
| inbound counts against the sending quota | yes | — |

7. **Test after any change:** forward a PDF receipt and an HTML-only e-receipt to your own address; both become Inbox items (`type` receipt, extracted amount/date/Merchant guess, line items) and the receipt matches a seeded Transaction with a Match suggestion, never an auto-match (flag `auto_match_receipts` stays off until ≥ 20 labelled pairs exist — `docs/product/module-map.md` §7, `decision-log.md` §3). If R5 rules Resend inbound out, a replacement inbound supplier is an owner decision that amends ADR 0002 row 6 (Postmark is on the never-build list); no fallback adapter is built.
8. **Suppression removal:** the User resumes email in settings (`email_paused` off); the owner removes the address in Resend → Suppressions. Both are needed: Resend keeps refusing a suppressed address until it is removed there.
9. **Staging tests (sending, B16/S10):** send to Resend's bounce, complaint and suppression test addresses and watch each event pause email; send to a Gmail test account and check that Gmail shows its unsubscribe control and that the DKIM `h=` tag lists `list-unsubscribe` and `list-unsubscribe-post` (RFC 8058).
10. **Local:** with `RESEND_API_KEY` unset, notification mail goes by SMTP to Mailpit — `http://127.0.0.1:54824` on the default stack, each lane's `mailpit` port on a lane stack.

Resend keeps account data and logs in the US whatever the sending region (DZ-81; `NOTICE.md` §2.3), so subjects and minimal bodies carry no personal or financial data (ADR 0019 D7).

### Recover an Inbox delivery

1. Use the Resend email UUID (`data.email_id`) to find the run. Keep only IDs in run data and logs. Never copy mail, addresses, hashes or signed URLs into a retry.
2. For HTTP 503, examine the reason code. Restore the Fly secrets or the failed service first. On Fly, look for the saved callback with `resendCallbackByEmailId` from Connections. If none exists, request another signed delivery from Resend.
3. HTTP 200 can mean a repeat or a refusal. Invalid signatures and unknown or retired addresses produce no work. A blocked sender leaves only a callback. Do not replay a refusal.
4. If dispatch failed after commit, another callback cannot start the job. Run `inbox.ingest` with only `{"emailId":"<email UUID>"}`. Use the same input after a partial failure. For an upload, use only `spaceId` and `inboxItemId`. For mail, Fly requires an active address and a sender outside the blocklist. If Resend returns HTTP 403 on a file download, Fly requests a fresh URL once.
5. Read each document with `inbox.get`. Expect one original per file and one `inbox_received` Activity per new document. If extraction failed, the row stays in `processing`. Restore Gateway access before the next attempt. A retry must preserve earlier decisions.

### Retry file removal

- For `unmatch_required`, the owner must first use `inbox.unmatch`. After a Storage failure, keep the row. Restore Storage access and repeat `inbox.delete` with fresh confirmation. The API removes previews before the original. Look for the `inbox_deleted` audit Activity. Make sure the row is gone.
- For Space erasure, run `eraseSpaceDocuments(spaceId)` again on Fly. It removes all files under the Space prefix through the Storage API. Never delete Storage rows with SQL. B31 sets `files_done_at` only after the prefix is empty. Only the B31 saga can proceed to the Auth deletion and Space cascade. Leave address reservations intact.

### Monitor the daily Inbox sweep

At 00:00 UTC, `inbox.no_match_sweep` runs when `SUMDOOR_CRONS_ENABLED=true`.
Examine the Trigger run and the `inbox_no_match` audit Activities.
Only `pending` rows at least 90 days old change to `no_match`.
Each transaction locks up to 100 rows and skips locks that another writer holds.

After a failure, restore database access. Repeat the task with `{}` or let the next daily run take the remaining rows.
The sweep preserves the originals. B31 applies retention.

## §billing — Stripe (B34, DZ-79, ADR 0020)

Hosted Stripe work is owner-only and happens in the live Dashboard or through the tools below; `billing.*` Doors and the `/webhook/stripe` route do the rest.

- **Price change:** `bun tooling/billing/catalogue.ts --write` creates a new `Price` version with `transfer_lookup_key`, then `--check` is green. Never edit a `Price`, and never archive one to migrate Users off it — an active Plan keeps its price (ADR 0020 D3, D8).
- **Refunds:** through `billing_cancel` (the cooling-off rules of ADR 0020 D6), or an owner refund in the Stripe Dashboard recorded the same day as a `private.platform_audit` row (§incident, data-fix policy).
- **Event replay:** `billing.daily` replays the last 72 h of Stripe Events through the webhook handler; a manual re-send is in the Stripe Dashboard. Both are idempotent on `private.billing_events`.
- **`comp`:** only through `superadmin.spaces.setPlan` at AAL2, audited.
- **VAT watch:** Stripe Tax threshold monitoring; register and switch collection on for a jurisdiction before its threshold is crossed (T21).
- **Route turn-off:** after `--disable` (§markets), confirm that the `plan_changing` notices went out (ADR 0019 D2) at least 30 days before each affected Connected renewal.
- **Opening a sales market:** the `market-review` issue (§markets) → a `SALES_MARKETS` PR → `catalogue.ts --write` for its currency.

## §fx — FX rates: the daily load and the backfill (B12, ADR 0012 D4)

`fx.daily` runs each day at 17:30 in the time zone `Europe/Berlin`. Each run does three steps in this order.

1. **Backfill.** The run reads the ECB's history file. It fills each currency whose stored history does not go back to the first date of that currency in the file.
2. **Daily load.** The run reads the later publications through Frankfurter. It writes the rates of each date, up to its own date.
3. **Carry.** For each day that the ECB skipped, it writes the last published rates with `provider = 'ecb-carry'`. It writes a weekend after its Friday has a publication. It writes a holiday after the next publication.

The backfill has no task of its own. To run it or to run it again, run `fx.daily` by hand. A run only adds rows and never changes a stored row, so a second run is safe. After a run that adds a rate, `ledger.retry_snapshots` fills the Transactions that waited for one (I10).

**When to run it by hand:**

- after the first release that holds B12/S1
- after a migration adds a code to `currencies`
- after a failed run or a missed run
- when a Door answers `missing_rate` for a published day that is before the first stored date of the currency or after its last one

**In production**, after the owner makes the Trigger.dev project (`DZ-100`):

1. Make sure that `SUMDOOR_CRONS_ENABLED` is `true` in the Trigger environment. With another value the run answers `fx.daily.skipped` and writes nothing.
2. Make sure that no other run of `fx.daily` is open. Two runs at the same time can leave a gap in a currency with no stored rows (#570).
3. In the Trigger.dev dashboard, open **Tasks**, open `fx.daily` and select **Test schedule**. Then select **Run test**. The timestamp fields do not change the run, which always uses today in UTC.
4. Read the output. `backfilled` names each currency that the run filled. `written` and `carried` count the rows of the daily load. `backfillWritten` and `backfillCarried` count the rows of the backfill.

**On a lane stack** there is no Trigger.dev environment. From the root of the worktree, this command runs the same body inline:

```sh
(cd apps/api && bun -e '
import { createDatabase } from "@sumdoor/db";
import { createJobDispatcher } from "./src/services/jobs/dispatch";
const database = createDatabase(process.env.DATABASE_URL ?? "");
await createJobDispatcher({ database, env: {} }).dispatchNow("fx.daily", {});
await database.$client.end();
')
```

The seed holds only the rates from 2025-10-31 to 2026-10-31, so the first run on a lane stack adds the history from 1999. `SUMDOOR_TODAY` sets the date of the run. To use another date, replace `{}` in the last argument with `{ date: "2026-11-02" }`. Before a full test run on that stack, reset it and seed it again.

**Check the result** with this query. `earliest` must be the first date of the currency in the file. `latest` must be the last day with an ECB publication. A series that the ECB stopped keeps its last date, such as `RUB` with 2022-03-01:

```sql
select quote, min(date) as earliest, max(date) filter (where provider = 'ecb') as latest, count(*) as days
from public.fx_rates group by quote order by quote;
```

**When a run fails,** its error names each currency or step that failed. The other currencies keep their rows. Correct the cause, then run it again. The next run writes only the days before the first stored date of a currency and the days after its last one.

**A gap between two stored dates** stays, because no run fills it. Two runs at the same time can make such a gap (#570). In the query above, `days` is then less than the number of days from `earliest` to the last stored date. `ISK` always has fewer days, because the ECB published no rate for it between 2008-12-09 and 2018-02-01. A gap and a wrong stored rate each need a correction by hand, and the owner must approve it first (§incident, data-fix policy).

**Attribution.** A Door or a screen that gives a rate names the ECB as its source (`NOTICE.md` §2.3).

## §prices — market-data prices (B27, DZ-80)

- **Enabling a vendor:** after T12 records the licence, the superadmin Door sets the `price_sources` row's `licence_ref`, then `enabled = true`; a source without `licence_ref` never serves. If the licence asks for attribution, set `price_sources.attribution`, which the `/investments` footer shows (`NOTICE.md` §2.3).
- **Token rotation:** `fly secrets set -a sumdoor-api` with the vendor's new token (DEPLOYMENT §6); the token lives on Fly only.
- **Catalogue:** re-run `investments.catalog_sync` from the Trigger dashboard after a vendor change or a missed weekly run.
- **Held closes:** a close moving ≥ 50× is held (`security_prices.held = true`, counted in `sync_runs.stats.held_unit_flip`). Review each one: release it, or fix the Security's `price_exponent_shift` (a pence/pounds quote-unit flip), then run `investments.prices_backfill` for that Security.
- **Fallback:** when the vendor is down or unlicensed, Users enter manual prices (`price_sources.priority`: manual, Plaid, vendor); nothing is fetched from a source without a licence.

## §merchants — Merchant takedown, erasure and retire (B18, DZ-75)

1. Verify the requester. A takedown comes from an address at the brand's registrable domain, or with evidence of rights; an erasure request comes from the person the listing names, whose identity is proved.
2. At AAL2, run `sumdoor merchants takedown <id> --ref <message-id>` or `sumdoor merchants retire <id> --reason erasure|invalid --ref <message-id>` (`superAdminProcedure('governance')`, `platform_audit`).
3. Read the confirm token's effect sentence and confirm.
4. Check that the logo renders as a monogram — Space overrides included — and that the `media` object is gone.
5. Record the date against the target — 5 working days for a takedown, one month for an erasure — then reply to the requester.

A takedown keeps the name, because it describes the User's own payment. An erasure clears identifying fields and keeps `wikidata_id` / `nsi_id` only to block re-import. A closed business stays `approved`; `invalid` is for a listing that should never have existed.

## §backup — backup and restore drill (B31; first run before M4)

Supabase Pro keeps daily backups for 7 days; PITR is not purchased (DEPLOYMENT §8). Storage objects (`vault`) are **not** in database backups. The drill proves a restore works and how long it takes — run it quarterly and after every release that changes `packages/supabase/supabase/schemas/`, on the `ops` lane stack, never on production.

1. Download the latest backup (Dashboard → Database → Backups) and, monthly, a logical dump of our own, encrypted with `age` to the owner's offline key: `pg_dump --no-owner --no-privileges --schema=public --schema=private --schema=util "$SUPABASE_DB_URL" | gzip | age -r <owner-public-key> > sumdoor-$(date +%F).sql.gz.age` into the owner store [B31 fixes the store]; only the last two monthly dumps are kept (DZ-81). The URL is exported for that one command from the password manager, never written to `.env` (DEPLOYMENT §4). The `vault` mirror is a weekly sync to a second bucket that propagates deletes, so an erased object leaves it within a week [B31 fixes the tool].
2. `bun run stack:new ops --no-start`, then `cd packages/supabase && supabase start --workdir .stack/ops` on the ops block (a bare `supabase start` acts on the shared default stack, AGENTS.md §9); `age -d -i <owner-key> sumdoor-<date>.sql.gz.age | gunzip | psql postgresql://postgres:postgres@127.0.0.1:57022/postgres`; then `select private.reapply_erasures()`, which replays the tombstone ids kept 90 days so no erased Space returns (DZ-81).
3. `bun run test` (pgTAP + query suites) against it; `bun dev:app` with the ops `.env`; open the owner's Space; compare `select count(*) from transactions` and the latest `sync_runs.finished` with production's numbers from the same day.
4. Check that no restored `storage.objects` row points at an erased Space; then record date, backup id, bytes, minutes to usable, result and any gap in the table below. A drill that cannot restore `private.*` (encrypted with `SUMDOOR_ENCRYPTION_KEY`) is a failed drill — the key's escrow is part of the backup.

| Date | Backup | Size | Minutes to usable | Result | Gap found |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

GDPR export (`export.space`, B31) is the per-Space twin of this drill: the zip must reopen as a complete ledger.

## §incident — basics

**First ten minutes.** `curl https://api.sumdoor.com/health/dependencies` → `fly status -a sumdoor-api` and `fly logs -a sumdoor-api` → Supabase Dashboard → Reports (connections, CPU) → Trigger `prod` runs (failed/queued) → Sentry → Salt Edge / Plaid / Resend status pages. Open the `defect` issue (§Record, below) with its first line before fixing anything.

| Shape | Looks like | Do |
|---|---|---|
| Fly suspend / stale socket | first request after idle fails, then recovers | reconnect-on-error should absorb it; if not, `fly machine restart`; check pool `max: 8` was not raised |
| Fly IPv6 egress lost | `/health/ready` reports the database `not_available` while Supabase's status is green; precedent: machines in `fra` lost public IPv6 egress on 2026-05-06, and Fly's advice was to recreate them ([R8](https://github.com/comonadhq/sumdoor/blob/research/supabase-fly-platform-facts/docs/research/supabase-fly-platform-facts.md)) | recreate the machine (`fly machine clone`, then `fly machine destroy` the old one); if it persists, set `DATABASE_URL` to the session-pooler URL as `sumdoor_api` for one machine only (the pooler's per-user pool would queue two × 8) and revert when IPv6 is back |
| Pool exhaustion | `remaining connection slots are reserved`, Trigger tasks stuck | `select usename, count(*) from pg_stat_activity group by 1`; pause crons (`SUMDOOR_CRONS_ENABLED=false` on Trigger), restart the api, then DEPLOYMENT §1.1 |
| Sync storm / Provider outage | `sync_failed` activities cluster; callbacks repeat | check the Provider status page; `SUMDOOR_CRONS_ENABLED=false` — which also stops `access.privacy_sweep`, so no `provider_webhooks` row ages out while the incident is open (DZ-81); never delete `provider_webhooks` rows; resume when green — replays are idempotent |
| Resend outage | notices late; deliveries stay `pending` | mail is delayed, not lost: each delivery retries within 23 h of its first attempt and the `notifications.dispatch` cron releases it when Resend is back; after that window it ends `failed` / `stale` and the in-app notice remains (ADR 0019 D6); never re-send by hand under a new key |
| Bad migration | `migrate` red on the pre-merge dispatch: the PR stays unmerged, nothing deployed; or red on `staging` before production was touched | fix the migration on the PR and re-run `safe-merge.sh`; if production already holds it, forward-fix with a new migration (DEPLOYMENT §4, §8); never `db reset`; if production code is already broken by a schema it cannot read, roll the api back to the previous image and ship the fix |
| Secret leaked | — | rotate per DEPLOYMENT §6 the same hour; `SUMDOOR_ENCRYPTION_KEY` is the one that cannot be hot-rotated — treat as re-consent of every Connection |
| Duplicate storm after relink / CSV overlap | review queue fills | this is an I4b / I18 bug, not an ops event: stop the sync for that Connection (`connections_disconnect` is wrong — use `sync_from_date`), open a `defect` issue on B17 / B21, never bulk-delete |
| Wrong money shown | a float, a `BigInt`, a 1:1 FX | `P7` regression — `model-ids`/`schema-drift` green does not excuse it; hotfix is a kernel PR with a golden |

**Data-fix policy.** Never an ad-hoc `UPDATE` on a hosted database, and never DDL outside the `migrate` job (DEPLOYMENT §4 rule 7). Use a Door (so an audit-band Activity with `undo` exists), or commit `tooling/ops/<date>-<name>.sql` through a normal PR (idempotent, batched, with a `select count(*)` precondition) and run it as the owner with `psql "$SUPABASE_DB_URL"` exported for that one command, then log it as a `private.platform_audit` row. Provider rows are soft-deleted only; a merged row keeps `merged_into_id`.

**Record.** There is no markdown incident table (`docs/product/programme.md` §7). Each incident is one GitHub issue labelled `defect` + `block:B<nn>`, titled with what broke and how it was measured; the body carries date, shape, detection → recovery minutes, cause, and the gate or test that would have caught it, with the PR that adds it linked when it merges. Until launch the only User is the owner; an incident that touches personal data also follows §breach, which holds every external notification step; from W5 (B34) the status page carries service incidents.

## §breach — personal-data breach (DZ-81)

A personal-data breach is any loss, disclosure or corruption of User data, confirmed or suspected; the clock starts when Comonad becomes aware of it.

| When | Do |
|---|---|
| within 1 h | open an issue labelled `defect` + `personal-data-breach`; contain: rotate per DEPLOYMENT §6, pull the kill switches (`SUMDOOR_CRONS_ENABLED=false`, the feature's flag), revoke keys and tokens |
| within 24 h | assess the data classes and the Users affected, and the likely risk to them |
| within 72 h of awareness | report to the ICO where the breach is likely to result in a risk to Users (UK GDPR Art 33) |
| without undue delay | email affected Users where the risk is high (Art 34), from the owner, outside the notification matrix |
| on the timeline T23's Salt Edge joint-controller confirmation sets (default 24 h) | notify Salt Edge about joint-processing data (connection identifiers, account data it passed); notify Plaid per its terms |
| always | record every breach on its issue, reported or not: facts, effects and remedial action (Art 33(5)) |

## §privacy-requests — data-subject requests (DZ-81)

- **Triage:** every message to `privacy@` (T23's mailbox) gets its received date and request type (access, rectification, erasure, restriction, objection, portability) recorded the day it arrives.
- **Deadline:** an answer within one month of receipt (UK GDPR Art 12(3)).
- **Identity:** proved by sign-in or an OTP to the Space's verified email; nothing else is asked for.
- **Joint-controller data:** a request about connection identifiers or account data Salt Edge passed is answered by Comonad as the single contact point and forwarded to Salt Edge within 5 working days.
- **Access and portability:** the Space export (`export.space`, B31).
- **Erasure:** through `profile_delete` — 7 days' grace, then the erasure saga, complete ≤ 30 days after the request; an alert fires, and a `defect` issue is opened, when an erasure is not complete 3 days after `erasure_due_at`.
