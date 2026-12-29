# 0013 — The Sankey is an allocation view that balances: net allocation per account class, "From savings/credit", "Kept in accounts" and "Refunds" nodes; essential means fixed commitments; `flow_type` precedence is fixed, sign-aware and ends at the user's override; the basis is accrual with a cash toggle

- **Status:** Proposed · lands B15 (`flow_type` precedence and refund rule B10/B14)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D27 (essential = fixed commitments), D28 (card purchase is spend at purchase date; card payment is a transfer; cash view), D42 (allocation bands), D46 (`flow_type` precedence; refunds never income), D50 (I3b balancing; `effective_date` basis), D41 (Recharts fallback behind `SankeyProps`)
- **Amended:** 2026-10-08 by DZ-72 — Context evidence restated without reference to another codebase or product; no decision changed
- **Builds on:** 0003 (minor units), 0012 (`effective_date`, FX at effective date), 0015 (transfer kinds and the derived spread)
- **Landed:** in part · B15 — B10/S3 defines the §D4 precedence and §D5 refund test. B14/S4 (DS-237) applies both on Ledger writes. Reports and budgets read the same purchase ID. The snapshot uses the purchase rate. B15 owns the report Doors and allocation view. B15/S1 (DS-322) tests §D1, §D2, §D5 and §D6 in `apps/api/src/services/insights/`. The results for both bases balance to the minor unit in each P10 month. The cash view reports a gap without Statement evidence. B15/S2 (DS-323) keeps direct reads as the default (§D7). Whole months with complete coverage can reuse signed contributions after a Ledger revision check. The report balances the selected period once (§D2). B15/S3 (DS-324) implements the two layouts in `packages/ui/src/sankey/` (§D7). The gallery test compares both graphs, keyboard actions and masked tables. The server test checks the initial HTML. B15/S4 (DS-325) exposes `reports.sankey` on all four Doors. Both layouts show the same allocations and coverage. A drill requires `transactions.read` and a link from the same Space, period and basis. B15/S5 (DS-326) uses the same bands for Home, cash flow and spending by Category. Each period has its own coverage. Cash flow omits the implied FX estimate. B15/S6 (DS-327) tests the six report Doors against §D1, §D2 and §D6. The prompt gives the coverage reason before amounts. A smaller graph keeps both totals and the balance at each intermediate node. B15 complete (B15/S7: DS-328 compares the October CSV on both bases with the six reports, the drill, both charts and their tables). For §D3 and §D4, the precedence tests cover confirmed Recurring series. Ledger and Enrichment still pass `series: null`. For §D6, the tests supply Statement purchases. Ledger does not yet supply that link to the report. Without evidence, the cash view reports `statement_gap`.
- **Context:** Insights · Ledger · Enrichment

## Context

**What:** the one chart the owner asked for — "all expenses as a Sankey, separated into regular important payments, credit-card commission and irregular spending" — defined so that its left and right totals are equal, a card payment never appears twice, a refund never looks like income, and every band has one computable rule. **Why:** a ledger that marks a Transfer with a boolean flag has no pair, no kind and no band, so its reports sum floats over every unflagged row and cannot balance; the first plan drew income → bands with no balancing node, so months with a card-funded deficit had no source and surplus months had node heights that lied; the critique also found the refund path falling through to the income column. **How:** fix the band taxonomy, add the three balancing nodes (I3b), pin a precedence ladder for `flow_type` that is sign-aware, make the refund rule part of MVP, and render through one `SankeyProps` contract that two implementations honour.

Evidence:

| Fact | Where | Consequence |
|---|---|---|
| A Transfer flagged by a boolean has no pair, no kind and no band | ADR 0015 | the report layer reads `transfers` pairs and `kind`, never a flag |
| On a card Account, an inflow that is not a card payment (Plaid PFC `TRANSFER_IN`, transaction code `bill payment`) is a refund or cashback and maps to no spend category | Plaid `/transactions/sync` fields; the Plaid adapter's category mapping (B13) | a card refund has no category to inherit — the refund rule must key on sign and account class |
| Salt Edge `fees_and_charges` includes `taxes`; `mode = fee` marks institution fees | research digest (Salt Edge v6) | the fee signal must exclude taxes or council tax becomes "credit-card commission" |
| A Sankey link has non-negative width, so a negative category net cannot be drawn as an outflow band | R11 prior art | negative nets fold into an income-side node |
| Owner wording: "regular important payment (eg rent, council tax etc), credit card commission and irregular spending" | brief | the three bands the owner named, plus the two allocation bands and the residual |

Decision sentences: D42 "Income → Essential regular / Discretionary irregular / Fees & interest / Savings & investing / Debt principal; only current↔current moves and card payments hidden; spend totals exclude allocation bands"; D50 "I3b ('From savings/credit' source, 'Kept in accounts' sink, Refunds node); `effective_date` basis"; D46 "precedence: kind → provider fee signal → recurring importance → category default → uncategorised; user override terminal; refunds net against category, never income"; D27 "fixed commitments by default … groceries/transport default irregular; `flow_type` overridable per category and per recurring series".

