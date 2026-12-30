# Daily changes in Net worth

Source: B23/S1 (#778), DS-224, DS-385, I7, I10, ADR 0003 D1 to D4 and ADR 0012 D2 to D4.

- [criterion:S1-CHANGE] Use the posted flows from the roll. Add a payment to Net worth as it reduces the amount owed. Convert each signed position at the report date. Round half to even before subtraction.
- [criterion:S1-RANGE] Sum each part over `(from, asOf]`. Splitting at any covered date preserves all four sums. Repeating the read gives the same bytes and leaves the inputs unchanged.
- [criterion:S1-COVERAGE] Compare the same Accounts in one Base currency. Report a gap if evidence is missing or the balance has no explanation. Keep a known 0 distinct from a gap. Refuse unsafe amounts.

## Calculation

Supply one roll for each enabled Account. An opening anchor starts the comparison.
Use the previous Base currency until recompute commits. Then price the entire range again from Account currency.
B12 selects the rate for each date, including carry. A rate for a different Base currency cannot supply that conversion.

Let `v0` be the signed value at yesterday's close. Reprice the same balance today to get `v1`.
Apply the posted flows with `flowsFactor` to get the position worth `v2`.
Apply the market move to get the position worth `v3`. The observed close gives `v4`.

Each value uses the currency exponents and half-even rounding.
An explicit adjustment changes the expected close. A later Valuation accounts for any remaining difference.
Only `ledger.snapshot_balances` writes Daily balances.

```text
fx + flows + market + adjustments
= (v1 - v0) + (v2 - v1) + (v3 - v2) + (v4 - v3)
= v4 - v0
```

Each close supplies the next opening. The intermediate values cancel in the sum over days and Accounts.
The empty interval adds 0 to each part. The sums agree whichever adjacent ranges we add first.

## Model bounds

`NetWorth.cfg` checks one Account with either sign, three opening balances and two changes.
Each day has five choices of movement. Four rate paths use half units to cover ties and a constant rate.

A gap marks the first date without sufficient evidence. The rate can be missing at any of the three dates.
The negative control subtracts the daily FX change. This breaks `SignedChange`.

The tests cover both directions of the actual roll, multiple Accounts, decimal rates, currency exponents and safe integer bounds.
They also cover the rules that identify a gap in the supplied rows.
