# R1 — GoCardless Bank Account Data: still open to new sign-ups? free tier alive?

**What:** This checks whether GoCardless Bank Account Data (BAD, formerly Nordigen) accepts new sign-ups in 2026, and whether its free plan (50 requisitions a month) is still on offer.
**Why:** D26 and ADR 0008 keep midday's GoCardless adapter as an env-gated EU/UK fallback for the Salt Edge Test-expiry window (B32). ADR 0008 D6, which implements D26, offers no connect path "until R1 confirms sign-ups and the free tier", and has B32/S5 record the verdict: keep it with a connect path, or delete it (decision-log DF-27).
**How:** I read GoCardless's own portal, identity-provider configuration, marketing pages, legal terms, developer docs and help centre live on 2026-10-08. An archived GoCardless page dates the removal of the pricing. Third-party reports are used only as labelled secondary evidence. An adversarial pass re-checked every claim the same day (see Verification).

## Answer

**No on both counts.** As of 8 October 2026:

- GoCardless's portal shows *"New signups for Bank Account Data are currently disabled."*
- The portal's Auth0 sign-up form is switched off (`showSignup: false`).
- The public product and pricing pages that offered "Free £/€0 — up to 50 connections per month" were taken down between 14 July and 2 August 2025. The product URL now redirects to a general open-banking page with no BAD plans, pricing or sign-up, and the pricing URL returns 404.
- The only remaining mention of a free plan is in the February 2025 Merchant Terms. Those terms bind existing accounts and refer to a "Free Service Plan description" that is no longer published.
- The API still runs for existing customers.
- No current GoCardless source offers a route in for a new company such as Comonad Limited, whether by sales, enterprise contract or waitlist. The only live pointer to sales is a stale December 2023 "legacy wind down" notice. Its sales link lands on a generic payments sales form with no BAD option.
- GoCardless has been "a Mollie company" since 1 September 2026. Neither company has said anything about BAD.

**What this decides for Nech:** the GoCardless fallback is not real. Under the condition ADR 0008 D6 sets for D26, the adapter should be **deleted**; git history keeps it. DF-27 ("GoCardless fallback verdict") closes as "deleted". During the Salt Edge Test window the fallback becomes CSV/manual import (D43), plus Plaid UK once a Custom contract exists (D47).

The one thing that could change this: the owner already holds a BAD portal account created before July 2025 (see Unresolved).

## Findings

