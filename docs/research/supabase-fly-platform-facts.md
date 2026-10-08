# R8 — Supabase passkeys-as-MFA, branching env injection, Fly IPv6 reach, Fly lhr pricing, pool sizing

**What:** this note checks five platform facts that B04 (deploy spine), B34 (launch readiness) and DEPLOYMENT §1 depend on. All sources were read on 2026-10-08. **Why:** the plan (D12, D13, D17, D40) took these on assumption. A wrong guess would mean an unbudgeted add-on, database URLs leaking onto Vercel, or a Micro database that runs out of connections. **How:** I read the official docs, Supabase's own source code (auth, cli, supabase-js, Studio), the Management API spec, the Fly docs source and the Trigger.dev docs. Anything that comes from a secondary source is labelled as such.

## Answer

1. **Passkeys as MFA are not generally available, and no GA timeline has been published.** Passkey *sign-in* (first factor) has been in beta since 28 May 2026 and still needs an experimental client flag. A passkey sign-in gives only `aal1`. The Auth server does have a `webauthn` MFA factor, switched off by default. It is not in the MFA guide, its client API is marked `@experimental`, and the hosted Management API treats it as a **separate billable add-on whose price is not published**. Decision: keep D13 as it is. Passkeys stay behind a flag as a first factor only (B34), `aal2` comes from TOTP (free), and the WebAuthn MFA factor is not planned for launch.
2. **Yes, Nech can avoid having Supabase put environment variables on Vercel.** Branching only needs the Supabase GitHub integration. Whenever the Vercel integration syncs to a Vercel environment, it pushes the whole fixed set of variables, including `POSTGRES_URL`, the Postgres password, the service-role key and the JWT secret. You can choose only the target environments (Production, Preview, Development) and a public prefix, not individual variables. With Branching on, it also syncs each preview branch's credentials to Vercel Preview. Not connecting it, as T7 already says, is the only way to keep "no DB URLs on Vercel" true. In CI, `preview.yml` fetches each branch's credentials and passes only the public URL and the publishable key to `vercel build`. It must write the `branches get -o env` output to a temporary file, not append it to `$GITHUB_ENV` as Supabase's example does, because that output also carries `POSTGRES_URL*`, the JWT secret and any service-role or secret keys. The website and docs projects get no Supabase variables at all.
3. **Yes, according to the docs, Fly `lhr` machines can reach Supabase's direct endpoint over IPv6 without the IPv4 add-on.** Fly machines send public traffic out over IPv6. Supabase serves the direct connection over IPv6 on every plan unless the IPv4 add-on is on, and names Fly.io VMs as an example of a direct-connection client. The add-on ($4/mo) is not needed. I have not tested this live, so B04 must add a smoke check.
4. **Fly `lhr` costs 1.134615385 times the `iad`/`ewr` base price, about 13.5% more.** A shared-cpu-1x 1 GB machine costs $7.60 per 30 days, against $6.70 in `iad`.
5. **API pool 8 plus Trigger concurrency 10 is 18 database connections. That is 30% of a Micro database's `max_connections` (60), so it fits.** Supabase's 40%/80% guidance applies to the Supavisor pool size, not to total connections. Supabase's own services also use connections. Storage can use up to the pool size (15), Realtime up to 5 and a CI migration 2. That brings the known worst case to about 40, which leaves about 20 for reserved admin connections, Auth and PostgREST. Their Micro sizes are shown only in the dashboard. Two changes are needed. First, the Fly API should connect directly over IPv6, not through the session pooler: the pooler caps each role at about 15 connections, so two machines × 8 would queue. Second, cap Trigger with one shared named concurrency limit. The per-queue limit does not bound the environment, which on Hobby is 50 production runs with 2× burst. Leave the Supavisor pool size at its default.

## Findings

