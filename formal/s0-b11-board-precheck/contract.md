# Package goldens and market defaults

ADR 0012 D1 and DS-319 govern the market gate.
B11 Open question 10 leaves activation of the purity rule to B11/S1.

- `[criterion:B11-GOLDENS]` Skip `packages/*/goldens/**` for anonymised bank statement tests (B11 Open question 33).
- `[criterion:B11-SOURCE]` Keep the same scan on every other path, including `packages/*/src/**`.
  Reject each market literal in application code, including `6 April` and `06 April`.
  The baseline must stay empty.

The model checks one file with an empty baseline.
The first path component gives the root. The third gives the folder after one package name.
The name and all later components have no effect on the new rule.
For example, `src/goldens/parser.ts` belongs to `src`.

The flag `exempt` records the previous exemptions, including tests and documentation.
The model groups file contents into clean text and the five market literals.
The tests check the real paths, quote styles, dates and baseline.
The negative control also skips `src` and violates `SourceGated`.
