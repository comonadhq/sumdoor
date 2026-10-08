# R10 — Multi-market credit and loan semantics for the payoff engine

**What:** The UK rules (and US/EU headlines) that `packages/finance-math` must encode for cards, BNPL, personal loans, mortgages and student loans, expressed as golden fixtures.
**Why:** B22b (D48) and B26 must reproduce the lender's own numbers; P11 is blocked on these fixtures.
**How:** Primary sources (FCA Handbook, legislation.gov.uk, gov.uk, CFPB, issuer summary boxes) read on 2026-10-08. Issuer worked examples were re-computed in Python. EUR-Lex blocks direct fetch, so EU text comes from search excerpts.

## Answer

- **UK card rules sit in CONC, not the CCA.** The minimum repayment is at least interest, fees and charges plus 1% (6.7.5R). The **whole** repayment goes highest rate first (6.7.4R), except that fixed instalments (fixed-sum elements, fixed instalment plans) are paid as scheduled and only payments beyond them follow that order; in the US only the excess over the minimum does (1026.53). Persistent debt = 18 rolling months of principal paid below charges paid, escalating at ≈27 and ≈36 months.
- **UK rates come in four forms:** monthly, simple (= 12 × monthly), effective (= (1+m)^12 − 1) and representative APR (fees included, £1,200 assumed limit when the limit is unknown). Accrual is daily at simple ÷ 365 on the daily balance. US APR is nominal. So `card_terms` must store the quote basis, not a bare `apr`.
- **Minimum-payment formulas vary by issuer.** Use a rule DSL plus a CONC floor lint.
- **BNPL = three products:** regulated DPC (from 15 Jul 2026, s.75 available), deferred-interest "BNPL credit" and on-card instalment plans.
- **ERCs are contractual** (step-down or 1% × remaining years). The overpayment allowance is 10%, on a lender-specific base. s.95A caps ERCs on personal loans.
- **Student loans are income-contingent**, confirming the plan's avalanche exclusion.
- **Decides:** ADR 0016 content, the B22b fixtures (unblocks P11) and B26 market packs as D35 effective-dated tables.

## Findings

All sources below were read on 2026-10-08.

