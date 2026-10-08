# R11 — Community pass on transfers, multi-currency, calendar and envelope wish-lists

**What:** a ranked list of what users expect, and the traps they hit, in transfers, multi-currency, bills calendars, envelopes and subscription detection. Sources: five subreddits, Actual Budget's tracker and vendor help centres. It also covers Actual's Payee Locations feature and the negative-value limit of its Sankey.
**Why:** to fix acceptance criteria for B20, B22 and B28 before their W3/W4 briefs are written.
**How:** about 70 Reddit threads with top comments (read through the Arctic Shift archive, because reddit.com blocks crawlers), plus Actual issues, releases and docs, and vendor help pages. Ranking order: measured votes, then how many communities raise the point, then Reddit scores (archive snapshots, so lower bounds). All read 2026-10-08.

## Answer

Five demands account for most of the pain:

1. **Recurring detection the user controls.** B20 needs suggest → confirm with memory of rejections, a quiet default and an off switch, several series per merchant, and loud overdue and skip states. Monarch already has a review-and-approve flow; its users still complain about being "nagged" to review, so suggest → confirm on its own is not enough.
2. **Bills feeding the budget and a cash forecast.** People want card statement amounts and the paying account, and to know whether the current account covers bills before payday. This needs B20 balance projection and B22 safe-to-spend net of committed bills.
3. **Multi-currency budgets.** Third most-voted request on Actual (343 👍). YNAB, Monarch and PocketSmith all fall short. D54/D59 put Nech ahead; the remaining risk is display and conversion.
4. **Payday-anchored periods.** Actual #975 has 113 👍. G1 must decide this before B22.
5. **Transfers recognised automatically.** Actual's second most-voted request (384 👍). B14 covers this. The traps are workarounds that delete a leg, and counterparts guessed from the payee name.

For B28, Payee Locations shows that remembered places work best as **opt-in, user-captured, space-scoped** data. Outside the three blocks asked about, the Sankey (B15) also needs attention: Actual shows that negatives and transfer cycles break it. ADR-0013's I3b handles negatives. Cycles still need netting before layout, because both of Nech's renderers fail on them: stable Recharts 3.10.1 (the D41 fallback) recurses until the stack overflows, and `d3-sankey` (the V1 renderer in ADR-0013 D7) throws `"circular link"`.

## Findings