## Decisions

### D1 — The Sankey is an allocation view with fixed columns

Implements D42. Column 1 **sources**: income categories (salary, pension, benefits, dividends withdrawn to cash, other income), "Refunds" (§D2) and "From savings/credit" (§D2) when non-zero. Column 2 **bands** in fixed order: Essential regular · Discretionary irregular · Fees & interest · Savings & investing · Debt principal · Kept in accounts. Column 3 categories; column 4 top Merchants with the tail folded into "Other". Spend totals ("you spent £X") sum Essential, Discretionary and Fees & interest only; Savings & investing and Debt principal are allocations, not spend. The view is per period (month, quarter, year, custom) in the Space's Base currency at effective-date rates (ADR 0012 D4).

### D2 — I3b: Σ sources = Σ sinks for every rendered period

Implements D50. For each destination account class *c* ∈ {savings, investment, debt principal} the band value is the **net allocation** `in_c − out_c` over the period, computed from Transfer pairs (ADR 0015) whose legs cross classes; a negative net renders as a source node "From savings/credit" of that magnitude instead of a negative band. The residual `Σ sources − Σ bands` renders as the sink "Kept in accounts" (surplus) and, when negative, is already covered by "From savings/credit" so the two never co-exist with the same sign. A category whose net after refunds is negative folds its absolute value into the income-side node "Refunds". Account↔account moves within one class and every `cc_payment` pair are invisible. `transfers.fx_spread_minor` sums into one Fees & interest node labelled "Implied FX cost (est.)". The invariant is asserted on every `reports_sankey` response: `sum(sources) == sum(sinks)` in minor units, exactly.

### D3 — Essential means fixed commitments; defaults live on the category and are outflow-only

Implements D27. The global category seed gives `flow_type_default = essential_regular` to rent and mortgage, council tax and property taxes, utilities, insurance, childcare and school fees, loan and card payments' interest lines, and confirmed subscriptions; groceries, transport, dining and shopping default to `discretionary_irregular`; bank, card, FX and ATM fees and interest paid default to `fees_interest`. `flow_type_default` applies to **outflows only**; an inflow in the same category (interest earned, cashback) is `income` by §D4's ladder. A Recurring series overrides its members through `importance` once `user_confirmed` (`essential` → `essential_regular`; `subscription` → `essential_regular`, because D27 lists confirmed subscriptions as fixed commitments; `income` → `income`; `transfer` → hidden from committed spend); a User overrides one row with `flow_type_override`, which is terminal.

### D4 — `flow_type` precedence (I6)

Implements D46. Evaluated top-down; the first match wins; the result is stored on the row as `flow_type` and recomputed by `ledger.enrich` when an input changes, except when `flow_type` is in `locked_fields`.

