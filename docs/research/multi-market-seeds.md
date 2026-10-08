# R13 — Multi-market seed data: taxonomy defaults, tax-year rules, locale formats, account kinds per country

**What:** the reference data Nech needs for UK, DE/FR/NL/ES/IT and US/CA: commitment categories, tax-year rules, locale formats, savings and pension wrappers, and provider category maps. It also sets out the file shape for B10, B23 and B31.
**Why:** D35 rules out UK-first defaults, so country behaviour has to live in data. The providers' own taxonomies don't carry the "regular important" commitments that D27/D42 depend on.
**How:** checked against primary sources (gov.uk, IRS, CRA, gesetze-im-internet, BOFiP, wetten.overheid.nl, BOE, Normattiva, CLDR 48.2, Plaid, Salt Edge, GoCardless, the Visa MCC manual and OFX 2.2). Locale output was also checked in Node 24.13.1 and Bun 1.4.2. All sources were read on 2026-10-08.

## Answer

- **Tax year:** only the UK differs. Its tax year runs 6 April – 5 April; every other target country uses the calendar year for individuals. (The US technically lets an individual adopt a fiscal year, but the calendar year is the norm, so Nech seeds the calendar year and doesn't support fiscal years.) Contribution attribution is a separate rule: a US IRA contribution can count for year Y until the return due date (not including extensions), and an RRSP contribution until day 60 of Y+1, or the next business day if day 60 falls on a weekend. Allowances are effective-dated and are changing (UK cash ISA £12k for under-65s from 6 Apr 2027; DE Altersvorsorgedepot from 1 Jan 2027).
- **Commitments:** no provider category identifies council tax, Grundsteuer, Rundfunkbeitrag, canone TV or IMU.
  - Plaid and Salt Edge each put income and property tax in one shared "tax" code.
  - Most commitments are paid by direct debit, so there is usually no MCC.
  - Provider maps can therefore only reach the parent category. The country-specific child comes from seeded payee rules plus cadence hints (10× monthly, quarterly, half-yearly).
- **Locale formats:** these should not be seeded. Store a BCP 47 locale per country and per user, and let Intl/CLDR format numbers, dates and week starts. Machine exports should always use ISO formats.
- **Wrappers:** only Plaid exposes wrappers, as account subtypes, and it has none for the EU countries. Salt Edge and GoCardless give free text only. A wrapper should be its own nullable reference on the account, not a new `kind`.
- **Decides:** B10 data files and a coverage gate. B23 groups net worth by `net_worth_group` from the wrapper. B31 importer and OFX maps reuse the same map table. ADR 0012 gains `wrapper_code` and `tax_year`. The G6 country list stays open.

## Findings

1. **Tax years.**
   - UK: "The tax year runs from 6 April to 5 April" ([gov.uk ISAs](https://www.gov.uk/individual-savings-accounts/how-isas-work)).
   - Calendar year elsewhere:
     - DE: [§25 EStG](https://www.gesetze-im-internet.de/estg/__25.html) ("Kalenderjahr (Veranlagungszeitraum)").
     - FR: CGI art. 12, as restated in [BOFiP BOI-IR-BASE-10](https://bofip.impots.gouv.fr/export/pdf/14447).
     - NL: [Wet IB 2001 art. 2.3](https://wetten.overheid.nl/jci1.3:c:BWBR0011353&hoofdstuk=2&afdeling=2.2&artikel=2.3) ("in het kalenderjaar").
     - ES: [Ley 35/2006 art. 12](https://www.boe.es/buscar/act.php?id=BOE-A-2006-20764) ("el año natural").
     - IT: [TUIR art. 7](https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917~art7!vig=) ("per anni solari"). Normattiva shows this text in force until 31 Dec 2026. The TUIR is replaced from 1 Jan 2027 by the new Testo unico (D.Lgs. 19 giugno 2026 n. 117), whose art. 7 keeps "per anni solari", so the seed's citation must change for 2027.
     - US: calendar year is the norm, not a rule. [IRS tax years](https://www.irs.gov/businesses/small-businesses-self-employed/tax-years) says "Generally, anyone can adopt the calendar year" and also defines a fiscal year. [Pub 17](https://www.irs.gov/publications/p17) gives the 15 Apr 2026 due date "if you use the calendar year" and also covers fiscal-year filers. Nech seeds the calendar year only.
     - CA: [ITA s.249(1)(c)](https://laws-lois.justice.gc.ca/eng/acts/i-3.3/section-249.html).
2. **Attribution windows.**
   - US IRA: contributions can be made "by the due date for filing your return… not including extensions"; for 2025 that meant 15 Apr 2026 ([IRS Pub 590-A](https://www.irs.gov/publications/p590a)).
   - CA RRSP: the contribution year "ends on the 60th day of the following year". If that day is a Saturday or Sunday, it "ends on the first business day that follows". For 2025, day 60 was Sunday 1 Mar 2026, so the year ended on Monday 2 Mar 2026 ([CRA](https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/completing-slips-summaries/financial-slips-summaries/rrsp-contribution-receipt-return/contribution-year.html)).
3. **UK allowances.**
   - ISA £20,000 in 2026/27; Lifetime ISA £4,000 ([gov.uk](https://www.gov.uk/individual-savings-accounts/how-isas-work)); Junior ISA £9,000 ([gov.uk](https://www.gov.uk/junior-individual-savings-accounts)).
   - Cash ISA limit drops to £12,000 for under-65s from 6 Apr 2027, with £20,000 kept for those 65 and over. The change comes with restrictions on transfers from non-cash ISAs into cash ISAs and a 22% charge on cash interest inside non-cash ISAs. The paper doesn't say on what date age is tested ([policy paper, 17 Sep 2026](https://www.gov.uk/government/publications/reduction-in-the-cash-individual-savings-account-isa-limit/cash-individual-savings-account-isa-limit-reduction)).
4. **US/CA 2026 limits.**
   - US IRA $7,500, or $8,600 at age 50+ ([IRS](https://www.irs.gov/retirement-plans/plan-participant-employee/retirement-topics-ira-contribution-limits)).
   - CA RRSP $33,810 and TFSA $7,000 ([CRA](https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html)).
5. **Wrappers that come and go.**
   - DE: new products "sollen ab dem 1. Januar 2027 angeboten werden"; no new contracts under the old Riester model from 2027; existing Riester contracts continue, with no automatic termination or conversion ([Bundesregierung, 1 Jun 2026](https://www.bundesregierung.de/breg-de/aktuelles/reform-private-altersvorsorge-2400072)). Secondary sources say the Bundestag passed the law on 27 Mar 2026 and the Bundesrat agreed on 8 May 2026. The Bundesgesetzblatt text has not been checked.
   - FR Livret A: ceiling €22,950, rate 1.7% from 1 Aug 2026 to 31 Jan 2027, tax-free ([service-public](https://www.service-public.gouv.fr/particuliers/vosdroits/F2365)).
   - FR PEA: €150k cap, combined with PEA-PME €225k; gains exempt from income tax after year 5 ([service-public](https://www.service-public.gouv.fr/particuliers/vosdroits/F2385)).
6. **Provider wrapper signals.**
   - Plaid investment subtypes include `cash isa`, `isa`, `sipp`, `pension`, `401k`, `roth 401k`, `403B`, `457b`, `ira`, `roth`, `sep ira`, `simple ira`, `hsa`, `529`, `rrsp`, `tfsa`, `fhsa`, `resp`, `rrif`, `lira` and `rdsp`. There is no LISA, no JISA and no FR/DE/NL/ES/IT wrapper ([Plaid accounts](https://plaid.com/docs/api/accounts/)).
   - Salt Edge `nature` has 13 values with no wrapper; only `extra.account_name` and `extra.product_type` are available, as free text ([swagger-v6](https://docs.saltedge.com/assets/swagger-v6.json)).
   - GoCardless gives the ISO 20022 `cashAccountType` plus free-text `product` ([GoCardless](https://docs.gocardless.com/bank-account-data/account-details)).
   - OFX `ACCTTYPE` is CHECKING/SAVINGS/MONEYMRKT/CREDITLINE/CD; `USPRODUCTTYPE` is 401K/403B/IRA/… ([OFX 2.2 §11.3.1.1, §13.6.2.1](https://financialdataexchange.org/wp-content/uploads/2025/12/OFX-2.2.pdf)).
7. **Provider categories merge commitments.**
   - Plaid PFC v2 (127 detailed codes): `GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT` covers "income and property taxes" and `GENERAL_SERVICES_INSURANCE` covers "auto, home, and healthcare" ([PFC CSV](https://plaid.com/documents/pfc-taxonomy-all.csv)).
   - Salt Edge v6 personal: `fees_and_charges.taxes` covers "income taxes, property taxes". `bills_and_utilities` has internet, phone, television and utilities. Insurance splits into car, health, life and property. `income` now includes salary, pension and social_allowance ([v6 reference](https://docs.saltedge.com/v6/api_reference)).
8. **MCC and direct-debit signals.**
   - Visa MCCs: 4900 utilities, 4814 telecom, 4899 cable/streaming, 6300 insurance, 6513 real-estate agents and managers (rent and HOA dues), 8351 child care, 9311 tax payments, 9399 government services ([Visa MDSM, Apr 2026](https://usa.visa.com/content/dam/VCOM/download/merchants/visa-merchant-data-standards-manual.pdf)).
   - GoCardless exposes `creditorId`, `mandateId` and `creditorName` ([GoCardless](https://docs.gocardless.com/bank-account-data/transactions)). Salt Edge `TransactionExtra` has no creditor or mandate field.
9. **Country cadences.**
   - **GB**
     - Council tax is "usually split into 10 monthly payments". The page offers 12 months instead of 10 only as help for people who struggle to pay ([gov.uk](https://www.gov.uk/council-tax/paying-your-bill)). It doesn't say that anyone can ask for 12.
     - In Scotland it is billed alongside Scottish Water charges ([mygov.scot](https://www.mygov.scot/council-tax)).
     - Northern Ireland has domestic rates, with monthly plans over the rating year ([nidirect](https://www.nidirect.gov.uk/articles/how-you-can-pay-your-rate-bill)).
     - TV Licence £180 ([gov.uk](https://www.gov.uk/tv-licence)).
     - Self Assessment payments on account are due 31 Jan and 31 Jul ([gov.uk](https://www.gov.uk/understand-self-assessment-bill/payments-on-account)).
   - **DE**
     - Rundfunkbeitrag €18.36/month per dwelling, paid as €55.08 mid three-month period, or in advance quarterly, half-yearly or yearly ([Beitragsservice](https://www.rundfunkbeitrag.de/buergerinnen-und-buerger/informationen/zahlung)).
     - Grundsteuer is due in quarters on 15 Feb/May/Aug/Nov. Paying once on 1 Jul is allowed only on application, made by 30 Sep of the preceding year. Councils can set small amounts as one payment on 15 Aug (≤ €15) or halves on 15 Feb and 15 Aug (≤ €30). Hamburg's own law deviates ([§28 GrStG](https://www.gesetze-im-internet.de/grstg_1973/__28.html)).
   - **FR:** monthly local-tax direct debit is 10 debits, January–October on the 15th, each a tenth of the prior year's tax. A debit that falls on a weekend or holiday moves to the next business day, and the date can't be chosen ([impots.gouv.fr](https://www.impots.gouv.fr/particulier/le-prelevement-mensuel)).
   - **NL**
     - Basic health insurance is legally required ([government.nl](https://www.government.nl/topics/health-insurance/standard-health-insurance/compulsory-standard-health-insurance)).
     - Municipal levies include OZB, afvalstoffenheffing and rioolheffing ([rijksoverheid](https://www.rijksoverheid.nl/onderwerpen/gemeenten/vraag-en-antwoord/welke-belastingen-heft-de-gemeente)).
   - **ES:** councils must levy IBI and the vehicle tax (IVTM) ([TRLRHL arts 59–60](https://www.boe.es/buscar/act.php?id=BOE-A-2004-4214)).
   - **IT**
     - The canone TV is charged on electricity bills in 10 instalments, January–October ([Agenzia Entrate](https://www.agenziaentrate.gov.it/portale/aree-tematiche/canone-tv/come-e-quando-si-paga/addebito-sulle-fatture-emesse-dalle-imprese-elettriche)).
     - IMU is due 16 Jun and 16 Dec, or in one payment by 16 Jun ([Dipartimento Finanze](https://www.finanze.gov.it/it/fiscalita/fiscalita-regionale-e-locale/Imposta-municipale-propria-IMU/disciplina-del-tributo/versamenti/)).
   - **US:** estimated tax is due 15 Apr, 15 Jun, 15 Sep and 15 Jan ([IRS](https://www.irs.gov/faqs/estimated-tax/individuals/individuals-2)).
   - **CA:** instalments are due 15 Mar/Jun/Sep/Dec when net tax owing exceeds $3,000 ([CRA](https://www.canada.ca/en/revenue-agency/services/tax/individuals/topics/about-your-tax-return/making-payments-individuals/paying-your-income-tax-instalments.html)).
10. **Locale formats** ([CLDR 48.2 numbers/dates/weekData](https://cdn.jsdelivr.net/npm/cldr-core@48.2.0/supplemental/weekData.json)). Node and Bun produced identical output for −1234.56 and 8 Oct 2026. Node 24.13.1 reports ICU 78.2 with `process.versions.cldr` = 48.0; the values checked match the CLDR 48.2 JSON:

| Locale | Currency | Short date | Week starts | Note |
|---|---|---|---|---|
| en-GB | -£1,234.56 | 08/10/2026 | Mon | |
| de-DE | -1.234,56 € | 08.10.26 | Mon | |
| fr-FR | -1 234,56 € | 08/10/2026 | Mon | group separator is U+202F (narrow no-break space) |
| nl-NL | € -1.234,56 | 08-10-2026 | Mon | |
| es-ES / it-IT | -1234,56 € | 8/10/26 · 08/10/26 | Mon | `minimumGroupingDigits=2`, so 4-digit numbers aren't grouped |
| en-US | -$1,234.56 | 10/8/26 | Sun | |
| en-CA / fr-CA | -$1,234.56 / -1 234,56 $ | 2026-10-08 | Sun | fr-CA group is U+00A0 |

11. **Formatting can change between releases.** CLDR's own migration notes warn that space changes "may impact tests of golden data" ([CLDR 42](https://cldr.unicode.org/downloads/cldr-42)).

## Implications for Nech

**B10 — data-only reference files**, generated into seed SQL with a drift gate (D22) and read-only `ref.*` tables:

```yaml
# countries.yaml
- {code: GB, currency: GBP, locale: en-GB, timezone: Europe/London,
   tax_year: {start: "04-06"},
   subdivisions: {GB-NIR: {replace: {taxes.council_tax: taxes.domestic_rates}}}}
# categories.yaml — one global tree; `countries` only gates visibility
- {key: taxes.council_tax, parent: taxes, flow_type: essential_regular,
   countries: [GB], cadence_hint: {every: month, count: 10, starts: "04"},
   amount_agnostic: false, labels: {en-GB: Council Tax}, payee_hints: [council]}
# provider_category_map.csv
# provider,code,country,category_key,match   (match = exact|parent_only)
plaid_pfc_v2,GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT,*,taxes,parent_only
saltedge_v6,insurance.property_insurance,*,insurance.home,exact
mcc,9311,*,taxes,parent_only
# account_wrappers.yaml
- {code: gb.isa.cash, country: GB, kind: savings, net_worth_group: cash,
   liquidity: instant, tax: {in: post_tax, growth: exempt, out: exempt},
   allowance_group: gb.isa, available: {from: null, to: null},
   provider_subtypes: {plaid: ["cash isa"]}}
# tax_rules.yaml — effective-dated, minor units (D19)
- {country: GB, allowances: [
    {group: gb.isa, limit_minor: 2000000, currency: GBP, from: 2026-04-06},
    {group: gb.isa.cash, limit_minor: 1200000, when: {age_lt: 65}, from: 2027-04-06}]}
- {country: US, attribution: {us.ira: return_due_date_excl_extensions}}
- {country: CA, attribution: {ca.rrsp: {day_of_next_year: 60, weekend: next_business_day}}}
```

- **Coverage gate:** every PFC v2 detailed code (from the CSV) and every Salt Edge personal code (from a `/categories/personal` fixture) must have a map row.
- **Seed commitment children:**
  - GB: council tax, domestic rates, TV licence, vehicle tax, Self Assessment payments on account.
  - DE: Rundfunkbeitrag, Grundsteuer, Hausgeld.
  - FR: taxe foncière.
  - NL: zorgverzekering, gemeentelijke belastingen, waterschap.
  - ES: IBI, IVTM, comunidad.
  - IT: IMU, canone.
  - US/CA: property tax, HOA, estimated tax/instalments.
- The Italian canone TV sits inside the electricity bill, so it has no separate transaction and can only be split out from a receipt.
- **B20** reads `cadence_hint`, so a 10-instalment council-tax series isn't marked "missed" in February and March.
- **B23:** keep `accounts.kind` as it is and add a nullable `accounts.wrapper_code`. Net worth groups by `wrapper.net_worth_group`, falling back to `kind`; the hero splits "accessible" from "locked". The wrapper is suggested from the Plaid subtype or a name heuristic and confirmed by the user.
- **B31:** OFX `ACCTTYPE`/`USPRODUCTTYPE` and importer category names reuse `provider_category_map` (providers `ofx`, `monarch`, `lunchmoney`, `ynab`). Machine exports use ISO 8601 dates and `.` as the decimal mark, whatever the locale.
- **ADR 0012 and glossary:**
  - Add `spaces.country`, `profiles.locale` and `accounts.wrapper_code` to ADR 0012.
  - Glossary gains **Wrapper** (avoid "subtype") and **Tax year**.
  - D35 wording changes from "locale formats seeded" to "locale tag seeded; CLDR formats".
- **Tests:** format snapshots must normalise U+00A0 and U+202F, and must pin the Node/Bun ICU version (`process.versions.icu`/`cldr`).
- **Business-day rules:** the RRSP deadline and the French debit dates both move to the next business day, so cadence and attribution code needs a weekend/holiday calendar per country.

## Unresolved

- **G6 launch set:** which countries ship, and provider routing per country.
- **Real provider data:** what Salt Edge `categorization=personal` and Plaid UK actually return for council-tax and licence payments. This needs a Test/sandbox account and owner data (T10).
- **UK payee patterns:** council payee names (around 300 authorities). The source list and its licence aren't verified.
- **Not checked against primary sources:** FR taxe d'habitation on second homes, mutuelle, IT TARI, ES comunidad, the CA FHSA limit and the US 401(k) limit.
- **ISA age test:** the over-65 test date and the final ISA (Amendment) Regulations 2026.
- **Importer defaults:** default category lists for Monarch and Lunch Money.
- **Regulatory review:** whether showing allowance headroom is FCA "advice" (pairs with D25).
- **DE reform text:** the Altersvorsorgereformgesetz as published in the BGBl, including the allowance and subsidy figures for `tax_rules.yaml`. Only the Bundesregierung summary and secondary reports have been checked.
- **Business-day calendars:** where the per-country weekend/holiday calendar for RRSP and FR debit shifts comes from.

## Sources

All read 2026-10-08.
gov.uk (ISAs, Junior ISAs, council tax, TV licence, payments on account, cash ISA policy paper) · mygov.scot · nidirect · IRS (tax years, Pub 590-A, IRA limits, estimated tax) · CRA (contribution year, limits, instalments) · Justice Laws ITA s.249 · gesetze-im-internet (EStG §25, GrStG §28) · BOFiP BOI-IR-BASE-10 · wetten.overheid.nl Wet IB 2001 · BOE (Ley 35/2006, TRLRHL) · Normattiva TUIR · rundfunkbeitrag.de · impots.gouv.fr · service-public (F2365, F2385) · bundesregierung.de · government.nl · rijksoverheid.nl · agenziaentrate.gov.it · finanze.gov.it · Unicode CLDR 48.2 (npm `cldr-*@48.2.0`), CLDR 42 notes · Plaid accounts docs and PFC CSV · Salt Edge swagger-v6 and v6 API reference · GoCardless Bank Account Data docs · Visa MDSM (Apr 2026) · OFX 2.2 (FDX).

## Verification

Verified 2026-10-08 by an adversarial re-check against the primary sources cited. Result: 15 verified, 2 corrected, 0 refuted.

| # | Claim | Verdict | Evidence / note |
|---|---|---|---|
| 1 | UK tax year 6 Apr–5 Apr; ISA £20k; LISA £4k | Verified | gov.uk: "The tax year runs from 6 April to 5 April"; "up to £20,000"; LISA "£4,000 in a tax year". Junior ISA £9,000 for 2026/27 also confirmed. |
| 2 | Cash ISA £12k for under-65s from 6 Apr 2027 | Verified | Policy paper (published 17 Sep 2026): "£12,000 for individuals aged under 65"; "will have effect from 6 April 2027"; £20,000 kept for 65+; 22% charge on interest paid on cash held in non-cash ISAs. The paper doesn't say when age is tested. |
| 3 | DE/ES/IT/NL/FR/US/CA use the calendar year | **Corrected** | DE §25 EStG, ES art. 12 ("El período impositivo será el año natural"), IT TUIR art. 7, NL art. 2.3, FR CGI art. 12 (via BOFiP) and CA s.249(1)(c) all confirmed. The US is a convention, not a rule: IRS lets an individual adopt a fiscal year, so it was reworded. IT: TUIR is replaced by D.Lgs. 117/2026 from 1 Jan 2027, and the calendar-year rule is kept. |
| 4 | IRA contributions until return due date excl. extensions | Verified | Pub 590-A: "not including extensions"; "contributions for 2025 must be made by April 15, 2026". 2026 limit $7,500 ($8,600 at 50+) confirmed on the IRS limits page. |
| 5 | RRSP year ends day 60 of Y+1 (2025: 2 Mar 2026) | **Corrected** | CRA adds a weekend rule: when day 60 is a Saturday or Sunday, the year ends on the next business day. Day 60 of 2026 was Sunday 1 Mar, which is why the date is 2 Mar. 2026 RRSP $33,810 and TFSA $7,000 confirmed. |
| 6 | Plaid PFC v2 single tax code, single insurance code | Verified | CSV has 127 detailed codes. `GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT` = "Tax payments, including income and property taxes"; `GENERAL_SERVICES_INSURANCE` = "Insurance for auto, home, and healthcare". No council-tax or licence code. |
| 7 | Salt Edge v6 personal taxonomy | Verified | `fees_and_charges` = provider_fee, loans, service_fee, taxes ("income taxes, property taxes"); `bills_and_utilities` = internet, phone, television, utilities; `income` includes salary, pension, social_allowance; insurance splits into car, health, life and property. Account `nature` has 13 values and no wrapper. |
| 8 | Plaid investment subtypes; no LISA/JISA/EU | Verified | The subtype list includes cash isa, isa, sipp, pension, 401k, ira, roth, hsa, 529, rrsp, tfsa, fhsa, resp, rrif, lira and rdsp. No lisa, jisa, PEA, Livret or Riester. |
| 9 | Council tax 10 monthly; may be 12 | Verified (finding reworded) | gov.uk: "usually split into 10 monthly payments". gov.uk offers 12 months only as help for people struggling to pay, so the finding's "or 12 on request" was reworded. |
| 10 | Grundsteuer quarterly; annual 1 Jul | Verified | §28 GrStG confirmed. Added: the annual option needs an application by 30 Sep of the prior year; small-amount variants; Hamburg deviates. |
| 11 | Rundfunkbeitrag €18.36/month, €55.08 mid-quarter | Verified | Exact wording confirmed, including the quarterly (€55.08), half-yearly (€110.16) and yearly (€220.32) advance options. |
| 12 | Canone TV 10 instalments Jan–Oct on electricity bill | Verified | "in dieci rate mensili, da gennaio a ottobre". |
| 13 | FR 10 debits Jan–Oct on the 15th, one tenth of prior year | Verified | Confirmed. Added: a weekend or holiday debit moves to the next business day, and the date can't be chosen. |
| 14 | Altersvorsorgedepot 1 Jan 2027; no new Riester; existing continue | Verified | Bundesregierung (1 Jun 2026) confirms, worded as "sollen … angeboten werden". Secondary sources report Bundesrat consent on 8 May 2026; the BGBl text has not been checked. |
| 15 | CLDR 48.2 formats; Node/Bun output matches | Verified | Re-ran in Node 24.13.1 and Bun 1.4.2: the table matches. In CLDR 48.2 JSON, es and it have minimumGroupingDigits=2, the fr group is U+202F, the fr-CA group is U+00A0, the en-CA short date is y-MM-dd, and the week starts Monday in GB/EU and Sunday in US/CA. Note: Node reports bundled CLDR 48.0. |
| 16 | GoCardless creditorId/mandateId/creditorName/MCC, no category | Verified | All four fields are present and optional; there is no spending-category field (`purposeCode` exists, with no description). |
| 17 | Visa MCCs | Verified | 4900, 4814, 4899, 6300, 8351, 9311 and 9399 confirmed in MDSM April 2026. Finding 8's "6513 rentals" was reworded: 6513 is "Real Estate Agents and Managers", covering rent and HOA dues. |

**What changed:** the Answer now says US individuals may adopt a fiscal year and adds the RRSP weekend rule. Findings 1, 2, 5, 8 and 9 got corrected or extra detail (IT 2027 Testo unico, RRSP weekend rule, Altersvorsorgedepot law status, MCC 6513 label, council-tax 12-month wording, GrStG application deadline and small amounts, FR business-day shift, IMU single payment, Node CLDR version). Implications: `tax_rules.yaml` gains a CA RRSP attribution row, and a business-day rule was added. The decisions for B10, B23, B31 and ADR 0012 are unchanged.
