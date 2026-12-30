# 0015 — A transfer is a pair of legs in `transfers` with a kind, matched inside type-specific windows; its FX spread is a derived column at the outflow's effective date and never a transaction; rejected pairs are remembered; a one-sided transfer gets a synthetic mirror

- **Status:** Accepted · B14
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D3 (one Account per currency; Wallets; FX at transaction date), D28 (card payment = transfer `cc_payment`), D42 (only same-class moves and card payments hidden), D45 (Revolut/Wise pockets in fixtures); binding corrections — derived `fx_spread_minor`, kinds, typed windows, rejected-pair memory, cash withdrawal, synthetic mirrors
- **Amended:** 2026-10-08 by DZ-72 — Context evidence restated without reference to another codebase; the `method` values are listed as Sumdoor's own; no decision changed
- **Amended by:** 0017 — budget effect of Transfers (D1; DZ-73)
- **Builds on:** 0003 (minor units), 0012 (`effective_date`, FX rates), 0014 (identity, supersession)
- **Landed:** B14 — B14/S1 (#687) stores the §D1 pair and checks both links at commit. It stores the §D3 score, signals and review state and the §D5 refusal by ordered Transaction IDs (DS-234). B14/S2 (#690) implements §D2 Kind and cash decisions, §D3 scoring and §D4 spread arithmetic in `@sumdoor/ledger/transfers` (DS-235). Both P8 precision and recall reached 100% on 29 labelled pairs. B14/S3 (#693, DS-236) writes both links under lock (§D1–D3), rebuilds the spread at the outflow Effective date (§D4), moves refusal keys with canonical IDs (§D5) and replaces mirrors (§D6). B14/S4 (DS-237) applies §D2 to both legs and their Splits. Unlink tests each credit for a refund again. B14/S6 (DS-239) exposes the review Doors for suggestions and pairs (§D1–D3), reads the spread and fees (§D4) and remembers rejection (§D5). B14/S7 (DS-240) completes the §D7 Door family. Tests link all six Kinds and compare both legs, fees, status, evidence and the FX estimate on all four Doors. B14/S8 (DS-321) tests §D1 to §D7 through replay and dashboard reads. B21/S9 (#734) checks §D4 and §D6 in Reconciliation. A real Transfer leg affects the Account balance. The derived spread and synthetic mirror do not.
  B21/S10 (#735, DS-273) checks §D4 to §D6. A rejected pair follows either leg through merge, supersession and relink.
  An open suggestion on that pair becomes rejected. Neither the spread nor the mirror receives a Reconciliation mark.
- **Context:** Ledger

> **Note 2026-12-29, B14/S8. Evidence for the B14 stamp.** PR #687 (`225a1f21`) checks both legs at commit (§D1).
> PR #690 (`99326690`) tests the Kinds and windows (§D2 and §D3). The P8 suite in `packages/ledger/src/transfers.test.ts` matched all 29 results.
> Precision and recall each reached 15/15 against a 95% minimum.
> PR #693 (`be0b2741`) stores the spread, moves refusals and replaces mirrors (§D4 to §D6).
> PR #698 (`b1779459`) derives refunds. PR #703 (`65981922`) preserves locks during Rule runs.
> PR #708 (`35b1b3c1`) adds review actions. PR #710 (`d73b36fe`) completes the four Doors (§D7).
> PR #713 (`89d57914`, DS-321) checks replay against 12 synthetic monthly statements. All 12 matched to the penny.
> The Revolut spread was 248 pence. The Wise spread was 158 pence after the fee at the outflow rate.
> Both arrival orders kept the same three Transactions. Without the original amount the estimate stayed unavailable.
> The mirror added 1000 minor units to the Account balance. Only the real replacement entered the Provider inputs.
> After rejection and replay, the review queue stayed empty. All four Doors returned the same IDs as the dashboard.

> **Note 2026-10-21, B03/S1 — forbidden words reworded.** The `forbidden-words` leg of `docs:check` refuses these words in docs prose (`docs/product/glossary.md` §Forbidden words). This record read `is excluded from the spread's own total`, `` `fee_txn_ids` entry ``, `excluded from reconciliation` and `Double-entry ledger`. It now reads `is left out of the spread's own total`, `` `fee_txn_ids` item ``, `left out of reconciliation` and `Debit-and-credit ledger`. The quoted decision sentence keeps its words, with `excluded` in a code span. No decision changed. Source: B03/S1, PR #296, the `forbidden-words` leg.

## Context

**What:** the owner's rule "if we move money between accounts it's not an expense" made precise for same-currency moves, Revolut/Wise conversions, card payments, cash advances, balance transfers, loan payments and ATM withdrawals — and what Sumdoor says about the money that disappears in a conversion. **Why:** a boolean flag or a hidden category cannot pair two legs, name a kind or explain a conversion; the first plan booked the conversion residual as a synthetic fee transaction, which breaks balance roll-forward, reconciliation and budgets by the spread every time, and measured the residual across two rate dates; a single ±4-day window and "exact amount" miss SEPA fees and SWIFT intermediary-bank fees. **How:** one pair table with a kind and a status, type-specific windows and tolerances, a spread that is a number on the pair computed at one rate date, a memory of rejected pairs that follows supersession, and a synthetic mirror for the one-sided case.

Evidence:

| Fact | Where | Consequence |
|---|---|---|
| A Transfer marked by a boolean or a hidden category has no pair, no kind, no window and no spread | ADR 0013 Context | a pair table (§D1) |
| Salt Edge marks `mode = transfer` and may carry `extra.transfer_account_name`; Plaid carries `TRANSFER_IN_*`/`TRANSFER_OUT_*` PFC and `transaction_code = transfer`; ATMs appear as `method = card_atm` / `transaction_code = atm` | research digest; `transactions.method` (`payment`, `card_purchase`, `card_atm`, `transfer`, `ach`, `wire`, `deposit`, `interest`, `fee`, `other`, `unknown`; `domain/model.md`, B07) normalised by each adapter | provider hints are bonuses, never the sole signal |
| Plaid card rows lack `original_amount`; Salt Edge carries `extra.original_amount`, `original_currency_code`, `exchange_rate` | research digest | a spread is "not available", never 0, when the original is absent |
| Owner holds Revolut and Wise pockets in GBP/EUR/USD and moves between them | D45 | cross-currency pairs are a daily case, not an edge |

Decision sentences (binding corrections): "`fx_spread_minor` is a derived column on `transfers` (both legs at the OUTFLOW effective-date mid rate; `= out_base − in_base − Σ linked real fee rows`), never a synthetic transaction; `fee_txn_ids[]` reference real provider fee rows only; reported as 'implied FX cost (est.)', `excluded` from balances/budgets/cash-flow"; "Transfer windows by type (same institution ≤ 1d, domestic ≤ 3d, cross-currency/international ≤ 7d); tolerance max(3%, per-currency floor) or delta explained by linked real fee rows"; "ATM → `cash_withdrawal` to a `kind = cash` account (synthetic mirror allowed) else category Cash / discretionary 'Cash (unallocated)'"; "kinds `cash_advance` (card → asset), `balance_transfer` (card → card)".

## Decisions

### D1 — `transfers` is the pair; both legs leave spend, income and budgets

Implements I2 and I3. `transfers(space_id, outflow_txn_id, inflow_txn_id, fee_txn_ids uuid[], kind, status auto|confirmed, fx_rate_date date, fx_spread_minor bigint NULL, score numeric, evidence jsonb)`; each leg's `transactions.transfer_id` points at the pair and its `kind` equals the pair's kind. Legs are in different Accounts of the same Space with opposite signs. Neither leg counts in spend, income, Envelopes or the Sankey's category columns (ADR 0013 D4 row 2); the pair feeds the allocation bands through the class of its destination Account (ADR 0013 D2). A split never carries its own transfer (I1).

Budget effect (amended by ADR 0017 D3): a Transfer is never spend or income. Between counted Budget Accounts in one currency it has no budget effect. A `cc_payment` uses up its card's Card payment Envelope up to the amount owed. A Transfer from an asset Budget Account to an Account outside the budget uses up the Envelope linked to that Account, or goes to Unbudgeted. Inflows from outside the budget reach the pool. A cross-currency pair is a conversion.

### D2 — The kind follows the source and destination classes

Implements D28 and the corrections.

| Source → destination | `kind` | Note |
|---|---|---|
| asset → liability (`credit_card`) | `cc_payment` | hidden everywhere (D42) |
| liability (`credit_card`) → asset | `cash_advance` | accrues from day one at the cash rate (ADR 0016 D2) |
| liability → liability | `balance_transfer` | opens a BT bucket on the destination (ADR 0016 D3) |
| any → `loan` / `mortgage` | `loan_payment` | interest recognised once on the loan Account (ADR 0016 D6) |
| ATM / `method = card_atm` / `transaction_code = atm` → `kind = cash` Account | `cash_withdrawal` | mirror may be synthetic (§D6) |
| same ATM signal, no cash Account in the Space | — (no pair) | `kind = standard`, category Cash, `flow_type = discretionary_irregular`, Sankey node "Cash (unallocated)" |
| anything else between own Accounts | `transfer` | same-class moves hidden; cross-class moves are allocations |

### D3 — Candidates are matched inside type-specific windows with explained deltas

Implements the corrections. A candidate pair has opposite signs, different Accounts, the same Space, and lies inside the window for its type: same Institution ≤ 1 day, domestic (same currency, different Institutions) ≤ 3 days, cross-currency or international ≤ 7 days, measured on `effective_date`. Same currency: amounts equal, or the delta is fully explained by linked real provider fee rows (`fee_txn_ids`, e.g. a Wise fee line, Salt Edge `mode = fee`) or is within the per-currency absolute floor (seed: GBP/EUR/USD 1.00; JPY 100). Cross-currency: both legs converted at the **outflow's** effective-date mid rate, `|in_base / out_base − 1| ≤ max(3%, floor)`. Score adds provider hints (`mode = transfer`, `extra.transfer_account_name`, `TRANSFER_IN/OUT_*`, `transaction_code = transfer`, the Space's own IBAN / sort code / last four digits in the descriptor). Auto-link only when the pair is unique on both sides and `score ≥ 0.9` (`status = auto`); otherwise a `transfer_suggestions(a_id, b_id, kind, score, evidence, status open|accepted|rejected)` row awaits the user. Rules land in `packages/ledger/transfers` as a pure scorer with goldens.

### D4 — The FX spread is a derived number at one rate date, never a row

Implements I2 and the first binding correction. For a cross-currency pair, `fx_rate_date = outflow.effective_date` and `fx_spread_minor = out_base − in_base − Σ base(fee_txn_ids)` with every term converted at that date's mid rate; it is stored on the pair, recomputed by `ledger.detect_transfers` when a rate or a fee link changes, and `NULL` ("not available") when either leg lacks a rate or the provider omitted `original_*`. It is reported under Fees & interest as "Implied FX cost (est.)" (ADR 0013 D2) and in the Trip's FX-fee total; it never enters a balance, an Envelope, a cash-flow total or a reconciliation. `fee_txn_ids` may reference only real provider rows; a fee row linked to a pair is `flow_type = fees_interest` and is left out of the spread's own total to avoid double counting.

### D5 — A rejected pair is remembered and follows the rows

Implements I5. "Not a transfer" writes `rejected_transfers(a_id, b_id)`; the scorer never re-suggests it; the memory moves with the rows across pending → posted supersession, relink merge and duplicate merge (ADR 0014 D2, D4, D7). `transfers_unlink` deletes the pair, restores both legs to `kind = standard` and re-runs enrichment on them; `transfers_reject` unlinks and remembers.

### D6 — A one-sided transfer gets a synthetic mirror

Implements the corrections and the Synthetic glossary term. A move whose other side is an unsynced or manual Account (a cash Account, a pension, an account the Provider does not cover) may be linked from one real leg: Sumdoor inserts the mirror leg on the other Account with `synthetic = true`, the opposite sign, the same `effective_date`, `provider_txn_id NULL` and `transfer_id` set. A synthetic row participates in that Account's balance and in reports, never in provider balance reconciliation and never in dedup tiers 1–4 (ADR 0014 D3); when the Account later syncs and a real row matches (tier 4 within ±3 days), the real row replaces the mirror and takes its links (ADR 0014 D7).

### D7 — The pair is a door family

Implements D21. `transfers_list`, `transfers_suggestions`, `transfers_link_pair(W)`, `transfers_unlink(W)`, `transfers_reject(W)`, `transactions_mark_transfer(W)`; the review queue (`/transactions?view=review`) shows transfer suggestions beside duplicates with the same evidence sentences and keys.

## Consequences

- Easier: monthly totals match statements to the penny; a Revolut conversion shows what it cost; a card payment can never be spent twice; a cash Account makes ATM withdrawals a budget line instead of noise.
- Harder: every adapter must persist `original_*`, `mode`, `method` and the bank's transfer hints (B13/B16 snapshot tests); the scorer needs goldens from the owner's data (P8) before thresholds are trusted.
- Forbidden: a synthetic fee transaction; a spread measured across two rate dates; a transfer flagged by a boolean or a category; a pair across Spaces or with same-sign legs; a `fee_txn_ids` item that is not a provider row; a synthetic row in reconciliation.
- Migrations: B14 (`transfers`, `transfer_suggestions`, `rejected_transfers`, `transactions.transfer_id`, `kind` enum values, `ledger.detect_transfers`).
- Tests: `packages/ledger/transfers.test.ts` — one case per §D2 row; windows (same-Institution next-day, SEPA with €0.50 fee, SWIFT with a $25 intermediary-bank fee linked as a fee row, Revolut GBP→EUR at 7 days); spread fixture against a hand-computed value and `NULL` when `original_*` is absent; I2 named test; P8 goldens with precision/recall pinned; `rejected-memory.test.ts` — survives relink and pending → posted; `synthetic-mirror.test.ts` — mirror created, balance moves, left out of reconciliation, replaced by the real row; `apps/api/src/services/ledger/no-synthetic-fees.test.ts` — count of transactions created by the transfer path with a fee category is zero.

## Alternatives considered

- **A boolean flag plus hidden categories.** Rejected: no pair, no kind, cannot explain a conversion.
- **Synthetic fee row for the spread** (first plan). Rejected: corrupts roll-forward, reconciliation and Envelopes by the spread on every conversion.
- **Debit-and-credit ledger.** Rejected: fights every provider sync; the pair plus a derived spread suffices.
- **One ±4-day window, exact match only.** Rejected: misses international wires and fee-bearing same-currency moves.
- **Auto-link everything above 0.6.** Rejected: false transfers are the top trust killer; suggestions with evidence cost one keystroke.
- **Schedule-derived principal/interest split on the paying leg for loans.** Rejected (ADR 0016 D6): double-counts lender-posted interest.

## Open questions

- Fog — per-currency absolute floors and the 3% ratio; default: seeds above until P8 goldens.
- R2 — which Salt Edge providers emit a separate fee row for conversions (Wise, Revolut) versus netting it; default: netted case shows as implied cost.
- Whether a `cash_withdrawal` without a cash Account should prompt to create one on first sight; default: a one-time suggestion in the review queue.
