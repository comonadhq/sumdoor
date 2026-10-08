# R14 — Envelope budgeting reference models (YNAB / Actual) incl. multi-currency

**What:** how YNAB and Actual Budget handle income assignment, the "to be budgeted" pool, credit cards, overspending and rollover, targets, periods, API shapes and multi-currency. **Why:** G1 and B22 need these mechanics settled before D30/D54/D59/D60 become schema and doors. **How:** I read YNAB's help centre, its OpenAPI spec v1.87.0 and its API changelog, and Actual's docs and source at commit `5240d5b` (`master` on 2026-10-07, five days after the v26.10.0 release; it is not the release tag). Everything was read on 2026-10-08.

## Answer
Both products run zero-based envelopes on **calendar months**, in **one currency**, with a **single pool** of unassigned money (YNAB *Ready to Assign*, API field `to_be_budgeted`; Actual *To Budget*). Positive envelope balances roll forward. They differ on overspending and cards:
- **YNAB** splits overspending by how it was paid. Cash overspending comes out of next month's pool; credit overspending becomes card debt. Each card gets its own payment envelope automatically, and money moves into it on every funded card purchase.
- **Actual** takes all overspending out of next month's pool, unless an envelope has its "rollover overspending" flag on, in which case the negative balance carries forward. Actual has no card envelopes: a card is an on-budget account with a negative balance.

**Neither supports multi-currency budgets.** YNAB says to use one plan per currency, joined by a manual "Currency Transfer" category. Actual "does not support multi-currency" and offers a rule that converts amounts at a fixed rate. D54/D59's per-currency pools therefore have **no prior art**: they are YNAB's plan-per-currency inside one space. G1 must still define what happens when spending in one currency is charged to an envelope in another.

**For Nech:** months only in V1; YNAB's card envelopes and cash/credit overspend split; Actual's opt-in negative rollover and "hold for next month"; each money movement stored as its own record (as YNAB does); targets as a superset of both.