1. **Minimum repayment.** CONC 6.7.5R requires at least "interest, fees and charges … plus one percentage of the amount outstanding" for agreements from 1 Apr 2011 ([CONC 6.7](https://www.handbook.fca.org.uk/handbook/CONC/6/7.html)).
2. **Allocation.** CONC 6.7.4R: "first allocate a repayment to the debt subject to the highest rate of interest", then the next highest. CCA s.81 was omitted from 1 Apr 2014 ([s.81](https://www.legislation.gov.uk/ukpga/1974/39/section/81)).
3. **Persistent debt.** 6.7.27R: over 18 months, principal paid is below interest, fees and charges. Checked monthly; excluded if the balance was below £200. 6.7.29R: action at +9–10 months. 6.7.30R/35R: help at +18 months, otherwise suspension. 6.7.33G: payoff in "three and four years" ([CONC 6.7](https://www.handbook.fca.org.uk/handbook/CONC/6/7.html)).
4. **Rate forms.**
   - Amazon Barclaycard (July 2025): monthly 2.1375%, simple 25.65%, compound 28.9%. Interest is calculated daily and added at statement; allocation is highest rate first. Minimum = highest of £5, 1%, or interest + default fees + 1% of the rest ([PDF](https://barclaycard.co.uk/content/dam/barclaycard/documents/personal/existing-customers/amazon-barclaycard-summary-standard.pdf)).
   - Virgin Money: rate held to 7 dp, daily = annual ÷ 365, interest = ADB × daily × days. In its worked example ADB £1,085 gives **£15.58**: the exact figure is 15.58777, so pence are truncated. 17.4793858% matches 12 × (1.1895^(1/12) − 1) = 17.47938593% to within 1e-7 points, but not exactly: rounding gives …859, and the money-transfer rate 19.1722493% sits 1e-7 below its own derivation too. Treat the published 7 dp rate as the input, not a derived value ([guide](https://uk.virginmoney.com/virgin/downloads/How_interest_is_charged.pdf)).
5. **Representative APR.** The ≥51% test ([glossary](https://www.handbook.fca.org.uk/handbook/glossary/G3354.html)) assumes a £1,200 limit, one year, equal monthly capital and ≥1 dp ([CONC App 1.2](https://www.handbook.fca.org.uk/handbook/CONC/App/1/2.html)). Reproduced: Barclaycard 28.89% (28.9% published), Virgin 18.9499998% from the 7 dp rate (the guide shows an *effective* rate of 18.9%, not a representative APR), Virgin Atlantic Reward+ (2.0084%, £160 fee at t0) 69.74% vs **69.7% published**.
6. **Virgin Atlantic Reward+ minimum** = greater of 2% of balance, 2 × interest + 2 × default charges, or £25, plus any annual fee due ([VM41106](https://uk.virginmoney.com/virgin/assets/pdf/VM41106.pdf)).
7. **s.75 and s.75A.** s.75 covers single items over £100 up to £30,000 and excludes charge-card-style credit, s.75(3)(c) ([s.75](https://www.legislation.gov.uk/ukpga/1974/39/section/75)). s.75A covers goods over £30,000 where credit is ≤ £60,260 ([s.75A](https://www.legislation.gov.uk/ukpga/1974/39/section/75A)).
8. **DPC** is "interest-free … 12 or fewer instalments, over 12 months or less". It has been regulated since 15 Jul 2026, where lender ≠ supplier. "Section 75 … is available". Pre-15-Jul agreements stay unregulated ([FCA](https://www.fca.org.uk/consumers/buy-now-pay-later); [PS26/1](https://www.fca.org.uk/publications/policy-statements/ps26-1-regulation-deferred-payment-credit), 11 Feb 2026).
9. **Deferred-interest "BNPL credit".** The promotional period is ≥56 days, and interest becomes payable for it if the borrower does not repay ([G3511b](https://www.handbook.fca.org.uk/handbook/glossary/G3511b.html)). Partial repayment gets pro-rata benefit (CONC 6.7.16B).
10. **s.95A.** Compensation is capped at 1% (>1 year remaining) or 0.5%, and at the interest forgone. It applies only to fixed-rate loans with >£8,000 repaid in 12 months, and excludes loans secured on land and overdrafts ([s.95A](https://www.legislation.gov.uk/ukpga/1974/39/section/95A)).
11. **Mortgages.**
    - Nationwide allowance: 10% a year **of the original loan**. Legacy products get £500/month; trackers and SMR are unlimited. Overpayments can reduce the payment or the term ([overpayments](https://www.nationwide.co.uk/mortgages/existing-mortgage-members/overpayments)).
    - Nationwide charges no ERC in the final month or on a switch in the last 3 months ([ERCs](https://www.nationwide.co.uk/mortgages/existing-mortgage-members/early-repayment-charges)). Tiers: 2y 2/1, 3y 3/2/1, 5y 5/4/3/2/1, 10y 7,7,7,7,6,5,4,3,2,1 ([2019](https://www.nationwide.co.uk/media/news/nationwide-makes-rate-changes-to-its-fixed-product-range)).
    - HSBC: **10% of the outstanding balance**, reset each anniversary. ERC = 1% of the excess × remaining ERC years, "reducing on a daily basis", capped at 5% on a 10y product ([HSBC](https://www.hsbc.co.uk/mortgages/existing-customers/overpay/)).
12. **Student loans, 2026/27.**
    - Thresholds: P1 £26,900, P2 £29,385, P4 £33,795, P5 £25,000, PGL £21,000. Rate 9% (6% PGL), deducted per pay period ([HMRC](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027)). With several plans, the lowest threshold applies.
    - Interest from 1 Sep 2026: P1/P4/P5 4.1%; P2 4.1% at ≤£29,385 rising to 6% at £52,885 (capped 6%); PGL 6% ([what you pay](https://www.gov.uk/repaying-your-student-loan/what-you-pay); [P2](https://www.gov.uk/guidance/how-interest-is-calculated-plan-2)).
    - Write-off: P1 25y (post-2006), P2/P4/PGL 30y, P5 40y ([write-off](https://www.gov.uk/repaying-your-student-loan/when-your-student-loan-gets-written-off-or-cancelled)).
    - The P2 threshold is frozen "for three years from April 2027" ([Budget 2025](https://www.gov.uk/government/publications/budget-2025-document/budget-2025-html)).
13. **US (headline).**
    - Allocation: excess over the minimum goes highest APR first, except deferred-interest balances in the last 2 cycles ([1026.53](https://www.consumerfinance.gov/rules-policy/regulations/1026/53/)).
    - APR = periodic rate × periods ([1026.14](https://www.consumerfinance.gov/rules-policy/regulations/1026/14/)).
    - No minimum-payment formula, only a warning disclosure ([1026.7](https://www.consumerfinance.gov/rules-policy/regulations/1026/7/)), plus FFIEC guidance to amortise ([OCC 2003-1](https://occ.treas.gov/news-issuances/bulletins/2003/bulletin-2003-1.html)).
    - Claims and defences: >$50, within 100 miles or the same state ([1026.12](https://www.consumerfinance.gov/rules-policy/regulations/1026/12/)).
    - Pay-in-4 falls outside the "creditor" definition, which needs a finance charge or >4 instalments ([1026.2](https://www.consumerfinance.gov/rules-policy/regulations/1026/2/)). The 2024 BNPL rule was withdrawn on 12 May 2025 ([CFPB](https://www.consumerfinance.gov/compliance/compliance-resources/consumer-cards-resources/buy-now-pay-later-bnpl-products/)).
    - Mortgage prepayment penalties: ≤2/2/1% over 3 years ([1026.43](https://www.consumerfinance.gov/rules-policy/regulations/1026/43/)).
    - RAP (from 1 Jul 2026): 1–10% of AGI/12, minimum $10, less $50 per dependent ([ED](https://www.ed.gov/about/news/press-release/fact-sheet-trump-administration-simplifying-student-loan-repayment)).
14. **EU (headline; search excerpts of EUR-Lex).**
    - CCD2 applies from 20 Nov 2026 and brings BNPL and credit under €200 into scope ([Commission](https://commission.europa.eu/business-economy-euro/financial-services/retail-financial-services/consumer-credit_en); [CCD2](https://eur-lex.europa.eu/eli/dir/2023/2225/oj/eng)).
    - Early-repayment compensation: ≤1% / 0.5%, fixed-rate periods only, with an optional threshold of up to €10k.
    - MCD Art 25: compensation is capped at the creditor's financial loss ([MCD](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32014L0017)).
    - No EU-wide rule on minimum payment, allocation or persistent debt was found.

## Implications for Nech

**Fixtures for `packages/finance-math/fixtures/`.** Each is a JSON file carrying its source URL and access date.

| File | Golden |
|---|---|
| `uk/card-rate-forms` | 2.1375% → 25.65% → EAR 28.89%. Virgin published 17.4793858% → monthly 1.4566155% → EAR 18.9499998% (shown 18.9%). Deriving from EAR 18.95% gives 17.4793859%, so compare at 1e-7 |
| `uk/representative-apr` | Barclaycard 28.9 / Virgin (no fee, from 17.4793858%) 18.9 / VAA Reward+ 69.7 (±0.05) |
| `uk/card-adb-interest` | £1,000; +£200 on day 10; −£150 on day 20; 30 days at 17.4793858%/365 → £15.58 (`truncate`) |
| `uk/min-payment` | £1,000 balance, £20 interest: Barclaycard £29.80; VAA £40.00 |
| `uk/allocation` | cash 27.9% £200, purchase 24.9% £1,000, BT 0% £2,000. Pay £500 → UK 200/300/0. US (min £60 to BT) → 200/240/60 |
| `uk/persistent-debt` | £3,000 at 24.9% simple, monthly accrual, minimums for 18 months. Barclaycard: principal £496.45 < interest £1,030.16 → PD18. VAA: £943.12 = £943.12 → not triggered |
| `uk/dpc-s75` | £120 pay-in-3 dated 2026-08-01, lender ≠ merchant → regulated + s.75. Dated 2026-07-01 → unregulated. £90 item → no s.75 |
| `uk/s95a` | £10k, 2y left, £900 interest forgone → £100. 9 months left → £50. £7.5k → £0. Variable rate → £0 |
| `uk/mortgage-erc` | Nationwide 5y, year 2, £200k original, overpay £30k → £400. HSBC £195k at anniversary: 4.0y left → £420; 3.5y left → £367.50 |
| `uk/student-loans-2026` | Finding 12 thresholds. P1 weekly £700 → £16 (HMRC example). P2 interest: £40k → 5.46%; £45k → 6.09%, capped to 6.00% |
| `us/reg-z` | APR = DPR × 365. Allocation row above. Prepayment caps 2/2/1. RAP at $45k AGI, 0 dependants → $150/month |
| `eu/ccd2-early-repayment` | 1% / 0.5% caps, fixed-rate only |

**Schema and ADR changes:**

- **ADR 0016 / `card_terms`.** For each balance bucket (purchase, cash, BT, MT, promo-with-expiry, instalment plan), store `rate_quote {value, basis: monthly|simple_annual|effective_annual|nominal_apr, dp}`, `day_count`, `rounding` and `representative_apr`. Conversions live in finance-math. Provider "APR" fields need a market basis before use.
- **`min_payment_rule` DSL:** `max(pct_balance, k×interest + k×fees, interest+fees+pct_of_rest, floor≤balance) + fee_due`, with a UK lint against CONC 6.7.5R.
- **`allocation_policy`:** `uk_highest_first_all (fixed instalments carved out, CONC 6.7.4R(3)–(4)) | us_excess_highest_first(+deferred_last_2_cycles) | issuer_custom`. VAA Reward+'s summary box describes a minimum-first, instalment-plan-aware order, so `issuer_custom` is needed in practice.
- **B26 persistent-debt monitor:** rolling 18-month principal-vs-charges ratio with PD18/27/36 states. Nech nudges earlier.
- **`loan_terms.credit_product`:** `dpc | deferred_interest | instalment_plan | personal | mortgage | student_{p1,p2,p4,p5,pgl} | us_federal`.
  - DPC is a 0% mandatory minimum, so it goes last in avalanche.
  - A deferred-interest cliff is a retroactive rate period, which the payoff plan must clear before expiry.
- **`erc_schedule`:** `step_by_year[] | per_remaining_year{rate, daily, cap}`, plus `overpayment_allowance {pct, base: original|anniversary_balance, carry_over:false}` and `erc_free_final_months`. The overpay simulator shows ERC cost against interest saved.
- **D35 seed table:** `student_loan_plans(market, tax_year, plan, threshold, rate, interest_rule, write_off_years, effective_from)`. Student loans are excluded from avalanche by default, with an explainer and no advice.
- **Tickets:** unblock P11; add a B26 "US/EU packs" scope note and an informational `s75_eligible` hint.

## Unresolved

- What "1% of the amount outstanding" covers in CONC 6.7.5R: Barclaycard uses "1% of the rest" (£29.80 vs £30.00). Validate against the owner's statements (D58/T10).
- Other issuers' pence rounding: Virgin truncates. Needs real statements.
- I did not read the PS26/1 PDF. It is needed for DPC late fees, arrears and whether persistent-debt rules extend to DPC.
- Nationwide's current ERC tiers: the latest primary table is 2019, and a 2024 notice is consistent via search excerpt. Treat ERC as a per-mortgage input.
- HMRC rounding direction ("whole pounds only"), and the stale plan-specific interest pages (3.2% for 2025/26) vs 4.1% on the what-you-pay page.
- I could not fetch the CCD2 text directly (article numbers for linked credit, national transpositions). US state rules and private student loans are out of scope.

## Sources

- FCA Handbook: [CONC 6.7](https://www.handbook.fca.org.uk/handbook/CONC/6/7.html), [CONC 3.5](https://www.handbook.fca.org.uk/handbook/CONC/3/5.html), [CONC App 1.2](https://www.handbook.fca.org.uk/handbook/CONC/App/1/2.html), [G3354](https://www.handbook.fca.org.uk/handbook/glossary/G3354.html), [G3510b](https://www.handbook.fca.org.uk/handbook/glossary/G3510b.html), [G3511b](https://www.handbook.fca.org.uk/handbook/glossary/G3511b.html)
- FCA: [BNPL consumer page](https://www.fca.org.uk/consumers/buy-now-pay-later), [PS26/1](https://www.fca.org.uk/publications/policy-statements/ps26-1-regulation-deferred-payment-credit)
- CCA 1974: [s.75](https://www.legislation.gov.uk/ukpga/1974/39/section/75), [s.75A](https://www.legislation.gov.uk/ukpga/1974/39/section/75A), [s.81](https://www.legislation.gov.uk/ukpga/1974/39/section/81), [s.95A](https://www.legislation.gov.uk/ukpga/1974/39/section/95A)
- Issuers: [Barclaycard](https://barclaycard.co.uk/content/dam/barclaycard/documents/personal/existing-customers/amazon-barclaycard-summary-standard.pdf), [Virgin guide](https://uk.virginmoney.com/virgin/downloads/How_interest_is_charged.pdf), [VM41106](https://uk.virginmoney.com/virgin/assets/pdf/VM41106.pdf), [Nationwide overpayments](https://www.nationwide.co.uk/mortgages/existing-mortgage-members/overpayments), [Nationwide ERCs](https://www.nationwide.co.uk/mortgages/existing-mortgage-members/early-repayment-charges), [Nationwide 2019](https://www.nationwide.co.uk/media/news/nationwide-makes-rate-changes-to-its-fixed-product-range), [HSBC](https://www.hsbc.co.uk/mortgages/existing-customers/overpay/)
- gov.uk: [what you pay](https://www.gov.uk/repaying-your-student-loan/what-you-pay), [HMRC 2026-27](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027), [P2 interest](https://www.gov.uk/guidance/how-interest-is-calculated-plan-2), [write-off](https://www.gov.uk/repaying-your-student-loan/when-your-student-loan-gets-written-off-or-cancelled), [DfE 26 Nov 2025](https://www.gov.uk/government/news/student-loans-interest-and-repayment-threshold-announcement-for-plan-2-and-plan-3-loans), [Budget 2025](https://www.gov.uk/government/publications/budget-2025-document/budget-2025-html), [employer rules](https://www.gov.uk/guidance/special-rules-for-student-loans)
- US: [1026.2](https://www.consumerfinance.gov/rules-policy/regulations/1026/2/), [1026.7](https://www.consumerfinance.gov/rules-policy/regulations/1026/7/), [1026.12](https://www.consumerfinance.gov/rules-policy/regulations/1026/12/), [1026.14](https://www.consumerfinance.gov/rules-policy/regulations/1026/14/), [1026.43](https://www.consumerfinance.gov/rules-policy/regulations/1026/43/), [1026.53](https://www.consumerfinance.gov/rules-policy/regulations/1026/53/), [CFPB BNPL](https://www.consumerfinance.gov/compliance/compliance-resources/consumer-cards-resources/buy-now-pay-later-bnpl-products/), [OCC 2003-1](https://occ.treas.gov/news-issuances/bulletins/2003/bulletin-2003-1.html), [ED RAP](https://www.ed.gov/about/news/press-release/fact-sheet-trump-administration-simplifying-student-loan-repayment)
- EU: [CCD2](https://eur-lex.europa.eu/eli/dir/2023/2225/oj/eng), [MCD](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32014L0017), [Commission](https://commission.europa.eu/business-economy-euro/financial-services/retail-financial-services/consumer-credit_en)

## Verification

**Date:** 2026-10-08. An adversarial re-check by a second agent, who opened each cited source again. The issuer PDFs were text-extracted with `pdftotext`, and the issuer arithmetic was recomputed in Python (Decimal, 30 digits).

**Result:** 19 verified, 2 corrected, 0 refuted.

| # | Claim | Verdict | Evidence / note |
|---|---|---|---|
| 1 | CONC 6.7.5R minimum = interest + fees + charges + 1% | Verified | 6.7.5R text. Scope: card/store-card agreements made on or after 1 Apr 2011. |
| 2 | CONC 6.7.4R highest-rate-first; s.81 omitted 1 Apr 2014 | **Corrected** | The rule holds for card balances. For cards with a fixed-sum element or a fixed instalment plan (6.7.4R(3)–(4)), only payments *beyond* the instalments follow the order. The Answer and `allocation_policy` now carry this carve-out. s.81 annotation: omitted 26.7.2013 (specified purposes) and 1.4.2014 (rest), by SI 2013/1881. |
| 3 | Persistent debt 18m, <£200 excluded, +9–10m, +18m, 3–4y | Verified | 6.7.27R, 6.7.29R ("no earlier than nine months … no later than 10 months"), 6.7.30R, 6.7.33G ("usually be between three and four years"), 6.7.35R. |
| 4 | Amazon Barclaycard rate forms, daily accrual, minimum | Verified | Summary box dated July 2025: 2.1375% / simple 25.65% / compound 28.9% / rep 28.9%. Interest is "calculated on a daily basis and added … on the date we produce your statement". Minimum is the highest of £5 / 1.00% / interest + default fees + 1.00% of the rest. Allocation is highest rate first. |
| 5 | Virgin ADB × rate/365 × days, £15.58 truncated, 7 dp = 12×(1.1895^(1/12)−1) | **Corrected** | The method and the £15.58 figure (exactly £15.58777) are verified. However, 12×(1.1895^(1/12)−1) = 17.47938593%, which rounds to …859, not the published …858. The money-transfer rate 19.1722493% is also 1e-7 below its derivation (…4941). So the 7 dp rate is an issuer input, not a value we can derive exactly. The fixtures now use it as an input and compare at 1e-7. |
| 6 | Rep APR: £1,200, 1 year, equal monthly capital; VAA 69.74% | Verified | CONC App 1.2.5R(1)(k), (l)(i), (o); 1.2.6R(3)(f) (≥1 dp, round half up). Recomputed: BC 28.891%, VAA 69.7438% (published 69.7%). The Virgin guide's 18.9% is an *effective* rate, not a representative APR, so the fixture row was relabelled. |
| 7 | VAA Reward+ minimum | Verified | VM41106V1: greater of 2% of total balance / 2 × interest + 2 × default charges / £25, plus any annual card fee (£160) due. |
| 8 | s.75 £100–£30,000; s.75A >£30,000 with credit ≤£60,260 | Verified | s.75(3)(b), s.75A(6)(a)–(b). |
| 9 | DPC regulated from 15 Jul 2026, s.75 available, earlier agreements unregulated | Verified | FCA consumer page. PS26/1 was first published 11/02/2026. |
| 10 | s.95A 1%/0.5%, interest-forgone cap, >£8,000, fixed rate, excludes land/overdraft | Verified | s.95A(1)–(4). Also excluded: payments funded by payment protection insurance. |
| 11 | Nationwide 10% of the original loan (reserved ≥29 May 2013); trackers and SMR/BMR unlimited | Verified | The tracker exemption covers trackers reserved on or after 2 May 2014. Legacy products (1 Feb 2001–28 May 2013) get £500/month. |
| 12 | Nationwide ERC tiers (2019) | Verified (medium) | The 23 Jul 2019 notice matches tier for tier, for products reserved after 8 Oct 2014, as % of the outstanding amount on redemption. Nationwide's intermediary page says partial overpayments are charged only on the excess over the allowance, which the £400 fixture assumes. The tiers are still not current, so keep ERC as a per-mortgage input. |
| 13 | HSBC 10% of outstanding, annual reset; 1% × remaining years, daily; 5% cap on 10y | Verified | The cap applies in years 1–5 of a 10-year fix. HSBC does not publish a worked example. |
| 14 | 2026/27 thresholds and rates | Verified | HMRC employer rates page: P1 £26,900, P2 £29,385, P4 £33,795, P5 £25,000, PGL £21,000; 9% and 6%. The employer special-rules page gives "Plan 1 £700 weekly → £16", consistent with rounding down 16.44. |
| 15 | P2 threshold held at its 2026-27 level for 3 years from Apr 2027 | Verified | Budget 2025 §3.2. |
| 16 | P2 interest 1 Sep 2026–31 Aug 2027 | Verified | P2 interest page (updated 6 Apr 2026): 4.1% at ≤£29,385; 7.1% at ≥£52,885, capped at 6%; £40,000 → 5.46%. The what-you-pay page agrees (P1/P4/P5 4.1%, PGL 6%). |
| 17 | Reg Z 1026.53 excess highest-APR first; deferred interest in the last 2 cycles | Verified | 1026.53(a), (b)(1)(i). |
| 18 | US APR = periodic rate × periods | Verified | 1026.14(b). |
| 19 | CFPB withdrew 2024 BNPL interpretive rule 12 May 2025 | Verified | CFPB BNPL page. |
| 20 | QM prepayment penalty ≤2% years 1–2, ≤1% year 3, none after | Verified | 1026.43(g)(2), read via LII because the CFPB page truncates and eCFR is bot-blocked. |
| 21 | CCD2 from 20 Nov 2026; BNPL and <€200 in scope; 1%/0.5% fixed-rate only | Verified (medium, secondary) | EUR-Lex still returns an empty page. The Commission page confirms BNPL and sub-€200 scope. The Art 29 text, read via gesetze.legal (German), confirms fixed-rate only, 1%/0.5%, an optional ≤€10,000/12-month threshold, overdraft and insurance exclusions, and the interest-forgone cap. The 20 Nov 2026 application date rests on search excerpts only. |

**What changed in this file:**

- **Answer:** added the CONC 6.7.4R fixed-instalment carve-out, and noted that the £1,200 limit is an assumption used when the limit is unknown.
- **Finding 4 (Virgin):** replaced "equals" with "matches to 1e-7", and recorded that the 7 dp rate is an issuer input.
- **Finding 5:** labelled Virgin's 18.9% correctly as an effective rate.
- **Fixtures:** `uk/card-rate-forms` now takes the published 17.4793858% as input, with a 1e-7 tolerance. `uk/representative-apr` now expects Virgin 18.9, not 18.95: the 7 dp rate gives 18.9499998%, which rounds to 18.9.
- **`allocation_policy`:** added the fixed-instalment carve-out, and a note that VAA Reward+ publishes a minimum-first, instalment-aware order (`issuer_custom`).
- **Fixture warning:** in `uk/persistent-debt`, the VAA case sits exactly on the boundary (principal = interest), so pence rounding decides PD18. Pin the rounding mode in the fixture.