1. Passkeys beta announced 28 May 2026. The docs say "Passkey support is experimental. The API may change without notice." They require supabase-js ≥ 2.105.0 with `auth: { experimental: { passkey: true } }`, allow up to 5 RP origins, and say that changing the RP ID breaks every existing passkey ([changelog](https://supabase.com/changelog/46458-passkeys-for-supabase-auth-beta), [docs](https://supabase.com/docs/guides/auth/passkeys), 2026-10-08). The June update says "Available to all projects in beta today" ([changelog](https://supabase.com/changelog/46689-developer-update-june-2026), 2026-10-08). None of these pages mentions MFA, AAL or GA.
2. In the source code, passkey login issues tokens under the `passkey` method, and `IsAAL2Claim()` counts only TOTP, phone, `mfa/webauthn` and `mfa/recovery_code`. A passkey login is therefore **`aal1`** ([amr.go](https://github.com/supabase/auth/blob/master/internal/models/amr.go), [passkey_authentication.go](https://github.com/supabase/auth/blob/master/internal/api/passkey_authentication.go), 2026-10-08).
3. The server has had a WebAuthn MFA factor since October 2024 (commit "feat: add MFA for WebAuthn (#1775)"). `MFA.WebAuthn` enroll and verify are off by default ([configuration.go](https://github.com/supabase/auth/blob/master/internal/conf/configuration.go)). The CLI template has a commented-out `[auth.mfa.web_authn]` section ([config.toml](https://github.com/supabase/cli/blob/develop/apps/cli-go/pkg/config/templates/config.toml)). In supabase-js, `auth.mfa.webauthn` is marked `@experimental` ([webauthn.ts](https://github.com/supabase/supabase-js/blob/master/packages/core/auth-js/src/lib/webauthn.ts)). The MFA guide lists only TOTP and Phone ([docs](https://supabase.com/docs/guides/auth/auth-mfa)). All read 2026-10-08.
4. The Management API exposes the switches `mfa_web_authn_enroll_enabled` and `mfa_web_authn_verify_enabled`, plus an add-on type `auth_mfa_web_authn` (variant `auth_mfa_web_authn_default`) next to `auth_mfa_phone` ([OpenAPI](https://api.supabase.com/api/v1-json), 2026-10-08). Public pricing lists only "Advanced MFA – Phone" at $75/mo for the first project and $10 for each additional one ([pricing.ts](https://github.com/supabase/supabase/blob/master/packages/shared-data/pricing.ts), [usage doc](https://supabase.com/docs/guides/platform/manage-your-usage/advanced-mfa-phone), 2026-10-08). **The price of the WebAuthn add-on is not published.**
5. Branching uses the GitHub integration, and Supabase documents a CI step `supabase --experimental branches get "$GITHUB_HEAD_REF" -o env` ([working with branches](https://supabase.com/docs/guides/deployment/branching/working-with-branches)). That step outputs `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`, `SUPABASE_URL`, `SUPABASE_JWT_SECRET` and one `SUPABASE_<NAME>_KEY` for each API key ([branches.format.ts](https://github.com/supabase/cli/blob/develop/apps/cli/src/commands/branches/branches.format.ts)). The default publishable key comes out as `SUPABASE_PUBLISHABLE_KEY`. Every other key, secret keys included, is named after its key name ([api-keys.format.ts](https://github.com/supabase/cli/blob/develop/apps/cli/src/command-internal/api-keys.format.ts)). Both read 2026-10-08.
6. The Vercel integration syncs a fixed set of variables, including `POSTGRES_URL`, `POSTGRES_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_JWT_SECRET` ([Studio constants](https://github.com/supabase/supabase/blob/master/apps/studio/components/interfaces/Integrations/Vercel/Integrations-Vercel.constants.ts)). The only settings are which environments to sync to and a public prefix. With Branching on, it "syncs those credentials to your Vercel Preview deployments" ([connection form](https://github.com/supabase/supabase/blob/master/apps/studio/components/interfaces/Settings/Integrations/VercelIntegration/VercelIntegrationConnectionForm.tsx), [docs](https://supabase.com/docs/guides/deployment/branching/integrations)). The Marketplace variant does not support custom domains ([docs](https://supabase.com/docs/guides/integrations/vercel-marketplace)). All read 2026-10-08.
7. With Vercel's CLI, `vercel build` followed by `deploy --prebuilt` builds with the CI environment, and `--build-env`/`--env` set values for a single deployment. With `--prebuilt`, system environment variables are missing at build time ([deploy](https://vercel.com/docs/cli/deploy), [build](https://vercel.com/docs/cli/build), 2026-10-08). `--build-env` only affects a build that Vercel runs, so it does nothing for a `--prebuilt` deploy. For a prebuilt deploy, the values must already be in the CI step's environment when `vercel build` runs.
8. Fly docs: "Fly Machines have IPv6 addresses from which they make requests to the wider internet without going through the Fly Proxy" ([services](https://docs.fly.io/networking/services)). "Machines often egress over IPv6 when the destination has an AAAA record… IPv4 traffic is NAT'd" ([egress IPs](https://docs.fly.io/networking/egress-ips)). Both read 2026-10-08.
9. Supabase docs: the direct connection is IPv6 on every plan, and so is the dedicated pooler, which only paid plans have. The IPv4 add-on switches both to IPv4. The shared pooler is IPv4-only. "Fly.io VMs" are named as a direct-connection example ([connect](https://supabase.com/docs/guides/database/connecting-to-postgres)). The IPv4 add-on "is not dual-stack", costs $4/mo and is outside the spend cap ([IPv4](https://supabase.com/docs/guides/platform/ipv4-address), [usage](https://supabase.com/docs/guides/platform/manage-your-usage/ipv4)). All read 2026-10-08.
10. *Secondary evidence:* on 6 May 2026 machines in `fra` temporarily lost public IPv6 egress. Fly staff said it was "a temporary issue with one of our providers" and advised recreating the machines ([community](https://community.fly.io/t/ipv6-outbound-from-fra-to-public-aaaa-hosts-100-timeout-no-v6-default-route/27812), 2026-10-08).
11. The Fly pricing page source (`RegionPricingSelector`) gives `lhr` a markup of **1.134615385**. From the page's own constants, `lhr` prices per 30 days are: shared-1x 256 MB $2.49, 512 MB $4.19, 1 GB $7.60, 2 GB $14.41; shared-2x 2 GB $15.20; perf-1x 2 GB $37.44; extra RAM $6.81/GB. Egress in Europe is $0.02/GB ([pricing](https://docs.fly.io/about/pricing.md), 2026-10-08).
12. Micro compute allows 60 database connections and 200 pooler clients ([compute](https://supabase.com/docs/guides/platform/compute-and-disk)). Supavisor's "pool size" applies to each user+database+mode combination. Storage uses Supavisor as its own combination. The guidance is to keep the pool under 40% of connections if PostgREST is used heavily, and under 80% otherwise ([Supavisor FAQ](https://supabase.com/docs/guides/troubleshooting/supavisor-faq-YyP5tI), [management](https://supabase.com/docs/guides/database/connection-management)). On Micro, Realtime holds 1 connection for Broadcast-from-DB, 2 for authorisation and 2 temporary ones for migrations ([Realtime](https://supabase.com/docs/guides/realtime/concepts)). All read 2026-10-08.
13. A default pool size of 15 for Micro appears in the [Supavisor 1.0 blog](https://supabase.com/blog/supavisor-postgres-connection-pooler) (13 December 2023) and in the open docs PR [#50521](https://github.com/supabase/supabase/pull/50521). It is not in the published docs. The open PR [#50932](https://github.com/supabase/supabase/pull/50932) says Auth, PostgREST and Realtime each hold their own pools, without giving Micro numbers. All read 2026-10-08.
14. In Trigger.dev, `queue.concurrencyLimit` is deprecated in favour of `concurrency`. A named `concurrencyLimit({ name, total })` is shared across tasks. Without one, runs are bounded only by the environment limit: Hobby allows 50 production runs and Pro 200+ ([limits](https://trigger.dev/docs/limits)). The 2.0× default burst factor is stated on the queues page, not the limits page ([queues](https://trigger.dev/docs/queue-concurrency)). Both read 2026-10-08.

## Implications for Nech

- **DEPLOYMENT §1:**
  - Sizing row: Fly `lhr` shared-cpu-1x 1 GB at $7.60 per 30 days, multiplier 1.1346.
  - Connection-budget table for Micro (60):
    - API: direct, role `nech_api`, `max: 8`, one machine.
    - Trigger: shared pooler in transaction mode (:6543, IPv4), role `nech_jobs`, `prepare:false`, `max: 1`, at most 10.
    - CI migrate: session pooler, 1–2.
    - Realtime: 3–5.
    - Storage: up to the pool size.
    - Auth and PostgREST: per the dashboard.
  - Leave the Supavisor pool size at its default.
  - Headroom: the known worst case is about 40 of 60. Read the dashboard's connection chart for the Auth, PostgREST and reserved connections before adding a second API machine.
- **B04:**
  - Change "pool 8 over session pooler" (plan §328) to a **direct IPv6** URL.
  - Keep the session-pooler URL as a reconnect fallback secret.
  - Add a deploy probe: `select 1` over IPv6 from `lhr`, plus an assertion that the IPv4 add-on is off.
  - Replace `queue.concurrencyLimit ≤ 10` (plan §319) with `concurrencyLimit({ name: "db", total: 10 })` on every task that touches the database.
  - Add `max` per machine to the scale-out runbook: drop to 5 per machine, or move to Small (90), before running more than one API machine.
- **`preview.yml` (D40):** run `branches get -o env` into a temporary file, not into `$GITHUB_ENV`. Keep only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, mask them, and export them as `NEXT_PUBLIC_*` in the step that runs `vercel build`. Never forward `POSTGRES_*`, the JWT secret or any other `SUPABASE_*_KEY`. The env-inventory gate should fail if `vercel env ls` on any of the three projects lists `POSTGRES_*`, `*_SECRET*` or `SERVICE_ROLE*`.
- **T6/T7:** confirm that the Supabase Vercel integration is not connected and that the Supabase org is **not** created through the Vercel Marketplace (`auth.nech.ai` would not work there).
- **B34 / ADR (auth):**
  - Passkeys are a first factor behind a flag. Pin supabase-js ≥ 2.105.
  - Set RP ID `nech.ai` once and never change it.
  - Enforce `aal2` with TOTP.
  - Recheck WebAuthn MFA status and price at B34 kickoff, and add a D17 budget line only if it is adopted.

## Unresolved

- The monthly price of the `auth_mfa_web_authn` add-on, and whether turning on `mfa_web_authn_*` starts billing. This needs account access to `GET /v1/projects/{ref}/billing/addons`.
- A live IPv6 connection test from a Fly `lhr` machine to the Nech project. This needs the project and app (B04 S1).
- The hosted Auth "Maximum connections", PostgREST pool and actual Supavisor pool size on Micro. These are shown only in the dashboard.
- Whether Trigger.dev cloud can send traffic over IPv6. This is not documented, so the plan assumes IPv4 and uses the pooler.
- GA timelines for passkeys and WebAuthn MFA. None has been published; ask Supabase support.

## Sources

- https://supabase.com/changelog/46458-passkeys-for-supabase-auth-beta
- https://supabase.com/changelog/46689-developer-update-june-2026
- https://supabase.com/docs/guides/auth/passkeys
- https://supabase.com/docs/guides/auth/auth-mfa
- https://github.com/supabase/auth (internal/models/amr.go, factor.go, sessions.go; internal/conf/configuration.go; internal/api/passkey_authentication.go)
- https://github.com/supabase/cli (apps/cli-go/pkg/config/templates/config.toml; apps/cli/src/commands/branches/branches.format.ts; apps/cli/src/command-internal/api-keys.format.ts)
- https://github.com/supabase/supabase-js (packages/core/auth-js/src/lib/webauthn.ts)
- https://api.supabase.com/api/v1-json
- https://github.com/supabase/supabase (packages/shared-data/pricing.ts; Studio Vercel integration files; PRs #50521, #50932)
- https://supabase.com/docs/guides/platform/manage-your-usage/advanced-mfa-phone
- https://supabase.com/docs/guides/deployment/branching/integrations
- https://supabase.com/docs/guides/deployment/branching/working-with-branches
- https://supabase.com/docs/guides/integrations/vercel-marketplace
- https://vercel.com/docs/cli/deploy · https://vercel.com/docs/cli/build
- https://docs.fly.io/networking/services · https://docs.fly.io/networking/egress-ips
- https://docs.fly.io/about/pricing.md
- https://community.fly.io/t/ipv6-outbound-from-fra-to-public-aaaa-hosts-100-timeout-no-v6-default-route/27812 (secondary)
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/guides/platform/ipv4-address · https://supabase.com/docs/guides/platform/manage-your-usage/ipv4
- https://supabase.com/docs/guides/platform/compute-and-disk
- https://supabase.com/docs/guides/database/connection-management
- https://supabase.com/docs/guides/troubleshooting/supavisor-faq-YyP5tI
- https://supabase.com/docs/guides/realtime/concepts
- https://supabase.com/blog/supavisor-postgres-connection-pooler
- https://trigger.dev/docs/queue-concurrency · https://trigger.dev/docs/limits

## Verification

**Date:** 2026-10-08. An adversarial re-check by a second agent, which opened each cited primary source itself. It read the raw source files for Supabase auth, CLI, supabase-js and Studio, the Management API OpenAPI JSON and the Fly pricing MDX source. It also re-ran the Fly price formula.

**Result:** 14 key claims verified, 0 refuted. Two answer-level statements were corrected (see "What changed").

| # | Claim | Verdict | Evidence checked |
|---|---|---|---|
| 1 | Passkeys beta since 2026-05-28; supabase-js ≥ 2.105.0 with `experimental: { passkey: true }`; docs do not mention MFA, AAL or GA | Verified | Changelog dated 2026-05-28 says "beta" and "experimental and requires an explicit opt-in". The docs page says "Passkey support is experimental", and has no MFA, AAL or GA text. |
| 2 | Passkey login gives `aal1` | Verified | `passkey_authentication.go` issues tokens with `models.PasskeyLogin` (`"passkey"`). `IsAAL2Claim()` matches only TOTP, `mfa/phone`, `mfa/webauthn` and `mfa/recovery_code`. `Session.CalculateAALAndAMR` raises the level to AAL2 only through `IsAAL2Claim()`. |
| 3 | WebAuthn MFA factor since Oct 2024, off by default, missing from the MFA guide, `@experimental` in supabase-js | Verified | Commit "feat: add MFA for WebAuthn (#1775)" is dated 2024-10-11. `MFAFactorTypeConfiguration` defaults to enroll `false` and verify `false`. The MFA guide names only App Authenticator (TOTP) and phone. `webauthn.ts` has `@experimental` on the class and on its methods. |
| 4 | Management API exposes `mfa_web_authn_*` and add-on `auth_mfa_web_authn`; price not published | Verified | OpenAPI: `AuthConfigResponse`/`UpdateAuthConfigBody` have `mfa_web_authn_enroll_enabled`. The `addon_type` enum includes `auth_mfa_web_authn` with variant `auth_mfa_web_authn_default`. `pricing.ts` lists only `auth.advancedMFAPhone` at $75 + $10. No `manage-your-usage` page exists for WebAuthn (both probe URLs return 404). |
| 5 | Vercel integration syncs a fixed variable set; only targets and a prefix can be set; Branching syncs preview credentials | Verified | `Integrations-Vercel.constants.ts` lists 13 keys, including `POSTGRES_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_JWT_SECRET`. The connection form has only Production, Preview and Development toggles and `publicEnvVarPrefix`. Its copy says Branching "syncs those credentials to your Vercel Preview deployments". |
| 6 | Branching runs through the GitHub integration; CI uses `branches get -o env` | Verified | The GitHub integration doc says "Supabase Branching uses the Supabase GitHub integration". The working-with-branches doc has `supabase --experimental branches get "$GITHUB_HEAD_REF" -o env >> $GITHUB_ENV`. |
| 7 | Fly machines egress over IPv6 | Verified | Fly services doc: "Fly Machines have IPv6 addresses from which they make requests to the wider internet without going through the Fly Proxy". The egress doc says the same about AAAA records. |
| 8 | Supabase direct connection is IPv6, Fly.io VMs named; IPv4 add-on $4/mo, not dual-stack, outside spend cap | Verified (wording refined) | "Direct connections are on IPv6, or on IPv4 if the project has the IPv4 add-on." This holds on every plan, not only paid ones. "Examples include AWS EC2 machines, Fly.io VMs". "$0.0055 per hour ($4 per month)". "IPv4 Hours are **not** covered by the Spend Cap". |
| 9 | `lhr` markup 1.134615385; shared-cpu-1x 1 GB $7.60 (`iad` $6.70) | Verified | The `RegionPricingSelector` constants give `lhr` a markup of 1.134615385. Recomputed per 30 days: $2.49, $4.19, $7.60 and $14.41 for the four shared-1x sizes; shared-2x 2 GB $15.20; perf-1x 2 GB $37.44; RAM $6.81 per GB. The same formula gives `fra` $7.73, which matches the page's own example. |
| 10 | Micro: 60 connections, 200 pooler clients; pool size per user+db+mode; Storage is its own combination | Verified | compute-and-disk table: Micro row is 5 \| 5 \| 60 \| 200. The Supavisor FAQ wording matches the claim. |
| 11 | Micro default pool size 15 (secondary) | Verified (medium) | The Supavisor blog (2023-12-13) table gives Micro `default_pool_size` 15. PR #50521 is open and unmerged and adds the same value. The published docs still give no number. |
| 12 | Realtime on Micro: 1 for Broadcast, 2 for authorisation, 2 temporary for migrations | Verified | The Realtime concepts table gives Micro 1 and 2. The two migration connections apply to every compute size. |
| 13 | Trigger.dev: `queue.concurrencyLimit` deprecated; without a named limit only the environment bounds runs (Hobby 50, 2× burst) | Verified | queue-concurrency doc: "deprecated in favor of `concurrency`", `concurrencyLimit({ name, total })`, "limited only by the overall concurrency limits of your environment", "default burst factor of 2.0x". The limits doc gives Hobby production 50. |
| 14 | `fra` IPv6 egress incident 2026-05-06 (secondary) | Verified | The community thread was posted 2026-05-06. Staff reply: "a temporary issue with one of our providers". |

**What changed:**

- **Answer 5 was corrected.** It had said 18 of 60 is "within Supabase's 80% guidance". That guidance (40% if PostgREST is used heavily, otherwise 80%) is about the Supavisor pool size, not total connections. The answer now gives the known worst case of about 40 of 60: API 8, Trigger 10, Storage up to 15, Realtime up to 5 and CI 2. That leaves about 20 for reserved, Auth and PostgREST connections. DEPLOYMENT §1 gets a check of those numbers in the dashboard before scaling out. The conclusion is unchanged: it fits, and connecting the API directly over IPv6 is still right.
- **Answer 2 was corrected and tightened.** "Always pushes" now reads "whenever it syncs to a Vercel environment, it pushes the whole fixed set". The integration does have per-environment toggles, but not per-variable ones. Also, Supabase's own CI example appends `branches get -o env` to `$GITHUB_ENV`. That would expose `POSTGRES_URL*`, the JWT secret and every `SUPABASE_<NAME>_KEY`, secret keys included, to later steps, `vercel build` among them. Answer 2, Finding 5 and the `preview.yml` implication now say to write that output to a temporary file and keep only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.
- **Smaller fixes.** Supabase's direct connection is IPv6 "on every plan", not "on Pro" (Answer 3 and Finding 9). `--build-env` does nothing for `--prebuilt` deploys (Finding 7). The burst factor is cited from the queues page (Finding 14).
- **Not changed.** Every decision stands: D13/B34 (passkeys as a first factor behind a flag, TOTP for `aal2`), T7 (no Vercel integration), the direct IPv6 connection from `lhr` with a B04 smoke test, the $7.60 `lhr` sizing, and the named Trigger concurrency limit of 10.