| # | Signal | Result |
|---|---|---|
| 1 | `flow_type_override` set by the user | that value (terminal) |
| 2 | `kind ∈ {transfer, cc_payment, cash_advance, balance_transfer, loan_payment, cash_withdrawal}` | `transfer` (hidden; allocation bands come from the pair, §D2) |
| 3 | `kind = loan_interest`, or a provider institution-fee signal: Plaid PFC `BANK_FEES_*`, Salt Edge `mode = fee` or `fees_and_charges.{provider_fee, service_fee, loans}` — never `taxes` | `fees_interest` |
| 4 | `kind = refund` (§D5) | `refund` (nets against the matched purchase's category) |
| 5 | Recurring series with `user_confirmed` and an `importance` | mapped as §D3 |
| 6 | outflow with `categories.flow_type_default` | that default |
| 7 | inflow | `income` |
| 8 | otherwise | `uncategorised` |

> **Amended 2026-12-24 by B10/S3 — the Salt Edge codes of row 3 (DS-246).** Replaced: “`fees_and_charges.{provider_fee, service_fee, loans}`”. Read `fees_and_charges.provider_fee`. The [Salt Edge v6 reference](https://docs.saltedge.com/v6/api_reference), read on 2026-12-24, describes `provider_fee` as “Banking fees”. It describes `service_fee` as “Photo studio services; laundry; repairs and restoration”, and `loans` as “Money lending”. A reader who trusted the old text would draw a laundry purchase as an institution fee. A User could also not move a loan repayment to `loan_principal` by its Category, because row 3 comes before row 6. The decision stays: only an institution fee gives the signal, and a tax code never gives it. Source: `packages/categories/src/flow-type.ts`.

### D5 — The MVP refund rule

Implements D46 and the binding correction. A positive amount on a liability Account that is not a `cc_payment` leg, or a positive amount at a Merchant with prior outflows in the Space within 180 days, becomes `kind = refund`. `ledger.enrich` tries to match it to a purchase (same Merchant, amount ≤ purchase, ≤ 90 days later); a matched refund takes the purchase's category and **its FX rate** (ADR 0012 D4), so the category net is exact and the rate difference is reported as FX gain/loss, never as spend or income; an unmatched refund nets against its category or the `refund` bucket. A refund is never `income`; a chargeback follows the same rule.

> **Amended 2026-12-24 by B10/S3 — which Kinds the rule can change (DS-247).** Replaced: “that is not a `cc_payment` leg”. A reader who trusted it would turn the positive leg of a `loan_payment` or a `balance_transfer` on a liability Account into a refund. The rule changes only a row whose Kind is `standard`. A row that is a `refund` keeps the same test, so a second run on the same facts gives the same answer. When the facts change and the test gives false, B14/S4 sets the Kind back to `standard`, unless `locked_fields` names `kind`. Each other Kind stays as it is. Source: `packages/categories/src/refund-hook.ts`.

### D6 — Accrual basis by default, cash basis by toggle

Implements D28 and D50. Default basis is `effective_date` (ADR 0012 D3): a card purchase is spend in the month it happened and the later card payment is a hidden `cc_payment` pair. The "cash view" toggle (`basis = cash`) attributes card-funded spend to the month the paying current Account's outflow posted (the `cc_payment` leg's effective date), pro-rata across the statement's purchases, and keeps the same bands and I3b. Both bases are one `reports_sankey(from, to, basis)` call; the toggle is a URL parameter (nuqs) and an MCP argument, never a client-side re-bucketing.

### D7 — One rendering contract, two implementations, derive-on-read

Implements D41. `SankeyProps { nodes, links, period, basis, mask, partial }` is exactly the JSON `reports_sankey` returns plus view state; week-one rendering is Recharts `<Sankey>` behind it, V1 is `d3-sankey` via `@visx/sankey` with `motion/react` paths keyed `source→target`; both honour `prefers-reduced-motion`, ship a `DataTableTwin` and `aria-label`, and render `partial` ("2 of 5 accounts synced", "history before <date> is incomplete") rather than a truncated graph. Queries derive on read from `transactions` + `transfers` until `rollups_monthly` is justified (I15, fog: >50k rows per Space).

## Consequences

- Easier: the chart's totals are provably equal; "where did my money go" has one computable answer that Claude gives through the same door; a refund stops inflating income.
- Harder: every report query joins `transfers` to class the legs; the refund matcher needs Merchant resolution (B18) before it is good — until then unmatched refunds net against the `refund` bucket.
- Forbidden: a synthetic fee row; a band computed from `category` alone; `flow_type_default` applied to an inflow; `taxes` as a fee signal; a client-side basis switch; a Sankey with unequal totals.
- Migrations: B10 (`categories.flow_type_default` outflow-only, seeds), B14 (`kind` enum incl. `refund`, `flow_type_override`, `ledger.enrich` precedence), B15 (report queries, `reports_sankey`).
- Tests: `packages/ledger/flow-type.test.ts` — one case per §D4 row plus the sign-aware pair (interest earned → `income`, interest paid → `fees_interest`); `refund-rule.test.ts` — card refund, debit chargeback, matched vs unmatched, FX rate reuse; `apps/api/src/services/insights/sankey.test.ts` — I3b property over P10's three real months including the card-funded deficit, same-class move invisible, `cc_payment` invisible, implied FX node present; `basis.test.ts` — accrual vs cash on one statement cycle; `packages/e2e/sankey.spec.ts` — renders from CSV, drill, mask, partial banner, screenshot pair (D64).

> **Amended 2026-12-24 by B10/S3 — the home of the precedence tests (DS-93).** Replaced: “`packages/ledger/flow-type.test.ts`” and “`refund-rule.test.ts` — card refund, debit chargeback, matched vs unmatched, FX rate reuse”. A reader who trusted it would look for the precedence in `packages/ledger`, which holds no Flow type derivation. The test `I6_flow_type_precedence` is `packages/categories/src/flow-type.test.ts`. It holds one case for each row of §D4, the sign-aware pair and the refund hook. The match of a refund to its purchase and the reuse of its FX rate are service tests of B14/S4.

## Alternatives considered

- **Income vs spend only, allocations hidden.** Rejected: the owner wants to see savings and debt principal as destinations; hiding them makes surplus months unexplained.
- **Allocation bands without balancing nodes** (first plan). Rejected: a card-funded deficit has no source; node heights lie.
- **Booked-date or cash-only basis.** Rejected: the owner asked for card spend as expense at purchase date (D28); cash is a toggle.
- **Refunds as income.** Rejected: inflates income and spend symmetrically; every competitor review lists it as a hate.
- **Category tree encoding the band** (no `flow_type` axis). Rejected: the same category is essential for one person and discretionary for another; the axis is per Space.
- **Custom d3 Sankey first.** Rejected for week one (D41): Recharts gives a correct chart in a day; the contract makes the swap invisible.

## Open questions

- Fog — cash-basis rendering of a statement that spans two months and partial payments; default: pro-rata by purchase amount.
- Fog — first-time explanation of "Kept in accounts"; default: tooltip "money that stayed in your current accounts this period".
- P10 — whether the Refunds node or the matched-purchase netting reads better on the owner's data; default: netting, node only for the unmatched remainder.