1. **GoCardless's own portal says new sign-ups are disabled.** `bankaccountdata.gocardless.com/new-signups-disabled` returns HTTP 200 with the heading *"New signups for Bank Account Data are currently disabled."* (the HTML `<title>` is just "Bank Account Data"). The text says "Check out the Help Centre or get in touch with our support team". Its only links are "Visit Help Centre" and "Go to Login". It gives no sales contact and no waitlist. ([portal notice](https://bankaccountdata.gocardless.com/new-signups-disabled), accessed 2026-10-08)
2. **The sign-up form is switched off at the identity layer.** `/signup` redirects through `/login/auth0/?tab=signUp` to Auth0 (tenant `gocardless-live-production`, with `nordigen_login_mode=signUp`). The published Auth0 client configuration for the portal client sets the email/password connection (`custom-database`) to `"showSignup":false`. A Google OAuth connection is still listed. I did not test it, because that would create a third-party account without the owner's consent. ([Auth0 client config](https://auth0.gocardless.com/client/30l50SqMzsszNZuzElA3L3wBZhPdTTz9.js), accessed 2026-10-08)
3. **The product and pricing pages are gone.**
   - `gocardless.com/bank-account-data/` returns 301 to `/open-banking`. That page is titled "Leaders in Open Banking" and is mostly about Pay by Bank. One sentence says businesses can "access financial data like account information and transaction history" through GoCardless. It lists no BAD plans, pricing or sign-up, and its "Sign up" button goes to the payments product (`manage.gocardless.com/signup`).
   - `/bank-account-data/lending` and `/bank-account-data/business-finance` also return 301 to `/open-banking`.
   - `gocardless.com/bank-account-data/pricing` returns 404, as do the `en-gb` and `en-eu` versions of the product and pricing pages.
   - The Contact Sales page and its embedded form (name, company, email, phone, country, revenue, comments) do not mention Bank Account Data.
   - One stale page is still live: `/bank-account-data/announcement` ("Bank Account Data legacy wind down"). It says a product "was discontinued on the 18th of December 2023" and tells readers interested in BAD to see the BAD page (which now redirects to `/open-banking`) or "contact a member of our sales team" (`/contact-sales?interest=bankaccountdata`, which lands on the generic form above).

   ([gocardless.com/bank-account-data](https://gocardless.com/bank-account-data/), [/open-banking](https://gocardless.com/open-banking), [/contact-sales](https://gocardless.com/contact-sales/), [legacy wind-down notice](https://gocardless.com/bank-account-data/announcement), accessed 2026-10-08)
4. **The free tier was 50 a month and was withdrawn in July 2025.**
   - The last archived live copy of the product page, from 14 July 2025, lists three plans: **Free £/€0 per month, "Up to 50 connections per month"**; **Pay as you go £/€100 per month + £/€0.25 per connection**; and **Custom** ("Contact sales").
   - Its FAQ said: *"Create a free account on the Bank Account Data portal."*
   - Wayback captures show HTTP 200 up to 2025-07-14 and 301 from 2025-08-02 to 2026-09-14. The 2025-08-02 capture already redirects to `/open-banking/`. That brackets the removal to late July 2025.

   This is GoCardless's own page, but read through an archive. ([archived capture 20250714](https://web.archive.org/web/20250714091232/https://gocardless.com/bank-account-data/); [CDX index](https://web.archive.org/cdx/search/cdx?url=gocardless.com/bank-account-data/&from=2024), accessed 2026-10-08)
5. **The terms still describe a free plan, but only for existing accounts.** The current Merchant Terms are dated 25 February 2025 and are still linked from the legal page.
   - Clause 1.2 says part of the Services "might be available for free (the Free Service Plan)". Clause 3.4.1 sets its monthly quota at "a certain amount of Requisitions as defined in the Free Service Plan description". That description is no longer public.
   - Clause 3.5 says a paid upgrade means reaching out to GoCardless. It names no address.
   - Clause 6.2 names `bank-account-data-sales@gocardless.com`, but as the address for terminating the agreement or deleting the account, not as a sales route.

   None of this gives a new entrant a route in. ([legal page](https://gocardless.com/legal/bank-account-data/), [Merchant Terms PDF](https://assets.ctfassets.net/40w0m41bmydz/58HDfv5AwNqj39yHMmQyIr/375ce1cacabefe3eafb6c9dad19eed73/2025-02-25_Merchant_Terms_and_conditions_GoCardless_BAcD.pdf), accessed 2026-10-08)
6. **The service still runs for existing customers.**
   - `api/swagger.json` is served ("GoCardless Bank Account Data API", 2.0 (v2)).
   - `POST /api/v2/token/new/` with fake credentials returns 401 *"No active account found with the given credentials"*.
   - Help Centre articles were updated as recently as 2026-06-30 (extended-history edge cases) and 2026-07-31 (API rate limits).
   - The developer docs still tell readers to get a user secret from the portal. The "Create a sandbox account" link in the docs header goes to the payments sandbox (`manage-sandbox.gocardless.com`), not to BAD.

   ([API](https://bankaccountdata.gocardless.com/api/swagger.json), [rate-limits article](https://bankaccountdata.zendesk.com/hc/en-gb/articles/11529637772188-Bank-Account-Data-API-Rate-Limits), [docs overview](https://docs.gocardless.com/docs/bank-account-data), accessed 2026-10-08)
7. **The Help Centre is silent on the closure.** None of its 70 en-gb articles announces the closure, a new pricing scheme or an enterprise-only route. Searches for "pricing", "free plan" and "signup" turn up nothing relevant. The "Accounts for different environments" article (updated 2025-07-25) says support can create extra company accounts, but that is for existing customers. ([Help Centre](https://bankaccountdata.zendesk.com/hc/en-gb), [environments article](https://bankaccountdata.zendesk.com/hc/en-gb/articles/11530416697500-Accounts-for-different-environments), accessed 2026-10-08)
8. **GoCardless now belongs to Mollie.** Mollie announced on 1 September 2026 that it "has completed its acquisition of GoCardless". GoCardless's support article says that, for now, "nothing changes" for existing customers' products, pricing and contracts. Neither page mentions Bank Account Data. ([press release](https://gocardless.com/en-us/blog/mollie-and-gocardless-combine), [support article](https://support.gocardless.com/hc/en-gb/articles/24187025310620-Mollie-has-acquired-GoCardless), accessed 2026-10-08)
9. **Secondary evidence (not GoCardless sources):**
   - Actual Budget's docs say: *"From July 2025 onwards, GoCardless has stopped accepting new Bank Account Data accounts … if you are an existing user, your account should continue to work."* ([Actual docs](https://actualbudget.org/docs/advanced/bank-sync/gocardless/))
   - On 2025-09-25 a user in Invoice Ninja discussion #11305 reported that GoCardless support said the API *"will be only available to enterprise customers in the future"*. This is hearsay, and no primary source confirms it. ([discussion](https://github.com/invoiceninja/invoiceninja/discussions/11305))
   - On 2025-12-29 a user in adept/gocardless-to-csv#4 posted a screenshot of the same notice. ([issue](https://github.com/adept/gocardless-to-csv/issues/4))

   All accessed 2026-10-08.

## Implications for Nech

- **D26 / DZ-26** — amend to: "Salt Edge (UK/EU primary) + Plaid (US/CA + UK secondary); GoCardless **deleted** (R1: BAD closed to new sign-ups since July 2025); drop Teller + EnableBanking."
- **ADR 0008 D6** — replace "an env-gated GoCardless" with "GoCardless deleted", and record the R1 verdict as the `Note` that D6 already asks for. Record the re-entry trigger: GoCardless (now a Mollie company) reopens BAD sign-ups or launches a successor account-data product, or offers Comonad Limited a written BAD contract. Update the D6 "Rejected" line and the R1 · DF-27 row of the research table to match.
- **Glossary / Provider term** — `connections.provider` becomes `saltedge|plaid|manual|csv`. Drop `gocardless` from the enum and from the declarative SQL in the B07 schema.
- **B01 / B13 (provider interface v2)** — delete these from the fork. B01 already deletes Teller and EnableBanking under D6, so it is the natural place:
  - `packages/banking/src/providers/gocardless`
  - the GoCardless secrets in `packages/banking/src/env.ts`
  - `apps/dashboard/src/app/api/gocardless/reconnect`
  - `gocardless-connect.tsx`
  - the tRPC `banking.gocardlessAgreement` and `banking.gocardlessLink` procedures
  - the GoCardless institution normaliser

  Keep provider-agnostic helpers, such as the retry backoff and the PSD2 balance picker, only if Salt Edge uses them. Write no GoCardless conformance or snapshot tests (ADR 0008 D7 lists "GoCardless recorded payloads").
- **B32 / DF-27** — strike "GoCardless fallback verdict" (resolved: deleted). The Salt Edge Test-expiry fallback (plan "Salt Edge Test-status clock") becomes CSV/manual import (D43, B11), plus Plaid UK if the Custom contract (T9/R17, D47) has landed. The `test_status_expiring` notice should send users to CSV import.
- **DEPLOYMENT.md §5 and ADR 0005** — remove the `GOCARDLESS_SECRET_ID` / `GOCARDLESS_SECRET_KEY` row from the per-runtime secrets table, and `GOCARDLESS_*` from the forbidden-secret lists and the ADR 0005 provider-keys row.
- **R1 (#135)** — close it with this verdict. If an aggregator-level EU/UK fallback is still wanted, that is a new research question and is not evaluated here. Secondary sources name Enable Banking, which D26 currently drops.

## Unresolved

- **Legacy account (owner).** Does the owner already hold a BAD portal account from before July 2025, for example from earlier midday/Nordigen use? A login at `bankaccountdata.gocardless.com/login/` settles it. Existing accounts keep working, and their plan and quota are visible only inside the portal. Even if such an account exists, it would also need checking whether a personal or legacy company account may serve Comonad's users under the Merchant Terms (party identity, preamble and clauses 1.3–1.5).
- **Enterprise route (human).** Will GoCardless (now under Mollie) contract new BAD customers? No primary source says so. Only asking GoCardless would answer it, through the generic Contact Sales form or `bank-account-data-sales@gocardless.com`. It is not worth asking unless a third EU/UK aggregator is wanted.
- **Exact closure date.** The notice page's first-seen date was not captured. The Internet Archive's CDX API refused the lookup (429, then 403) during both the research and the verification pass. The marketing removal is bracketed to 14 July – 2 August 2025.
- **Google sign-up path.** Not tested, because that would create a third-party account without the owner's consent.

## Sources

- GoCardless BAD portal notice — https://bankaccountdata.gocardless.com/new-signups-disabled (2026-10-08)
- GoCardless Auth0 client config — https://auth0.gocardless.com/client/30l50SqMzsszNZuzElA3L3wBZhPdTTz9.js (2026-10-08)
- GoCardless product URL (now 301) — https://gocardless.com/bank-account-data/ → https://gocardless.com/open-banking (2026-10-08)
- GoCardless pricing URL (404) — https://gocardless.com/bank-account-data/pricing (2026-10-08)
- GoCardless legacy wind-down notice (stale, live) — https://gocardless.com/bank-account-data/announcement (2026-10-08)
- GoCardless Contact Sales and its embedded form — https://gocardless.com/contact-sales/ , https://get.gocardless.com/l/1118633/2026-05-27/skkyhm (2026-10-08)
- Archived BAD product page, 14 Jul 2025 — https://web.archive.org/web/20250714091232/https://gocardless.com/bank-account-data/ (2026-10-08)
- GoCardless legal: BAD terms — https://gocardless.com/legal/bank-account-data/ and Merchant Terms PDF dated 2025-02-25 (2026-10-08)
- GoCardless developer docs — https://docs.gocardless.com/docs/bank-account-data (2026-10-08)
- BAD API — https://bankaccountdata.gocardless.com/api/swagger.json, `/api/v2/token/new/` (2026-10-08)
- BAD Help Centre — https://bankaccountdata.zendesk.com/hc/en-gb (rate limits, environments, usage articles; article list via the Help Center API) (2026-10-08)
- Mollie completes GoCardless acquisition — https://gocardless.com/en-us/blog/mollie-and-gocardless-combine and https://support.gocardless.com/hc/en-gb/articles/24187025310620-Mollie-has-acquired-GoCardless (2026-10-08)
- Secondary: Actual Budget docs — https://actualbudget.org/docs/advanced/bank-sync/gocardless/ (2026-10-08)
- Secondary: Invoice Ninja discussion #11305 — https://github.com/invoiceninja/invoiceninja/discussions/11305 (2026-10-08)
- Secondary: adept/gocardless-to-csv#4 — https://github.com/adept/gocardless-to-csv/issues/4 (2026-10-08)

## Verification

**Date:** 2026-10-08. An adversarial pass re-opened every cited primary source with `curl` (status codes, redirect chains, raw HTML/JS/PDF text), the Wayback CDX index, the Zendesk Help Center API and the GitHub API. It also ran fresh web searches for anything showing that sign-ups had reopened.

| # | Claim | Verdict | Evidence re-checked |
|---|---|---|---|
| 1 | Portal says new sign-ups are disabled; only Help Centre and Login links | **Verified** (wording fix) | HTTP 200. The sentence is the page heading, not the HTML `<title>`. The page has no sales or waitlist link. |
| 2 | `/signup` goes to Auth0 `gocardless-live-production`; `showSignup:false` | **Verified** | Chain is 301 → 302 `/login/auth0/?tab=signUp` → Auth0 `authorize` with `nordigen_login_mode=signUp`. The client JS shows `custom-database` with `"showSignup":false`, plus `google-oauth2`. |
| 3 | Product URL 301s to a "Pay by Bank page"; pricing 404 | **Corrected** | 301 and 404 confirmed. `/open-banking` is a general open-banking overview that mentions account-data access in one sentence. It is not strictly a Pay by Bank page, though it has no BAD plans or sign-up. Two more BAD URLs also 301 there. |
| 4 | Free £/€0 up to 50/month, PAYG £/€100 + £/€0.25, Custom; removed 14 Jul – 2 Aug 2025 | **Verified** | The archived 20250714 page text matches. CDX shows 200 at 20250714 and 301 from 20250802. The 20250802 capture redirects to `/open-banking/`. |
| 5 | Merchant Terms 25 Feb 2025 define a Free Service Plan (1.2, 3.4); upgrade via contact (3.5); sales address in 6.2 | **Verified** (context added) | The PDF is still linked from the legal page and the clauses match. The 6.2 address is in the termination and account-deletion clause, not offered as a sales route. |
| 6 | API alive: swagger served; fake token → 401 "No active account found"; Help Centre updated July 2026 | **Verified** | swagger.json returns 200, v2.0. The token call returns 401 with the exact message. The latest articles were updated 2026-07-31 and 2026-06-30. |
| 7 | Actual Budget: no new accounts from July 2025; existing users continue | **Verified** | The wording quoted matches the live page. |
| 8 | Invoice Ninja hearsay: "only available to enterprise customers in the future" | **Verified** (as hearsay) | Discussion #11305 was opened on 2025-09-25 with that quote. There is still no primary confirmation. |
| A | Answer: "No GoCardless source offers a route in … whether by sales" | **Corrected** | A stale but live page (`/bank-account-data/announcement`, December 2023 legacy wind-down) still tells BAD-interested readers to "contact a member of our sales team". The link goes to a generic payments sales form with no BAD option. Reworded to "no *current* source". This does not change the verdict. |

**Totals:** 9 items checked. 7 verified, 2 corrected, 0 refuted.

**What changed in this file:**
- The Answer and Finding 3 now describe `/open-banking` accurately and mention the stale wind-down page.
- Finding 1 now says "heading", not "title".
- Finding 5 gives the context of clause 6.2.
- New Finding 8 records Mollie's acquisition of GoCardless, completed on 1 September 2026, which the research had missed. It does not change the verdict but belongs in the re-entry trigger.
- The decision condition is now attributed to ADR 0008 D6 and DF-27, which is where the keep-or-delete rule is written, rather than to "D26's own condition".
- The Implications now point the deletion at B01 (where D6 already deletes Teller and EnableBanking). They also add the ADR 0005 and DEPLOYMENT.md secret-list clean-up and the D7 snapshot-fixture clean-up.
- The Unresolved items now name the generic sales form and record that the Wayback lookup was refused again.

**Verdict unchanged:** BAD is closed to new sign-ups and its free tier is gone, so the GoCardless adapter should be deleted.
