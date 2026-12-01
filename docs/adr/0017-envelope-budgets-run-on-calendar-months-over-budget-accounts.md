# 0017 — Envelope budgets run on calendar months over Budget Accounts; each currency's pool and Envelopes stay backed by that currency's budget cash, cross-currency value is Conversion due until a real conversion settles it, Card payment Envelopes are funded on read, and overspend closes cash first

- **Status:** Proposed · lands B22
- **Date:** 2026-10-08
- **Deciders:** Alex (owner; decided by delegation 2026-10-08)
- **Implements:** D30, D54, D59, D60, DZ-73 (G1, #152)
- **Amends:** 0015 — §D1's "Neither leg counts in spend, income, Envelopes or the Sankey's category columns" becomes "Neither leg counts in spend, income or the Sankey's category columns; a Transfer's budget effect follows ADR 0017 D3"
- **Builds on:** 0003, 0012, 0013 (refund rule, ADR 0013 D5), 0015, 0016
- **Context:** Budgets & Goals (owner) · Ledger · Credit & Loans · Recurring & Calendar

> **Amended 2026-10-21 by B03/S1 — the delegated decisions are cited as decision-log rows.** This record cited `D73` as a plan decision. The plan table of `docs/product/decision-log.md` §1 ends at D72, so a reader who trusted it looked for a plan decision that does not exist. Each citation now reads `DZ-73`, the decision-log row, as ADR 0010 D8 asks. Source: B03/S1, PR #296, the `adr citations` leg.

## Context

**What:** the residual semantics of B22's envelope budgets that D30, D54, D59 and D60 left open — the period, which Accounts a budget counts and from when, what a Transfer does to a pool or an Envelope, how a credit card's payment money is set aside, what happens to overspend at month close, and how money assigned or spent across currencies stays honest. **Why:** a budget whose pool and Envelopes do not add up to the cash behind them tells the owner they can spend money they do not have; per-currency pools (D54, D59) have no reference model to copy, card payments are a Transfer that must still use up set-aside money (D28), and B22 cannot write schema or Doors until each case has one answer. **How:** calendar months with an undoable Hold; an explicit `budget_accounts` membership with a frozen opening; one rule per Transfer shape; Card payment Envelope funding derived on read; a cash-first month close; a derived Conversion due per currency pair, settled only by a real conversion or an explicit unwind; and one invariant, I22, that a property test holds on every write.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| The envelope models users already know run zero-based on calendar months, in one currency, with one pool of unassigned money that may go negative ("Assigned too much") and that new income covers first; positive balances roll forward | [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md) Answer, Findings 1–2, 5 | calendar months (§D1); one pool per currency with the same negative rule (§D2, §D6) |
| Cash overspend comes out of next month's pool; credit overspend is card debt shown as underfunding on the card's payment money; a cash and credit mix counts cash first; one model offers a per-Envelope option to carry a negative for reimbursables and debt, and setting it applies to all future months | [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md) Findings 2, 9 | §D5's cash-first close; carrying lives in dated windows so a closed month never changes |
| A card gets its own payment Envelope; a funded card purchase moves money into it; the opening debt, balance transfers and past credit overspend need a manual assignment; a card in credit stops the moves; a payment from an account outside the budget is an inflow to the pool | [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md) Finding 3, Implication 4 | §D4 derives funding on read; §D2 keeps opening debt out of the pool; §D3's outside → card and `balance_transfer` rows |
| No reference model budgets two currencies in one plan: users keep one plan per currency joined by a manual "currency transfer" whose inflow carries the rate and fees actually paid, or convert at a fixed rate | [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md) Findings 7, 14, Implication 7 | §D6: value crossing currencies is owed until a real conversion settles it at the amount received; never a fixed rate |
| Pay-day timing is handled by holding money for next month — by hand or per income source — never by a non-calendar period; pay-period requests in the trackers were closed unbuilt | [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md) Findings 5, 9, 12 | §D1's Hold and auto-hold; payday-anchored periods stay fog |
| Multi-currency budgets are the third most-voted envelope request (343 votes) and payday periods have 113; people want to know whether the current account covers bills before payday, and a per-card "payment set aside"; Transfers must never consume Envelopes | [R11](https://github.com/comonadhq/sumdoor/blob/research/community-wishlists/docs/research/community-wishlists.md) Answer items 2–4; Implications (B22) 1–4 | §D6 is where Sumdoor differs; §D8 subtracts bills before the next income and card-due shortfalls; §D3 |
| In April 2021, 77.6 % of UK employee jobs were paid monthly, 11.6 % weekly, 9.3 % four-weekly and 1.5 % fortnightly (provisional) | ONS, Annual Survey of Hours and Earnings, ad hoc table "Proportion of all employee jobs with weekly, fortnightly, four-weekly and monthly pay periods in the UK, April 2021" | calendar months fit most Users; weekly and four-weekly pay is met by week cadences counted from `anchor_date` and by auto-hold (§D1) |

Decision sentences (DZ-73): "B22 follows ADR 0017, which amends the budget clause of ADR 0015 D1. Periods: one Budget per calendar month for every pool; activity falls in its Effective-date month; paydays use the undoable Hold and auto-hold; targets gain `anchor_date`; payday-anchored periods are fog. Budget Accounts: checking, savings, ewallet, cash and credit_card are included by default; only their rows while included count. Transfers are never spend or income. Card payment Envelopes: one per card; funding is derived on read. Month close: cash overspend (counted first) and Unbudgeted reduce next month's pool; credit overspend becomes underfunding; negatives carry only inside `envelope_carry_windows`. Currencies: D59 rates stay; converted assignments and cross-currency activity open a derived Conversion due, settled oldest first by a real conversion or unwound by `budgets_conversions_settle`. I22: per currency, always, budget cash = pool + held + Envelopes + Unbudgeted ± Conversion due. Safe to spend = standard Envelopes + negative pools − bills before next income − card-due shortfalls, in base."

Terms this record introduces (glossary rows follow it): **Budget Account** (an Account a budget counts), **budget cash** (per currency, Σ over asset Budget Accounts of opening + counted rows, plus the credit balance of any card in credit), **Hold** (pool money set aside for next month), **Unbudgeted** (counted activity no Envelope holds), **Card payment Envelope** (`kind = card_payment`), **Conversion due** and **Conversion difference** (§D6).

## Decisions

### D1 — A Budget is one calendar month for every pool; pay-day timing is a Hold

Implements D30, DZ-73. `budgets.period` is the first day of a calendar month: one Budget per month covers every currency pool, and a counted row falls in the month of its Effective date (D50). `tbb_pools.held_minor` is the Hold — money taken out of this month's pool and added to next month's, undoable (`budgets_hold`, event `budget.held` with `undo`). Auto-hold is `spaces.settings.budget_auto_hold`, a list `[{series_id, from_day}]` with `from_day` 1–31 (default 15) and the list empty by default: an income row that belongs to a listed `importance = income` Recurring series and whose Effective date is on or after its `from_day` is held for the next month and shown as "Held for <month>"; earlier rows stay in their own month. Target cadence becomes `{unit: week|month|year, every, anchor_date}`; the monthly ask for a week cadence counts the real occurrences from `anchor_date` that fall in that month, so a four-weekly bill asks for two or three amounts, never a fixed 4.33. Payday-anchored periods are fog (DF-34, §Open questions).

### D2 — Budget Accounts are an explicit membership with a frozen opening

Implements D30, D54. `budget_accounts(space_id, account_id unique, currency char(3), status included|outside, joined_period date, opening_minor bigint, left_period date null)`, each column with its purpose:

| Column | Purpose |
|---|---|
| `currency` | the pool the Account backs, copied because Budgets never joins Ledger tables |
| `status` | `outside` records the User's answer so Sumdoor stops asking |
| `joined_period` | the first counted month |
| `opening_minor` | the balance at the close of the day before `joined_period`, frozen |
| `left_period` | the first month no longer counted |

Accounts of kind `checking`, `savings`, `ewallet`, `cash` and `credit_card` default to `included`; every other kind can never be included. Only rows on included Accounts whose Effective date falls in [`joined_period`, `left_period`) count anywhere in budgets; Budgets reads them through Ledger's `budgetRows` read contract, never a table join. The opening comes from Ledger's `balanceOn(accountId, date)` read contract on the Effective-date basis; when it answers `not_available`, the join sheet asks the User for the balance on that date and the Account stays `outside` until it is given.

An asset opening, or a card's credit balance (−owed), enters the pool of its currency. A negative asset opening shows "Overdrawn at start" on the pool and new inflow covers it first; "Track as a debt" instead opens a `standard` Envelope with an open carry window (§D5) that holds the negative amount. A card's opening debt never touches a pool: it shows as Card payment underfunding (§D4). Setting `left_period` takes that Account's budget cash out of its pool. A relinked Account keeps its row (same `account_id`, ADR 0014 D1); deleting the Account or the Space cascades.

### D3 — What counts, and what a Transfer does (amends ADR 0015 D1)

Implements D28, D60, I3, I16 as reworded here. A row counts when it is on an included Budget Account inside its window (§D2) and is `posted`, or `pending` while `spaces.settings.budget_pending_counts` is true (D60); `excluded` and `needs_review` rows never count. A counted row goes to:

| Row | Effect |
|---|---|
| positive, `flow_type = income` | pool `inflow` in the Account's currency, or held under §D1 |
| `kind = refund` | its matched purchase's Envelope (I6, ADR 0013 D5) |
| `kind = adjustment` | pool `inflow` when positive on an asset Account; otherwise Unbudgeted |
| any other non-Transfer row | the Envelope holding its Category in the Account's currency, else the one in base currency, else Unbudgeted (`envelope_id` null) |

A Transfer is never spend or income; its budget effect follows its legs:

| Legs | Budget effect |
|---|---|
| both counted, same currency | none |
| `cc_payment` | `card_payment` activity on the card's Card payment Envelope, up to the amount owed before the payment; any excess has no effect |
| cross-currency between Budget Accounts | a `conversion` movement (§D6); a cross-currency `cc_payment` is a conversion followed by a payment |
| asset Budget Account → an Account outside the budget (`loan_payment`, or a `transfer` or `cash_withdrawal` to an outside Account) | `transfer_out` activity on the Envelope whose `account_id` is the destination, else Unbudgeted |
| card → outside | as card spend on the linked Envelope, else Unbudgeted |
| outside → asset Budget Account; the inflow leg of a `cash_advance` | pool `inflow` |
| outside → card | none, except the part that puts the card in credit, which is pool `inflow` |
| `balance_transfer` between Budget cards | no pool effect; Sumdoor suggests moving the set-aside between the two Card payment Envelopes |

`envelopes.account_id` links a `standard` Envelope to an outside Account (a loan, a pension, a savings Account kept out of the budget), so planned payments into it use that Envelope. Unlinking a Transfer, a Duplicate candidate merge, a relink supersession and an Import batch undo re-derive every effect above; nothing is written that a re-derivation would have to compensate.

### D4 — Card payment Envelopes are funded on read

Implements D28, DZ-73. One `card_payment` Envelope per included `credit_card` Account, in its currency, with `account_id` = the card, created when the card joins; it holds no Categories. Funding is derived on read per Envelope per month: the part of spend charged to an Envelope with available money that raised the card's debt. A card's running balance is its opening plus its counted rows, ordered by `effective_date` then id. Spend while the card is in credit is cash, not funding. A refund on the card reduces the funding the purchase's Envelope gave that card. Pending rows count per D60.

Available = assigned + funding − `card_payment` activity + rollover; underfunded = owed − available, shown as "£X of £Y set aside". The suggested target is the statement balance by its due date, read from the `card_due` occurrences (B20). No funding row is stored.

### D5 — Month close takes cash overspend first; carrying a negative needs a window

Implements DZ-73. For each Envelope at month close, O = max(0, −available). The cash part is min(O, cash-paid activity), where cash-paid means rows on asset Budget Accounts or on cards in credit, taken first; for a Card payment Envelope all of O is cash. The cash part, and Unbudgeted's cash net, reduce next month's pool in that currency. The credit part resets to 0, because it is already card underfunding. Positive balances roll forward.

`envelope_carry_windows(envelope_id, from_period, to_period null)`: inside a window the whole negative carries in the Envelope and card spend charged to it is fully funded. No window exists by default. Switching carrying off sets `to_period` to the last closed period, so editing a window never changes a closed month. An Envelope → pool movement may take an Envelope below zero only inside a window.

### D6 — Value that crosses currencies is Conversion due until a real conversion settles it

Implements D54, D59, DZ-73. D59's rates stay: a converted assignment snapshots `fx_rate`/`fx_rate_date` at assignment, and cross-currency activity converts at the Effective-date rate. Assignment defaults to the Envelope's own pool; the assign sheet fills same-currency targets first and converts only when the User asks.

Each converted assignment and each cross-currency activity row opens Conversion due — from the funding currency (the pool's for an assignment, the Envelope's for activity) to the cash currency (the Envelope's for an assignment, the Account's for activity), at the row's two amounts. Conversion due is derived per ordered currency pair and never stored.

A cross-currency Transfer between Budget Accounts writes one `envelope_assignments` row with `source = conversion` (`from_currency`/`from_amount_minor` sent, `currency`/`amount_minor` received, `transfer_id`). On read it settles open Conversion due in its direction, oldest first, with `allocate()` for a partial settlement (ADR 0003 D2); books the difference between the received amount and the due amounts as Conversion difference in the destination pool; and moves any excess pool → pool at the realised amounts. `budgets_conversions_settle` writes `source = settlement`: it unwinds Conversion due at its opening amounts — the cash-currency pool pays and the funding-currency pool is released — with no rate. Budgets never reads `transfers.fx_spread_minor` (I2).

### D7 — I22: each currency's budget is backed by that currency's budget cash

Implements D54, DZ-73. New invariant `I22_budget_backed_per_currency` (model §3): for every currency c, at every moment,

budget cash_c = pool_c + held_c + Σ Envelopes_c + Unbudgeted_c + Conversion due out of c − Conversion due into c

where budget cash is Σ over included asset Budget Accounts of opening + counted rows, plus the credit balance of any card in credit; Envelopes and Unbudgeted enter at their cash-backed amount, so the credit part of a negative balance (§D5) is left out, because it already shows as card underfunding (§D4). A property test drives random sequences of every §D3 row shape, assignments, Holds, closes, windows and settlements and asserts the identity after each step.

### D8 — Safe to spend and the states budgets render

Implements D30, D59. Safe to spend = Σ available of `standard` Envelopes + Σ min(0, pool) − unpaid occurrences due before the next income series (`card_due` left out) − Σ per card max(0, unpaid `card_due` before the next income − that card's Card payment available), every amount in base currency at the report-date rate. States: `empty` before the first Budget; `partial` (`needs_reauth`, `consent_expired`, `sync_failed`, `test_status_expired`, `history_shallow`) with the detail "n of m Budget Accounts"; `not_available` with reason `missing_rate` for a row with no rate (I10). Never 0 in place of a missing value.

### D9 — Doors and events

Implements D21. Scope `budgets.read`: `budgets_list`, `budgets_status`, `budgets_safe_to_spend`, `budgets_accounts_list`, `budgets_conversions_list`. Scope `budgets.write`: `budgets_upsert`, `budgets_assign`, `budgets_move`, `budgets_hold`, `budgets_accounts_set`, `budgets_conversions_settle`, `budgets_carry_negative`. Events: `budget.account_changed`, `budget.held` and `envelope.carry_changed` (audit band, with `undo`); `envelope.assigned` carries `source` `user|template|agent|conversion|settlement`.

## Consequences

- Easier: the pool, the Envelopes and the Accounts agree in every currency, so the owner's GBP and EUR budgets can be trusted separately; a card payment never reads as spend and a funded card purchase never needs a second step; re-deriving after a relink, merge or import undo is free because funding and Conversion due are computed, not stored.
- Harder: card funding and Conversion due are ordered folds over a month's rows and must stay inside the widget p95 (DZ-74); the join sheet needs an opening when Ledger has none; month close needs the cash/credit split per Envelope.
- Forbidden: a `card_auto` or `rollover` movement; a stored funding row; card debt entering a pool; a fixed or snapshot rate settling Conversion due; Budgets reading `transfers.fx_spread_minor`; a negative carried outside a window; a window edit that changes a closed month; a period other than a calendar month; a Budgets query joining a Ledger table instead of a read contract; Safe to spend rendering 0 for `not_available`.
- Migrations (B22): `budget_accounts`; `envelope_carry_windows`; `envelopes.kind` `standard|card_payment` and `envelopes.account_id`; `envelope_assignments.source` `user|template|agent|conversion|settlement` with `transfer_id`; `tbb_pools` stores only `held_minor`; target `anchor_date`; `spaces.settings.budget_auto_hold`. B14/S3 publishes the Ledger read contracts Budgets consumes (`balanceOn`, `budgetRows`). The Budget line stays derived.
- Rewording owed by the fold: ADR 0015 gains `Amended by: 0017 — §D1's budget clause`; model I3 and I16, the `envelope_assignments` row and §8.1, and `REVIEW.md`'s money checklist follow §D3 and §D6.
- Tests that prove it: `apps/api/src/services/budgets/__tests__/i22-budget-backed.property.test.ts` (§D7); `transfer-effects.test.ts`, one case per §D3 row; `card-funding.test.ts` (funded, unfunded, card in credit, refund, pending per D60); `month-close.test.ts` (cash first, Card payment overspend as cash, Unbudgeted cash net, window on and off, closed month unchanged by a window edit); `conversion-due.test.ts` (assignment and activity, oldest-first partial settlement with `allocate()`, Conversion difference, `budgets_conversions_settle` unwind); `auto-hold.test.ts` (`from_day` boundary, earlier rows stay); `safe-to-spend.test.ts`; pgTAP `budget_accounts.test.sql` and `envelope_carry_windows.test.sql` (grants, FORCE RLS, cross-Space isolation); B22/S10's goldens over three owner months.

## Alternatives considered

- **Payday-anchored periods now.** Rejected: one period serves every pool, and pools in different currencies have different paydays; 77.6 % of UK jobs are paid monthly; Hold, auto-hold and `anchor_date` cover the rest. Kept as fog.
- **One base-currency budget with every Envelope converted.** Rejected: an EUR Envelope would be backed by GBP cash at a rate nobody paid (D54, D59).
- **Forbid cross-currency assignment and spend.** Rejected: the owner's EUR card charging GBP Envelopes is the common case.
- **Settle Conversion due at the snapshot or a fixed rate.** Rejected: it invents money; the gap between due and received is real and is booked as Conversion difference.
- **A stored funding movement on every card purchase.** Rejected: every unlink, merge, supersession and import undo would need compensating rows; a derived fold is idempotent.
- **Card opening debt as a negative pool.** Rejected: every new card holder would start "Assigned too much"; underfunding states the debt truthfully.
- **All overspend out of next month's pool.** Rejected: credit overspend is already card debt and would be counted twice.
- **A per-month carry flag that applies forward.** Rejected: editing it would change closed months; windows with `to_period` do not.
- **Count every Account.** Rejected: investment, pension and loan balances are not spendable cash.
- **Read `transfers.fx_spread_minor` to settle conversions.** Rejected: it is a derived reporting figure (I2), not budget cash.

Sources: [R14](https://github.com/comonadhq/sumdoor/blob/research/envelope-budgeting-models/docs/research/envelope-budgeting-models.md), [R11](https://github.com/comonadhq/sumdoor/blob/research/community-wishlists/docs/research/community-wishlists.md) and the ONS ASHE April 2021 pay-period table. The YNAB help-centre articles R14 records (rollover, overspending, credit cards, multiple currencies) are cited only as market facts — what a User arriving with a YNAB export (B31) expects — never as a design source (ADR 0001 D5).

## Open questions

- Fog (DF-34) — payday-anchored periods (a fixed day with a weekend rule, the last working day, "the 28th or the last Friday, whichever is earlier", every N weeks). Default: calendar months with Hold, auto-hold and `anchor_date`. Decide after M4, if the owner's use or beta requests show Hold and auto-hold are not enough, through a new G ticket; targets, Goals, Conversion due and rollups would then need re-basing across pools with different paydays.