1. Monarch's top recurring threads are complaints. "Can 'recurring' just be turned off?" has 89 points and 52 comments, and its top comment has 92. "How is the recurring merchants feature so bad?" has 86. [1v5eibr](https://www.reddit.com/r/MonarchMoney/comments/1v5eibr/), [1vtntd8](https://www.reddit.com/r/MonarchMoney/comments/1vtntd8/), [1thao5y](https://www.reddit.com/r/MonarchMoney/comments/1thao5y/) (2026-10-08).
2. Monarch: "each merchant can only have one recurring transaction linked to it". Merchant renaming breaks series. Copilot instead allows several recurrings per merchant, with amount-range and date filters. [Monarch help](https://help.monarch.com/hc/en-us/articles/4890751141908-Tracking-Recurring-Expenses-and-Bills), [1vlnepu](https://www.reddit.com/r/MonarchMoney/comments/1vlnepu/), [1w2m0ah](https://www.reddit.com/r/MonarchMoney/comments/1w2m0ah/), [Copilot](https://help.copilot.money/en/articles/5327632-multiple-recurrings-for-the-same-merchant) (2026-10-08).
3. On Lunch Money's board, "Mark a recurring item as not expected" has 206 votes. It was marked planned in 2023 and is back under review in 2026. "Turn off automatic detection" has 46 votes, with "hundreds of irrelevant suggestions" quoted. Monarch hid past-due items ([1sah978](https://www.reddit.com/r/MonarchMoney/comments/1sah978/)); its help page now shows them as "Red with an X". Monarch's help page also describes a Recurring Review flow that presents detected merchants "for review and approval before they are considered recurring items", with notifications by default. The top thread (1v5eibr) objects to exactly this: "constantly being nagged by the software to review". [LM skip](https://feedback.lunchmoney.app/recurring-items/p/mark-a-recurring-item-as-not-expected-for-current-month), [LM off](https://feedback.lunchmoney.app/recurring-items/p/turn-off-automatic-recurring-item-detection) (2026-10-08).
4. A Monarch staff post on bill due dates ([17v9qs9](https://www.reddit.com/r/MonarchMoney/comments/17v9qs9/)) drew these asks: real statement amount, autopay status, paying account, and an alert when projected cash would drop below a threshold. Monarch's Bill Sync covers credit cards, mortgages and other loans (no utilities), via Spinwheel; it "relies on US credit bureau data" and is "not available for Canadian customers". Actual's Projected Balances request has 140 👍. Snoop (UK) warns "if your bills may not be covered". [Bill Sync](https://www.monarch.com/blog/introducing-bill-sync), [actual#517](https://github.com/actualbudget/actual/issues/517), [Snoop](https://snoop.app/how-it-works/) (2026-10-08).
5. Bills inside the budget:
   - Actual: "show upcoming transaction" has 89 👍 and "calendar view" has 65 👍.
   - r/ynab users write due days into category names (thread with 90 comments).
   - Emma has "Committed Spending", and Copilot counts recurrings as already spent.
   - Sources: [actual#1534](https://github.com/actualbudget/actual/issues/1534), [actual#1928](https://github.com/actualbudget/actual/issues/1928), [1pxiej1](https://www.reddit.com/r/ynab/comments/1pxiej1/), [Copilot FAQ](https://help.copilot.money/en/articles/10244751-recurrings-faq) (2026-10-08).
6. Timing traps:
   - A direct debit taken on the 30th instead of the 1st lands in the wrong month ([1nky5ea](https://www.reddit.com/r/ynab/comments/1nky5ea/)).
   - People paid on the 25th can't tell which month a bill belongs to ([1izims7](https://www.reddit.com/r/ynab/comments/1izims7/)).
   - Price rises are noticed only through targets ([1hdevbk](https://www.reddit.com/r/ynab/comments/1hdevbk/), 186 points).
   - Payday periods: Actual #975 "Change first day of month" has 113 👍. Emma has payday periods, but its weekend rule is only before/after; users ask for "28th or last Friday, whichever is earlier". [actual#975](https://github.com/actualbudget/actual/issues/975), [Emma](https://community.emma-app.com/t/new-budgeting-period-option/7127) (2026-10-08).
7. Multi-currency by app:
   - Actual: "Budget/Category Currencies" has 343 👍 and has been vote-tracked since June 2023 (Actual auto-closes feature requests under the `needs votes` label and ranks them by 👍, so "closed" there does not mean built).
   - YNAB: officially, one plan per currency plus a manual "Currency Transfer" category.
   - PocketSmith: no cross-currency transfer budgets, two decimal places only, and sorting by unconverted amounts.
   - Monarch: shows 1,000 JPY as "$1,000", with no plans to change.
   - Sources: [actual#1132](https://github.com/actualbudget/actual/issues/1132), [YNAB](https://support.ynab.com/en_us/using-multiple-currencies-in-ynab-a-guide-SyBF6PHno), [PocketSmith](https://learn.pocketsmith.com/multi-currency/6a6X8SseDBfyRznV6vJTS3/multi-currency-an-overview/6a6X8SseDAA5o85oTGHWtJ), [Monarch](https://help.monarch.com/hc/en-us/articles/360048393552-International-Accounts-and-Currency) (2026-10-08).
8. Transfers:
   - Actual #1628 (384 👍): the "rule + delete" workaround silently loses money when one leg syncs first, and fees or FX break exact matching.
   - YNAB guesses the counterpart from generic payee names and creates four rows for one transfer ([1pfqtwb](https://www.reddit.com/r/ynab/comments/1pfqtwb/)).
   - Monarch can't link the two legs ([1q561ze](https://www.reddit.com/r/MonarchMoney/comments/1q561ze/)).
   - Legs that post on different days spike net worth. Actual fixed this in 26.10 (#8829).
   - Sources: [actual#1628](https://github.com/actualbudget/actual/issues/1628), [26.10](https://actualbudget.org/blog/release-26.10.0/) (2026-10-08).
9. Cards and goals:
   - "Handle credit cards like nYNAB" has 58 👍 ([actual#1995](https://github.com/actualbudget/actual/issues/1995)).
   - Paying a card in full each month confuses a UKPF user ([1jrzw13](https://www.reddit.com/r/UKPersonalFinance/comments/1jrzw13/)).
   - "Transfer to savings shows in Ready to Assign" ([1hcptmt](https://www.reddit.com/r/ynab/comments/1hcptmt/)).
   - Monarch goals need a linked credit transaction ([1to8cfu](https://www.reddit.com/r/MonarchMoney/comments/1to8cfu/)) (2026-10-08).
10. UK subscriptions:
    - Monzo and Starling already list subscriptions (a 154-point comment).
    - PayPal hides the merchant ("paypal: £9.99"), and so does `apple.com/bill`.
    - Users want subscriptions kept in their real categories.
    - Sources: [1sfwymi](https://www.reddit.com/r/UKPersonalFinance/comments/1sfwymi/), [18gg28f](https://www.reddit.com/r/MonarchMoney/comments/18gg28f/), [1b8s7z4](https://www.reddit.com/r/UKPersonalFinance/comments/1b8s7z4/) (2026-10-08).
11. Actual Payee Locations (introduced in 26.4 via #6157, which also imports YNAB data; stable in 26.8):
    - Device GPS is saved on an explicit tap. The Save button is hidden within 500 m of an existing location, and one payee can have several.
    - A "Nearby" chip offers close payees, and "Forget" removes one. There is no management screen.
    - Mobile only, HTTPS only, and "never sent to any third party".
    - Feedback: a permission prompt on every entry (since moved behind the chip), denied permission that can't be recovered, and a race that cleared the typed amount.
    - YNAB's API exposes `payee_locations{latitude,longitude}`.
    - Sources: [docs](https://actualbudget.org/docs/transactions/payee-locations), [26.4](https://actualbudget.org/blog/release-26.4.0/), [26.8](https://actualbudget.org/blog/release-26.8.0/), [actual#6706](https://github.com/actualbudget/actual/issues/6706), [YNAB API](https://api.ynab.com/v1) (2026-10-08).
12. Actual Sankey:
    - Docs: "A Sankey chart cannot directly represent negative numbers".
    - Negative income was summed as positive (#7725).
    - A refund from another account was not netted (#8219).
    - Card spend "appears from nowhere" when transfers are hidden.
    - Both bug reports were closed as redirects to the feedback issue #1919, not as fixed. #7903 (merged 2026-05-19) changed handling of negative budgeting and positive spending.
    - An A→B→C→A transfer cycle crashed Recharts' `updateDepthOfTargets` (#9081). It surfaced the day after 26.10 added "show transfers" to the Sankey (#8780). The fix (recharts#7619, merged 2026-08-05) ships only in 3.11 canaries; stable 3.10.1 does not have it. Actual depends on `recharts ^3.9.2`.
    - `d3-sankey` throws `Error("circular link")` on any cycle, so a custom renderer does not avoid the problem.
    - Sources: [docs](https://actualbudget.org/docs/experimental/sankey-report), [actual#1919](https://github.com/actualbudget/actual/issues/1919), [actual#9081](https://github.com/actualbudget/actual/issues/9081), [Sankey.tsx history](https://github.com/recharts/recharts/commits/main/src/chart/Sankey.tsx), [releases](https://github.com/recharts/recharts/releases) (2026-10-08).

## Implications for Nech

Ranked expectations (E) and pitfalls (P), most important first.

**B20**
1. E: suggest → confirm. Add `recurring_series.status` values `suggested|dismissed`, a `recurring_rejections` table, and a space setting `recurring.detection = suggest|auto|off`. Suggestion notifications are off by default (B29). P: unconfirmed suggestions never appear on the calendar, and a dismissed suggestion never comes back (Monarch's review prompts are the top complaint).
2. E: several series per merchant, each with an editable match rule `{name_key, amount_min/max, day_window, account?}`. P: member transaction ids persist so a series survives B18 re-resolution.
3. E: `bill_occurrences.status` takes `expected|paid|paid_different|late|missed|skipped`, plus `override_amount_minor`. P: overdue items stay counted as "remaining".
4. E: card statement bills (amount, minimum, due date, paying account) from `card_statements` and Salt Edge `statement_cut_date`/`minimum_payment`. Add a 30/60-day projected balance per current account with a "may not be covered" alert.
5. E: a series carries `due_date` and `expected_charge_date`, and activity attributes to the due period (input to G1). Price-rise alerts come from `amount_changed`. An optional `contract_end_date` covers UK contracts.
6. E: income and standing orders appear on the calendar, plus a read-only ICS door. P: pass-through billers need amount clustering plus B19 receipts.

**B22** (inputs to G1/R14)
1. Keep D54/D59. P: show native and base amounts with the correct exponent, sort by base, and label converted assignments.
2. G1 chooses `budgets.period_rule`: calendar month plus hold-for-next-month, or a payday rule (fixed day with before/after adjustment, last working day, every N weeks).
3. E: envelope rows show the next due date and amount. Bill targets are suggested from series, with annual bills turned into a monthly amount. Safe-to-spend subtracts bills due before payday.
4. E: a per-card "payment set aside" (G1, reconciled with D28). P: transfers never consume envelopes. D60 goals never require tagging a transaction.

**B28**
1. Add `payee_locations(space_id, merchant_id|name_key, lat, lon, captured_at)` as a geo tier after provider coordinates and the merchant directory (D33). It applies to manual and cash entries, with a 500 m radius and several locations per payee.
2. E: ask for location only on a "Nearby" tap, provide a forget/manage list, and import YNAB `payee_locations` (B31). P: Google reverse-geocoding is a third-party disclosure and must appear on the B25 privacy page.

**Spillover:** B15/ADR-0013 nets flows per account-class pair before layout, with goldens for a cycle, negative income and a refund from another account. Never pass cyclic links to either renderer: Recharts ≥3.11 is canary-only on 2026-10-08 and skips back edges when computing depth, and `d3-sankey` (V1) throws on them. B14/ADR-0015 pairs legs regardless of arrival order, auto-links only a unique pair, never deletes a leg, and keeps in-transit legs from spiking net worth (B23).

## Unresolved

- Monarch's Productboard votes and YNAB's Geo Payees article render client-side; reading them needs a browser.
- The "budgeting app" searches on r/UKPersonalFinance and r/personalfinance timed out. UK evidence leans on narrower searches plus the Emma and Snoop docs.
- Reddit scores are snapshots, so the ranking is ordinal.
- Owner decisions for G1: the payday rule, how card set-aside fits D28, and a default for UK overdraft starting balances.

## Sources

- Reddit threads, all linked inline above (read via the Arctic Shift archive).
- Actual: [payee-locations](https://actualbudget.org/docs/transactions/payee-locations), [sankey](https://actualbudget.org/docs/experimental/sankey-report), releases [26.4](https://actualbudget.org/blog/release-26.4.0/), [26.8](https://actualbudget.org/blog/release-26.8.0/) and [26.10](https://actualbudget.org/blog/release-26.10.0/), and issues #517, #975, #1132, #1534, #1628, #1919, #1928, #1995, #6706, #7725, #8219 and #9081.
- Recharts: [Sankey.tsx history](https://github.com/recharts/recharts/commits/main/src/chart/Sankey.tsx), [releases](https://github.com/recharts/recharts/releases).
- Monarch: [recurring](https://help.monarch.com/hc/en-us/articles/4890751141908-Tracking-Recurring-Expenses-and-Bills), [currency](https://help.monarch.com/hc/en-us/articles/360048393552-International-Accounts-and-Currency), [transfers](https://help.monarch.com/hc/en-us/articles/360048393292-Transfers-and-Credit-Card-Payments), [Bill Sync](https://www.monarch.com/blog/introducing-bill-sync).
- YNAB: [multi-currency](https://support.ynab.com/en_us/using-multiple-currencies-in-ynab-a-guide-SyBF6PHno), [Geo Payees](https://support.ynab.com/en_us/geo-payees-on-mobile-a-guide-SJTbcVks), [API](https://api.ynab.com/v1).
- Copilot: [multiple recurrings](https://help.copilot.money/en/articles/5327632-multiple-recurrings-for-the-same-merchant), [recurrings FAQ](https://help.copilot.money/en/articles/10244751-recurrings-faq).
- Lunch Money: [skip](https://feedback.lunchmoney.app/recurring-items/p/mark-a-recurring-item-as-not-expected-for-current-month), [detection off](https://feedback.lunchmoney.app/recurring-items/p/turn-off-automatic-recurring-item-detection).
- [PocketSmith multi-currency](https://learn.pocketsmith.com/multi-currency/6a6X8SseDBfyRznV6vJTS3/multi-currency-an-overview/6a6X8SseDAA5o85oTGHWtJ).
- [Emma community](https://community.emma-app.com/t/new-budgeting-period-option/7127).
- [Snoop](https://snoop.app/how-it-works/).

## Verification

**Date:** 2026-10-08. An adversarial re-check opened each primary source directly: GitHub through the API, the Monarch help centre through its Zendesk API, Reddit through Arctic Shift, the YNAB OpenAPI spec, and the other vendor pages. **Result:** 13 verified, 1 corrected, 0 refuted.

| # | Claim | Verdict | What the source says |
|---|---|---|---|
| 1 | Actual #1628 384 👍, #1132 343 👍; 2nd and 3rd in `needs votes` | Verified | A search sorted by 👍 gives #496 (498), #1628 (384), #1132 (343), out of 819 labelled issues. |
| 2 | #975 113, #517 140, #1534 89, #1928 65, #1995 58 | Verified | All five counts match exactly. |
| 3 | Monarch: one recurring per merchant; missed items shown red with an X | Verified | The article (updated 2026-10-07) quotes both. It also documents a Recurring Review approval flow, which is now noted in Finding 3 and Answer 1. |
| 4 | Monarch: no conversion; 1,000 JPY shows as $1,000; no near-term plans | Verified | All three statements are quoted (article updated 2026-10-05). |
| 5 | YNAB: a separate plan per currency plus a "Currency Transfer" category | Verified | "We recommend creating a separate budget", and every platform tab says to create a "Currency Transfer" category. |
| 6 | PocketSmith: no cross-currency transfer budgets, two decimals, sorted by unconverted amount | Verified | All three are quoted. The page also caps amounts at 9,999,999,999.99 and allows one currency per account. |
| 7 | Lunch Money "not expected" item: 206 votes, planned 2023, unresolved | Verified | 206 votes; marked "planned" on 2023-08-16; now "under review" (2026-01-16, via a merged post). |
| 8 | Top r/MonarchMoney recurring threads ask to turn detection off over false positives | Verified (medium) | 1v5eibr has 89 points and 52 comments and was posted 2026-07-24. The OP objects to being "nagged… to review". The top comment (92) is a false-positive joke. |
| 9 | Actual Payee Locations: explicit Save, 500 m, several per payee, Forget, no management screen, mobile, HTTPS, no third parties, stable in 26.8 | Verified | The docs quote all of these. HTTPS is a browser secure-context rule. The 26.8 notes say "promotes … Payee Locations to stable". |
| 10 | YNAB API exposes payee locations captured on mobile | Verified | The spec has `PayeeLocation{latitude, longitude, payee_id, deleted}` and three `/payee_locations` endpoints. Coordinates are stored "with your permission" from the mobile apps. |
| 11 | Actual Sankey: no negatives; #7725; #8219 | Verified | The docs say so verbatim and both bugs read as claimed. Both were closed as redirects to #1919, not as fixed. |
| 12 | A transfer cycle crashes Recharts `updateDepthOfTargets`; the guard is only in 3.11 canaries | Verified | #9081's stack trace is in `Sankey.js updateDepthOfTargets`, and the maintainer confirmed a three-account cycle. recharts#7619 was merged 2026-08-05. Source diff: v3.10.1 (2026-07-25) has no `onPath` guard and v3.11.0-canary.0 has one. |
| 13 | Monarch Bill Sync covers only US cards and loans, via Spinwheel | **Corrected** | The post (2024-11-01) never says "US only". It says Bill Sync "relies on US credit bureau data" and is "not available for Canadian customers"; it covers cards, mortgages and loans but not utilities. Finding 4 is reworded. |
| 14 | Copilot: recurrings count as spent before posting; several per merchant via amount-range filters; no recurring income | Verified | The FAQ quotes the first and third points. Amount range and expected date come from the companion article on multiple recurrings. |

Also spot-checked and confirmed: the #1628 "rule + delete" caution (2026-09-16 comment) and the fee mismatch (2024-02-20); 26.10 #8829 (net worth across transfer dates) and #8780 (Sankey shows transfers); the #6706 feedback (permission re-prompt, unrecoverable deny, amount cleared with several nearby payees); Lunch Money "turn off detection" with 46 votes and its quote; Emma's before/after-only weekend rule; Snoop's "may not be covered" line; and Nech's D41 Recharts fallback in `docs/product/module-map.md` and ADR-0013 D7.

**What changed:**
- **Answer 1 and the B20 implication:** a rejected suggestion must stay dismissed and detection must have an off switch, because Monarch's existing review flow is itself the complaint.
- **Answer and Spillover (B15):** the advice to pin Recharts ≥3.11 is replaced. 3.11 is canary-only, and `d3-sankey` (V1) throws `"circular link"`, so netting before layout is required for both renderers.
- **Findings:**
  - Finding 4: Bill Sync scope is reworded.
  - Finding 7: #1132's "open" status is clarified.
  - Finding 12: adds the redirect closures, #7903, #8780 and the d3-sankey behaviour.