## Findings
**YNAB**
1. **The pool.** Ready to Assign is fed by inflows categorised *Inflow: Ready to Assign* (month `income` in the API). Assigning more than you have makes it negative ("Assigned too much"), and new income covers the shortfall first. When you assign into future months, the live figure sits in the furthest-future month. ([glossary](https://support.ynab.com/en_us/ynab-glossary-a-guide-BJd80SORq), [negative RTA](https://support.ynab.com/en_us/when-ready-to-assign-is-negative-an-overview-HylZA0zCc); 2026-10-08)
2. **Rollover.** Positive balances carry forward and Assigned resets to 0. Negative balances reset to 0:
   - cash overspending (red) comes out of next month's pool;
   - credit overspending (yellow) is added to the card balance and shows as underfunded in its payment envelope;
   - a mix of cash and card counts the cash first.
   There is no option to carry a negative balance: "Cash overspending will always be deducted." ([rollover](https://support.ynab.com/en_us/when-the-month-rolls-over-a-guide-rkyyd6qC9), [overspending](https://support.ynab.com/en_us/overspending-in-ynab-a-guide-ryWoxEyi); 2026-10-08)
3. **Credit cards.**
   - Each card gets an automatic Credit Card Payment category.
   - A funded card purchase moves its amount from the spending category into that category; paying the card is a transfer that uses it up.
   - Manual assignment is needed for the balance on the card when it was added, for balance transfers and for past credit overspending.
   - A card in credit (positive balance) stops the automatic moves.
   - A payment from an account outside the plan is recorded as an inflow to Ready to Assign.
   - The API will not let a transaction be categorised to a payment category.
   ([cards](https://support.ynab.com/en_us/handling-credit-cards-overview-ry7cNub1s), [payments](https://support.ynab.com/en_us/credit-card-payments-a-guide-r1_506Q1j); 2026-10-08)
4. **Targets.**
   - Cadence: weekly, monthly, yearly or custom. There is no fortnightly ("biweekly") option. YNAB's workarounds are a weekly "Set aside another…" target at half the amount, which over-asks in months where the target day occurs five times, or a monthly target of the annual total ÷ 12.
   - Behaviour: "Set aside another…" (full amount every period), "Refill up to…" (top up to the amount), or "Have a balance of…" (custom targets only).
   - Editing a target changes every month. Refunds do not count towards it.
   - Card targets: "Pay Specific Amount Monthly" or "Pay Off Balance by Date" (writable through the API since v1.83, 2026-04-14).
   - API fields: `goal_type` ∈ {TB, TBD, MF, NEED, DEBT}, `goal_needs_whole_amount`, `goal_cadence`/`goal_cadence_frequency`, `goal_day`, `goal_target_date`, `goal_under_funded`. Targets became writable in v1.78 (2026-02-25); v1.86 (2026-07-01) added `goal_frequency`; v1.87 (2026-09-17) keeps DEBT targets on loans.
   ([targets](https://support.ynab.com/en_us/how-to-use-targets-rk5kkI9ks), [paired targets](https://support.ynab.com/en_us/paired-targets-BJJI8rdC5), [changelog](https://api.ynab.com/); 2026-10-08)
5. **Periods.** Months only. YNAB's answer to pay-day timing is to "get a month ahead" by assigning into future months. ([month ahead](https://support.ynab.com/en_us/getting-a-month-ahead-HJidy13C5); 2026-10-08)
6. **API.**
   - REST paths under `/v1/plans/{plan_id}` (they were `/budgets` until v1.79, 2026-03-05).
   - `PATCH /months/{month}/categories/{id}` changes **only** `budgeted`, in milliunits (int64).
   - `money_movements` and `money_movement_groups` are read-only. Each records a move between two categories, or between a category and Ready to Assign.
   - Changes can be fetched incrementally using `server_knowledge` (delta requests).
   - Rate limit: 200 requests per hour, rolling.
   ([OpenAPI](https://api.ynab.com/papi/open_api_spec.yaml); 2026-10-08)
7. **Multi-currency.** A plan has a single `currency_format`. The guide (updated 2026-07-09) says to use one plan per currency, with every account in a plan in that currency. To convert, record an outflow from the source plan (categorised to "Currency Transfer"), then an inflow to Ready to Assign in the destination plan that factors in "the exchange rate and any fees". ([multi-currency](https://support.ynab.com/en_us/using-multiple-currencies-in-ynab-a-guide-SyBF6PHno); 2026-10-08)

**Actual Budget**
8. **Formulas** (`envelope.ts`):
   - `leftover = budgeted + spent + (prevCarryover ? prevLeftover : max(prevLeftover,0))`
   - `to-budget = income + prev to-budget + prev buffered + Σmin(0, prev leftover)[carryover off] − budgeted − buffered`, where `buffered` is the manual hold if one is set, otherwise the total of income categories set to auto-hold (`buffered-selected`)
   - Income means transactions in income categories. Only on-budget accounts count (`base.ts`).
   ([envelope.ts@5240d5b](https://github.com/actualbudget/actual/blob/5240d5b051ac0a994dd2ed05cf6fbe64a9d3b013/packages/loot-core/src/server/budget/envelope.ts); 2026-10-08)
9. **Rollover.** "All overspending is automatically taken out of next month's To budget amount." A per-category **Rollover overspending** flag keeps the negative balance in the category instead (used for reimbursables and debt). It is stored per month (`carryover-<id>` in each month's sheet), but setting it in the UI applies it "for all future months". **Hold for next month** moves money from this month's To Budget into next month's, and can be undone. Income categories can be set to auto-hold. ([budgeting](https://actualbudget.org/docs/budgeting); 2026-10-08)
10. **Credit cards.** A card balance is negative and reduces the on-budget total. Purchases are categorised to funded envelopes; payments are uncategorised transfers. Carried debt goes in one "<Bank> Card Debt" category per card (in a "Credit Card Debt" group) with Rollover overspending on, and you budget the minimum payment each month. ([credit cards](https://actualbudget.org/docs/budgeting/credit-cards), [carrying debt](https://actualbudget.org/docs/budgeting/credit-cards/carrying-debt); 2026-10-08)
11. **Templates** (experimental) are `#template` lines in category notes: fixed amounts, "up to" caps, "by date" saving (with repeat and "spend from" options), periodic (every N days, weeks, months or years, including fortnightly), a percentage of income, schedule-linked, average, copy and remainder. `#goal` judges progress on the balance, and templates can be given priorities. ([templates](https://actualbudget.org/docs/experimental/goal-templates); 2026-10-08)
12. **Periods.** Months only. Requests for pay periods and custom month start days are all closed. #975, #4060 and #5849 were closed by Actual's bot, which auto-closes feature requests with a "needs votes" label so people can still vote on them (#5849 on 2025-10-04). #6087 was closed after a contributor pointed it to #5849, and #8220 was closed as a duplicate. Two WIP PRs were closed without merging: #5730 "Enable budget planning by pay periods" (2025-12-02) and #8555, custom budget cycle feasibility docs (2026-07-27). The `FeatureFlag` type has no pay-period flag. ([#5849](https://github.com/actualbudget/actual/issues/5849), [prefs.ts](https://github.com/actualbudget/actual/blob/5240d5b051ac0a994dd2ed05cf6fbe64a9d3b013/packages/loot-core/src/types/prefs.ts); 2026-10-08)
13. **API.** A Node library, not REST: `getBudgetMonth(month)`, `setBudgetAmount(month, categoryId, value)`, `setBudgetCarryover(month, categoryId, flag)`, `holdBudgetForNextMonth(month, amount)`, `resetBudgetHold(month)`. Amounts are integers (12345 = 123.45). ([API reference](https://actualbudget.org/docs/api/reference); 2026-10-08)
14. **Multi-currency.**
    - The docs say Actual is "currency agnostic and does not support multi-currency". The workaround uses experimental rule templating to multiply amounts by a fixed FX rate.
    - The `currency` flag (`defaultCurrencyCode`) only "affect[s] how amounts are displayed".
    - Issue #1132 still had activity in 2026-09.
    - *Secondary:* a contributor proposal keeps a single base-currency budget, adds a currency per account, and uses a manual FX table.
    ([multi-currency](https://actualbudget.org/docs/budgeting/multi-currency), [Currency.tsx](https://github.com/actualbudget/actual/blob/5240d5b051ac0a994dd2ed05cf6fbe64a9d3b013/packages/desktop-client/src/components/settings/Currency.tsx), [#1132](https://github.com/actualbudget/actual/issues/1132), [proposal](https://github.com/tlesicka/actual-budget-multicurrency-todo); 2026-10-08)

## Implications for Nech
1. **Period (G1).** V1 budgets run on calendar months. Store `budgets.period` as a month start date (or a `daterange`), so a custom start day can come later. Pay cycles are handled with a per-pool **hold** plus weekly and fortnightly target cadences.
2. **Pool formula (D54/D59).** Per currency and month: `tbb(c,m) = income(c,m) + tbb(c,m−1) + held(c,m−1) − cash_overspend(c,m−1) − assigned(c,m) − held(c,m)`. The pool may go negative ("Assigned too much"), and new income in that currency covers the shortfall first.
3. **Overspend (G1).**
   - Classify overspending as cash or credit by the kind of account it was paid from.
   - Cash overspending reduces the next month's pool in the envelope's currency.
   - Credit overspending shows as underfunding on the card envelope.
   - Add `envelopes.carry_negative` (Actual's flag: stored per month, applied from the chosen month onwards) for reimbursables and debt.
4. **Cards (B22/B22b).**
   - Automatically create a `card_payment` envelope for each credit account, in the account's currency.
   - A funded card purchase writes a system movement into it; a `cc_payment` transfer (D46) uses it up.
   - The opening balance needs a manual assignment.
   - Map YNAB's two card targets onto B22b payoff plans.
   - Under D60, pending card spend moves money into the card envelope as well.
5. **Movements (D59 entities).**
   - Turn `envelope_assignments` into movement records with `from_envelope_id`/`to_envelope_id` (null = pool), `group_id`, `actor` and `source ∈ {user, card_auto, rollover, template, agent}`, keeping D59's FX fields.
   - Doors: `budget_month_get`, `envelope_assign`, `envelope_move`, `pool_hold`, `envelope_carry_negative`.
   - The YNAB importer converts milliunits to minor units (÷10 for 2-decimal currencies).
6. **Targets (D60).** `target jsonb {behaviour: set_aside|refill|have_balance, cadence:{unit, every}, due_day, target_date, amount_minor}`, plus card and loan kinds. This covers both YNAB's `goal_type` and Actual's periodic and by-date templates.
7. **Cross-currency spend (D59 gap, needs an owner decision).**
   - Problem: a EUR card purchase charged to a GBP envelope breaks the per-currency balance identity (Σcash_c = tbb_c + Σavailable_c) in both currencies.
   - Recommendation: a per-currency-pair **FX float**, following YNAB's card-envelope pattern. The spend moves the GBP amount into a "GBP→EUR" float; a real transfer (`transfers`, `fx_spread_minor`) settles it, and any residual is reported as an FX difference.
   - The alternative is to forbid cross-currency spend.
   - YNAB's own pattern settles at the amount actually received, not at a snapshot rate.
8. **B22 sizing.** The new work is automatic card envelopes, the FX float and holds. If B22 overruns, apply the planned split (envelopes in W3, goals in W4).

## Unresolved
- Whether YNAB moves money into the card envelope for pending/uncleared transactions. The help articles do not say, and this affects D60. Checking needs a YNAB account.
- YNAB's exact Ready to Assign arithmetic (starting balances, future months) is only described in words. Confirming it needs a sandbox plan.
- The v1.87.0 spec confirms that neither `CategoryBase` nor `AccountBase` has a field linking a card to its payment category. How an importer should pair them (presumably by name in the Credit Card Payments group) needs a live token to check.
- Actual's templates and Budget Automation are experimental and may change.
- **Owner decision:** FX float or forbid cross-currency spend (G1).

## Sources
- YNAB help: [glossary](https://support.ynab.com/en_us/ynab-glossary-a-guide-BJd80SORq), [negative RTA](https://support.ynab.com/en_us/when-ready-to-assign-is-negative-an-overview-HylZA0zCc), [rollover](https://support.ynab.com/en_us/when-the-month-rolls-over-a-guide-rkyyd6qC9), [overspending](https://support.ynab.com/en_us/overspending-in-ynab-a-guide-ryWoxEyi), [cards](https://support.ynab.com/en_us/handling-credit-cards-overview-ry7cNub1s), [payments](https://support.ynab.com/en_us/credit-card-payments-a-guide-r1_506Q1j), [targets](https://support.ynab.com/en_us/how-to-use-targets-rk5kkI9ks), [paired targets](https://support.ynab.com/en_us/paired-targets-BJJI8rdC5), [month ahead](https://support.ynab.com/en_us/getting-a-month-ahead-HJidy13C5), [multi-currency](https://support.ynab.com/en_us/using-multiple-currencies-in-ynab-a-guide-SyBF6PHno)
- YNAB API: https://api.ynab.com/ ; https://api.ynab.com/papi/open_api_spec.yaml (v1.87.0)
- Actual docs: [envelope](https://actualbudget.org/docs/getting-started/envelope-budgeting), [budgeting](https://actualbudget.org/docs/budgeting), [credit cards](https://actualbudget.org/docs/budgeting/credit-cards), [carrying debt](https://actualbudget.org/docs/budgeting/credit-cards/carrying-debt), [templates](https://actualbudget.org/docs/experimental/goal-templates), [API](https://actualbudget.org/docs/api/reference), [multi-currency](https://actualbudget.org/docs/budgeting/multi-currency)
- Actual source @5240d5b: `envelope.ts`, `base.ts`, `prefs.ts`, `Currency.tsx`; issues #975, #1132, #4060, #5849, #6087, #8220; PRs #5730, #8555
- Secondary: https://github.com/tlesicka/actual-budget-multicurrency-todo

## Verification
**Date:** 2026-10-08. **Method:** I opened each cited primary source myself. For YNAB I read the help-centre article bodies from the page data, the OpenAPI spec v1.87.0 and the changelog at api.ynab.com. For Actual I read the docs pages, the raw source at `5240d5b`, and the GitHub API records for the issues and PRs. **Result:** 10 verified, 1 corrected, 0 refuted. None of the corrections changes the Answer or the Implications.

| # | Claim | Verdict | Evidence / change |
|---|---|---|---|
| 1 | YNAB rollover: positive carries; negative resets to 0; cash overspend comes out of next month's RTA; credit overspend shows as Underfunded on the card's payment category; no way to carry a negative balance | **Verified** | The rollover article says so, including the FAQ answer "No. Cash overspending will always be deducted from Ready to Assign when the month rolls over." The overspending article confirms that a cash/credit mix counts the cash first. |
| 2 | YNAB creates a payment category per card; funded card purchases move money into it; opening balance, balance transfers and past credit overspending need manual assignment | **Verified** | The cards article says this, and adds "Additional payments" as a manual case. It also says a card with a positive balance stops the automatic moves. |
| 3 | YNAB API v1.87.0: `/v1/plans/{plan_id}` (renamed from `/budgets` in v1.79, 2026-03-05); PATCH month category changes only `budgeted` (int64 milliunits); money movements are read-only; `goal_type` is one of TB/TBD/MF/NEED/DEBT; 200 requests/hour | **Verified** | All confirmed in the spec and the changelog. Money movements expose GET only (added in v1.78). The rate limit is 200 per hour per token over a rolling window. |
| 4 | YNAB targets: weekly/monthly/yearly/custom; Set aside / Refill / Have a balance; no fortnightly cadence (workaround: weekly at half) | **Verified** | The targets article says so. Finding 4 now names YNAB's second workaround (monthly at annual ÷ 12) and the five-occurrence over-ask. |
| 5 | YNAB multi-currency: one plan per currency, every account in that currency, manual "Currency Transfer" outflow and an RTA inflow that factors in the exchange rate and fees | **Verified** | The guide says so (published 2026-07-09). Its travel section also says to record foreign card spend at the converted amount the bank shows. A web search found no 2026 change. |
| 6 | Actual `to-budget` and `leftover` formulas | **Verified** | Confirmed in `envelope.ts` at `5240d5b`. Finding 8 now spells out that `buffered` is `buffered-selected`: the manual hold, or the auto-hold total when no manual hold is set. |
| 7 | Actual: all overspending comes out of next month's To Budget unless Rollover overspending is set; hold for next month; auto-hold | **Verified** | The budgeting doc says so. Finding 9 now notes that the flag applies "for all future months". |
| 8 | Actual has no card payment category; card debt is tracked in a "Card Debt" category with rollover overspending on | **Verified** | The credit-cards and carrying-debt docs say so. Finding 10 now says there is one "<Bank> Card Debt" category per card. |
| 9 | Actual is "currency agnostic and does not support multi-currency"; fixed-rate rule-templating workaround; `currency` flag is display-only | **Verified** | The multi-currency doc says so. `Currency.tsx` at `5240d5b` says currency settings "affect how amounts are displayed". |
| 10 | Actual has months only; pay-period requests auto-closed; #5849 closed 2025-10-04; #8555 closed 2026-07-27; no pay-period feature flag | **Corrected** | The dates and the `FeatureFlag` list are right. But not every issue was auto-closed: #6087 was closed as completed after a pointer to #5849, and #8220 as a duplicate. An earlier WIP PR, #5730 "Enable budget planning by pay periods", was also closed unmerged on 2025-12-02. Finding 12 is rewritten. |
| 11 | Actual API: a Node library with `getBudgetMonth`, `setBudgetAmount`, `setBudgetCarryover`, `holdBudgetForNextMonth`, `resetBudgetHold`; amounts are integer minor units | **Verified** | The API reference lists all five signatures. It says amounts are integers ("$120.30 would be 12030"). |

**Other changes**
- Provenance: `5240d5b` is `master` on 2026-10-07, not the v26.10.0 tag. It diverges from the tag by 496 commits ahead and 25 behind.
- Unresolved: the spec settles the "no explicit card-to-payment-category link" question: no such field exists. How to pair them still needs a live token.
- Implication 3 now says how Actual's carry flag is scoped.
