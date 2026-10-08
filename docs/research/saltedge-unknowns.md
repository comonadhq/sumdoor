# R2 — Salt Edge commercial and technical unknowns

**What:** a one-page fact sheet covering the eleven Salt Edge unknowns listed in #136.
**Why:** these facts settle the B16 transform details, I4b tier 1.5, B28 geo precedence, G6 and B32.
**How:** I checked each fact against Salt Edge's docs, Swagger, legal terms and public coverage endpoint, plus EU/UK regulator texts. Everything was read on 2026-10-08. Prior research was treated as leads only, and two of its quota claims were wrong (finding 7).

## Answer

| Unknown | Answer |
|---|---|
| Partner fees / per-end-user price | **Not published.** Fees sit in a signed Service Provision Agreement (SPA), which Live status requires. |
| Invitation lead time | **Not published.** Invitations are at Salt Edge's "sole discretion". |
| Test grant / renewal | 2 business days to grant. Test lasts 90 days, then **auto-reverts to Pending** without a written extension. |
| Enrichment bundling | Categorisation is a Connect flag; Merchant-ID is gated per account; Financial Insights is quoted separately. Pricing is not public. |
| EU 180-day consents | The law allows 180 days. The real cap is each provider's `max_consent_days` (null = no limit). |
| Amount sign | Undefined in v6. Every signed sample shows outflows **negative**. Verify. |
| `extra` lat/lon | **Never.** Only merchant `address.coordinates`, when a point of sale (POS) is matched. |
| `extra.id` fill rate | No public data. The field is optional and declared per provider. |
| `fetch_from_date` honoured | Capped by `max_fetch_interval` (**default 60 days**). Clamp-or-reject is undocumented. |
| Categorisation quota in Test | **1,000 tx/day** (v5/Partners-v1). v6 gives no number. The plan's "10k/mo" is the Dashboard upload tool. |
| KYC / retention | Verified email mandatory; KYC fields optional. Retention depends on the end-user model (findings 9–11). |

**What this decides for Nech:** the D49 KYC requirement is loosened, D25/D47 may need FCA agent registration (≤2 months), and the D50/G11 go-live gate becomes "SPA signed before Test day 90". Changes to B16, I4b, B28 and plan line 97 are listed under Implications.

## Findings

