# P8 Transfer and duplicate candidates

The Ledger proposes pairs for review. An incorrect link can hide spend.
P8 compares both directions on the eight anonymised Import histories and on generated counterparts.

- [criterion:P8-PAIR] Compare real legs in one Space on different Accounts. Require opposite signs, the correct date window and an admissible amount. Omit remembered refusals.
- [criterion:P8-UNIQUE] Link only a unique best pair at or above 0.90 on both sides. Keep ties open. A name adds one point only below 89 points.
- [criterion:P8-SPREAD] Use the outflow date for both legs and real fees. Missing rates or original amounts leave the spread absent.
- [criterion:P8-DEDUP] Require the same Account and amount within three days. Tier 4 uses the fingerprint. Tier 5 requires descriptor similarity of at least 0.60. Omit synthetic rows and dismissed pairs.
- [criterion:P8-GOLDENS] Each scorer must reach 0.95 precision and 0.95 recall on its labelled pairs. Measure each duplicate tier separately.
- [criterion:P8-PURE] The matching package uses no I/O, clock, randomness or floats for money.
