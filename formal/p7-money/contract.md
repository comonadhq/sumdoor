# P7 Money Module Contract

## Scope

This contract governs the shared-kernel money module `packages/ledger/src/money/` (`@sumdoor/ledger/money`), `packages/ledger/package.json`, `packages/ledger/tsconfig.json`, and the ADR 0003 updates for `S0 — money module (P7)` (issue #169, `docs/product/blocks/B07.md`, `docs/product/decision-log.md` DS-83 and DS-176, ADR 0003 D2 and D4, ADR 0022 D8).

## Criteria

- [criterion:P7-ALLOCATE] `allocate(total, weights)` splits safe-integer minor units across non-negative safe-integer weights with positive sum by largest remainder, tying to the earlier index, returning `0` for zero weights, matching the sign of `total`, and summing exactly to `total`.
- [criterion:P7-CONVERT] `roundHalfEven(numerator, denominator)` rounds exact `bigint` quotients with ties to even for both signs; `convert(amountMinor, rate, expSrc, expBase)` applies `roundHalfEven` once at the end over `amountMinor * rate * 10^(expBase - expSrc)` and refuses non-positive rates, exponents outside `0..18`, and results outside `±(2^53 - 1)`.
- [criterion:P7-DECIMAL] `decimalToMinor(decimal, exponent)` and `minorToDecimal(amountMinor, exponent)` convert plain base-10 decimal strings to and from safe-integer minor units without floats, refusing non-zero digits beyond `exponent` and out-of-range results, and every `MoneyError` leaks no amount in its message (ADR 0022 D8).