1. **Statuses.** Pending allows fake or sandbox providers only. The v6 docs cap Pending at 10 fake connections, but Partner ToU §4.1 allows up to 100 simulated connections. Pending→Test is processed "within two business days". Test allows ≤100 connections and is "valid for 90 days". Salt Edge recommends submitting for Live review ≥7 days before release. ([v6 docs §Statuses](https://docs.saltedge.com/v6/), 2026-10-08. That section is worded for Clients; Partner ToU §4.2 repeats the 90 days and 100 connections for Partners.)
2. **Renewal, commerce and pricing.**
   - Test "will be automatically switched to Pending Account unless the Company has expressly agreed in writing… to extend".
   - Live needs a written SPA covering "fees and payment terms". Pending and Test use is "non-commercial".
   - Invitations are at the Company's "sole discretion".
   - Sources: [Partner ToU §2.1, 4.2–4.3, rev. 14 Jan 2021](https://www.saltedge.com/legal/partner_terms_of_use) and [General ToS §9.3–9.4, rev. 14 Sep 2023](https://www.saltedge.com/legal/terms_of_service) (2026-10-08).
   - No price page exists on saltedge.com. Partners-v1 says the Live review "usually takes two business days" ([Partners v1](https://docs.saltedge.com/partners/v1/)).
   - *Secondary, anecdotal and stale. Do not use for budgeting:* "100 live connections free, then $500/mo". The only checkable source is a 2019 user post ([firefly-iii #2036](https://github.com/firefly-iii/firefly-iii/issues/2036)) that quotes the old Spectre API site and adds the price as "apparently". It is not a Partner Program price. The [F6S](https://www.f6s.com/software/salt-edge) page sits behind a bot wall and could not be checked. `saltedge.com/pricing` returns 404.
3. **Enrichment.**
   - Connect `categorization` defaults to `none`.
   - `POST /merchants` can return `ActionNotAllowed` ("no access to the required route").
   - Merchant-ID covers the UK and most of the EU, but not the US or CA.
   - Financial Insights is "an additional service… receive a quote".
   - Sources: [v6 API reference](https://docs.saltedge.com/v6/api_reference) and [v6 docs §Data Enrichment](https://docs.saltedge.com/v6/) (2026-10-08).
4. **180 days.**
   - The EBA moved SCA renewal "from every 90 days to every 180 days" and made the exemption mandatory for AISPs ([EBA, 5 Apr 2022](https://www.eba.europa.eu/publications-and-media/press-releases/eba-publishes-final-report-amendment-its-technical-standards)). Banks went live on 25 Jul 2023 ([UniCredit](https://developer.unicredit.eu/newsroom/291-implementation-according-to-eu-reg-2022-2360-go-live-on-25-07-2023)).
   - Salt Edge claims "up to 180 days" for EU users ([blog, 2024](https://blog.saltedge.com/salt-edge-gateway-api-ais-update-version-6/)).
   - The provider cap is `max_consent_days` ([v6 API reference](https://docs.saltedge.com/v6/api_reference)). `period_days` "must not be higher than the provider's max_consent_days" ([Partners v1](https://docs.saltedge.com/partners/v1/)).
   - The public `/backend/v1/providers` omits it; `GET /providers?include_ais_fields=true` returns it, with no `ClientPending` error listed. (2026-10-08)
5. **Amount sign.**
   - The v6 docs say only "Transaction's amount", and the v6 sample is `+100`, which carries no direction.
   - The v5 sample is `-200.0` "Money spent on company advertising", with `original_amount -3974.6` ([v5 docs](https://docs.saltedge.com/account_information/v5/)).
   - The v6 Financial Insights expense samples are negative.
   - In the demo CSV, a debit lowers the balance ([template](https://docs.saltedge.com/v6/files/demo_csv_sample_template.csv)). (2026-10-08)
6. **Geo and `extra.id`.**
   - `TransactionExtra` has 40 fields and no lat/lon, location or coordinates ([swagger-v6.json](https://docs.saltedge.com/assets/swagger-v6.json)).
   - `id` is "the transaction's identifier on the Provider's end". "The Provider may or may not opt to send" extras, and providers declare support in `supported_transaction_extra_fields`.
   - Merchant coordinates are returned only "if a corresponding Point of Sale… is available". The sample merchants carry only `country_code` ([v6 API reference](https://docs.saltedge.com/v6/api_reference)). (2026-10-08)
7. **History and quota.**
   - `max_fetch_interval` is the "maximum number of days for which a Provider can return transaction data… Default value: 60" ([v6 API reference](https://docs.saltedge.com/v6/api_reference)). v5 rejected out-of-range dates with `InvalidFromDate`; v6 is silent.
   - "One partner can categorize at most 1000 transactions per day… only to partners in Test or Pending status" ([Partners v1](https://docs.saltedge.com/partners/v1/); same in [v5](https://docs.saltedge.com/account_information/v5/)).
   - The "10.000 transactions per month" figure is **Dashboard Categorization** file upload ([v6 docs](https://docs.saltedge.com/v6/)). (2026-10-08)
   - *Secondary:* the EU Art 10a exemption covers only transactions "executed in the last 90 days" ([PayTechLaw](https://paytechlaw.com/en/?p=21646)). Deeper history probably needs a user-present SCA.
8. **Licences.**
   - UK: Salt Edge Limited (FCA AISP 822499).
   - EU: Czech AISPs Spendee a.s. or BudgetBakers s.r.o. ([Partner ToU §1.3](https://www.saltedge.com/legal/partner_terms_of_use)). The 2025 end-user terms make Salt Edge Limited the contracting party for EU accounts. The AIS itself runs on a licensed "Gateway Partner", with Salt Edge as its technical service provider. The text does not name the Gateway Partner, but its "details… here" link goes to spendee.com/about, i.e. Spendee a.s. ([Dashboard ToS, rev. 1 Apr 2025](https://www.saltedge.com/dashboard/terms_of_service)). (2026-10-08)
9. **KYC.**
   - Partner `POST /customers` takes `email` (mandatory) plus an optional `kyc` object: `full_name, date_of_birth, citizenship_code, gender, place_of_birth, residence_address, type_of_account`.
   - The user's email must be "verified before creating a Customer" ([v6 API reference](https://docs.saltedge.com/v6/api_reference); [v6 docs](https://docs.saltedge.com/v6/)).
   - The Dashboard ToS §6.1 lists the KYC data Salt Edge may need and requires a PEP declaration. (2026-10-08)
10. **Delegated UK model (6 Oct 2023).**
    - The app provider "has partnered with Salt Edge as its agent… and has been accordingly registered by the FCA".
    - Salt Edge and the app provider are joint controllers. The app provider handles data-subject requests (Arts 15–22) and Art 34 breach notices.
    - Connections are deleted after 9 months with no refresh. Logs are kept 5 years and backups 1 month.
    - Sources: [terms](https://www.saltedge.com/legal/delegated_ais_uk_terms) and [privacy notice](https://www.saltedge.com/legal/delegated_ais_uk_privacy_policy).
    - Under the Payment Services Regulations 2017, the FCA must decide an agent application within two months of receiving it complete ([PSRs 2017 reg 34](https://www.legislation.gov.uk/uksi/2017/752/regulation/34)). (2026-10-08)
11. **Dashboard model (1 Apr 2025) and Partner duties.**
    - Connection data is deleted after 180 days with no refresh. KYC/AML records are kept for ≥5 years ([Dashboard Privacy §10](https://www.saltedge.com/dashboard/privacy_policy)).
    - The Partner is an independent controller and must "notify the Company immediately" of consent withdrawals ([Partner ToU §3.6, §6.3](https://www.saltedge.com/legal/partner_terms_of_use)).
    - The Live checklist requires sending Remove when a user is deleted.
    - Partners have been able to revoke consent since 3 Apr 2026 ([changelog](https://docs.saltedge.com/v6/changelog)). (2026-10-08)

## Implications for Nech

- **ADR-0008 / D25 / D47:**
  - Record that UK and EU run on separate licences.
  - Add an "FCA agent registration" HITL step to T3 and G11 if Salt Edge confirms the Delegated model. Its ≤2-month clock should start at Test grant, not W3.
  - Pass findings 8–11 to the agent-disclosure legal ticket.
- **D49 / B02 `private.user_kyc`:**
  - Make every KYC column nullable and send only known fields.
  - Add optional `residence_address`, `place_of_birth` and `gender`, plus `pep_declared_at`.
  - Create the Customer only after the email is verified.
  - Send `type_of_account` per Connection, not per Customer.
- **D50 / G11 / B32:**
  - Gate = SPA signed **before Test day 90**. If it isn't signed by then, connections revert to fake-only.
  - Request a written extension clause at Test grant.
  - Show `test_status_expiring` from day 60.
- **B16:**
  - Map `amount < 0` to outflow, guarded by adapter tests on `fakebank_simple_xf` and the `fake_demobank_xf` credit-card nature.
  - Set `fetch_from_date = max(today−730, today−max_fetch_interval)`.
  - Set `history_complete_from` to the earliest date actually returned.
  - Set `period_days` to `max_consent_days` (omit when null) and always store `consent.expires_at`. Never assume 180.
- **Plan line 97:** change the quota to "Test ≈1,000 tx/day; v6 unpublished". Treat Salt Edge categories as optional hints during the Test backfill (B16/B17).
- **I4b tier 1.5:** use `extra.id` only when the provider declares it and the value is non-null. Add a P9 fixture with a null `id`.
- **B28 precedence:**
  1. Plaid `location.lat/lon`
  2. Salt Edge merchant POS `coordinates` (`precision=merchant_pos`)
  3. Google geocode of the merchant address or city
  4. Country only

  The plan-line-338 snapshot should assert lat/lon is **absent** on Salt Edge transactions.
- **G6:** EU legal review must cover reliance on a passported Czech AISP licence. The Partner ToU names Spendee a.s. or BudgetBakers s.r.o. (both regulated by the Czech National Bank), and the 2025 Dashboard ToS links its Gateway Partner to Spendee.
- **New B16 S0 spike (Pending keys only):** dump `GET /providers?include_ais_fields=true` for GB plus the EU launch set into a fixture (`max_consent_days`, `max_fetch_interval`, `supported_transaction_extra_fields`).

## Unresolved

1. Partner fees, per-end-user price, minimums, and enrichment bundling. Needs a written quote (T3).
2. Invitation lead time. Measure it from the T3 request.
3. Which end-user model (Dashboard vs Delegated-agent) applies, and so whether FCA agent registration is needed. Needs Sales plus the legal ticket.
4. Per-provider `max_consent_days`, `max_fetch_interval` and `id` support. Needs the Pending-keys spike; it's unverified whether Pending can list live providers.
5. Amount sign, including credit cards. Needs Pending keys and the fake providers.
6. Actual `extra.id` fill rate and whether `fetch_from_date` is honoured, per UK bank (D58 set). Needs Test status and the owner's real connections.
7. The v6 Test categorisation quota (per Client or per User), and whether `period_days > max_consent_days` is clamped or rejected. v5 rejected it with `InvalidAispConsentPeriod` ("not allowed by provider"). v6 lists no equivalent error, so it presumably fails as `InvalidParams`. Ask the Project Manager.
8. Test-extension terms. Agree them in writing at Test grant.

## Sources

All read 2026-10-08. Every source is primary except the last three, which are marked secondary.

- https://docs.saltedge.com/v6/
- https://docs.saltedge.com/v6/api_reference
- https://docs.saltedge.com/assets/swagger-v6.json
- https://docs.saltedge.com/v6/changelog
- https://docs.saltedge.com/v6/files/demo_csv_sample_template.csv
- https://docs.saltedge.com/account_information/v5/
- https://docs.saltedge.com/partners/v1/
- https://www.saltedge.com/legal/partner_terms_of_use
- https://www.saltedge.com/legal/terms_of_service
- https://www.saltedge.com/legal/delegated_ais_uk_terms
- https://www.saltedge.com/legal/delegated_ais_uk_privacy_policy
- https://www.saltedge.com/dashboard/terms_of_service
- https://www.saltedge.com/dashboard/privacy_policy
- https://www.saltedge.com/products/account_information/partner_program
- https://www.saltedge.com/backend/v1/providers?country_code=GB
- https://blog.saltedge.com/salt-edge-gateway-api-ais-update-version-6/
- https://www.eba.europa.eu/publications-and-media/press-releases/eba-publishes-final-report-amendment-its-technical-standards
- https://developer.unicredit.eu/newsroom/291-implementation-according-to-eu-reg-2022-2360-go-live-on-25-07-2023
- https://www.legislation.gov.uk/uksi/2017/752/regulation/34
- Secondary: https://paytechlaw.com/en/?p=21646
- Secondary: https://www.f6s.com/software/salt-edge
- Secondary: https://github.com/firefly-iii/firefly-iii/issues/2036

## Verification

**Date:** 2026-10-08. An adversarial verifier opened each cited primary source again (raw HTML/JSON pulled and searched for the exact wording) and checked all 13 key claims.

**Result:** 11 verified, 2 corrected, 0 refuted.

| # | Claim | Verdict | Evidence / note |
|---|---|---|---|
| 1 | Test lasts 90 days with ≤100 connections; Pending→Test in 2 business days; Live review ≥7 days before release | Verified | v6 docs §Statuses has all three, worded for Clients. Partner ToU §4.2 repeats 90 days / 100 connections for Partners. Side fix in Finding 1: Partner ToU §4.1 allows ≤100 *simulated* Pending connections; the v6 Client text says 10. |
| 2 | Test auto-reverts to Pending without a written extension; Live needs an SPA that sets fees; Pending/Test is non-commercial; invitations at sole discretion | Verified | Partner ToU §2.1, §4.2, §4.3 and the opening paragraph, all quoted verbatim (rev. 14 Jan 2021). General ToS §9.3–9.4 (rev. 14 Sep 2023) matches. |
| 3 | No published price list; secondary sources say 100 free, then $500/mo | **Corrected** | The no-price-list part holds: `/pricing` returns 404 and the Partner Program page shows no prices. F6S is behind a bot wall and could not be checked. firefly-iii #2036 is a 2019 user's hearsay ("apparently") about the old Spectre API, not the Partner Program. Now labelled anecdotal and stale. |
| 4 | `TransactionExtra` has 40 fields and no lat/lon; geo comes only from merchant POS `coordinates` | Verified | Parsed swagger-v6.json: 40 properties, none geo. The only "latitude" in the spec is the PIS `customer_latitude` payment field. The API reference says merchant geo-coordinates come back only "if a corresponding Point of Sale… is available". |
| 5 | Each provider has `max_consent_days` (null = no limit), `max_fetch_interval` (default 60) and `supported_transaction_extra_fields`, all returned via `include_ais_fields=true` | Verified | v6 API reference, Providers object and query params, verbatim. The public `/backend/v1/providers?country_code=GB` omits `max_consent_days` (confirmed). |
| 6 | EBA moved SCA renewal from 90 to 180 days and made the AISP exemption mandatory; Salt Edge advertises up to 180 days for the EU | Verified | EBA press release, 5 Apr 2022 (the exemption applies "provided certain conditions are met"). Salt Edge blog, 16 Jul 2024. |
| 7 | Amount sign is undocumented in v6; the v5 sample is −200.0 / −3974.6 | Verified (inference stays medium) | v6 says only "Transaction's amount" and its sample is `100`. The v5 sample is quoted exactly. No sign convention is stated anywhere in v6. |
| 8 | Test/Pending categorisation cap of 1,000 tx/day (Partners v1/v5); 10,000/mo is Dashboard Categorization only | Verified | `CategorizationLimitReached` text in Partners v1 and v5. The v6 docs give "10.000 transactions per month" only for Dashboard file upload. v6 API reference and swagger have no `CategorizationLimitReached`. |
| 9 | Partner `POST /customers`: email mandatory, `kyc` optional, email verified before Customer creation | Verified | Only `email` is marked "mandatory". `kyc` also takes business fields (`legal_name`, `registration_number`, `registered_office_*`). The email-verification rule is in the v6 docs Live checklist ("Partner related"). The reference also says a Customer-level `type_of_account` is permanent, which supports sending it per Connection. |
| 10 | UK Delegated model: app provider is Salt Edge Limited's FCA-registered agent; joint controllers; app provider handles Arts 15–22 and Art 34; deletion after 9 months without refresh | Verified | Delegated AIS UK terms (dated 6 Oct 2023) §intro and §8.4. The Delegated UK privacy notice has the joint-controller table, 9-month deletion, 5-year logs and 1-month backups. |
| 11 | FCA decides on agent registration within 2 months of a complete application | Verified | PSRs 2017 reg 34(11), verbatim. The clock starts when the FCA receives the *completed* application, which Salt Edge as principal files. |
| 12 | Dashboard model: deletion after 180 days without refresh; KYC/AML records kept ≥5 years | Verified | Dashboard Privacy Policy §10 (rev. 1 Apr 2025), verbatim. |
| 13 | UK contracts are with Salt Edge Limited (FCA 822499); EU with Spendee a.s. or BudgetBakers s.r.o.; the 2025 Dashboard ToS uses an unnamed "Gateway Partner" | **Corrected** | Partner ToU §1.3 is verified. In the Dashboard ToS, Salt Edge Limited is the end-user's EU contracting party, and the Gateway Partner's "details" link goes to spendee.com/about. So it is effectively named: Spendee a.s. |

**What changed in this file:**

- Finding 1: the Pending connection cap now carries the Partner ToU figure.
- Finding 2: the secondary pricing is downgraded to anecdotal and stale.
- Finding 8: the Gateway Partner is identified as Spendee via the ToS link.
- G6 implication: names the Czech AISPs.
- Unresolved #7: adds the v5 `InvalidAispConsentPeriod` precedent.

The Answer table and the "What this decides" line did not change.
