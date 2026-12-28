# P8 Transfer and duplicate candidates

The Ledger proposes pairs for review. An incorrect link can hide spend.
P8 compares both directions on the eight anonymised Import histories and on generated counterparts.

- [criterion:P8-PAIR] Compare real legs in one Space on different Accounts. Require opposite signs, valid dates in the window and an admissible amount. Omit remembered refusals. In one currency, use the same exponent. Fees must come from the two Accounts and explain the full difference. Classify a card advance first, even at an ATM with a cash leg in another currency.
- [criterion:P8-UNIQUE] Link only a unique best pair at or above 0.90 on both sides. Keep ties open. A name adds one point only below 89 points.
- [criterion:P8-SPREAD] Use the outflow date for both legs and real fees. Use visible legs, including confirmed mirrors. Invalid originals, missing rates and overflow leave the spread absent. An overflow in one pair must preserve the other results. Use the gross amounts for the FX tolerance.
- [criterion:P8-DEDUP] Require the same Account and amount within three days. Tier 4 uses the fingerprint. Tier 5 requires descriptor similarity of at least 0.60. Omit synthetic rows and dismissed pairs. Ignore blank bank references. Reject impossible dates.
- [criterion:P8-GOLDENS] Each scorer must reach 0.95 precision and 0.95 recall on its labelled pairs. Measure each duplicate tier separately.
- [criterion:P8-PURE] The matching package uses no I/O, clock, randomness or floats for money.
- [criterion:P8-CI] For each change to a golden file, run the tests for that scorer. For each change to matching code, run its purity test.
