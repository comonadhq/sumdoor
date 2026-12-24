# B10/S3 Contract: the Flow type precedence, the refund hook and the Category colour

## Domain boundaries

- **Context:** the Enrichment context of `docs/product/glossary.md`.
- **Criteria:**
  - `[criterion:B10-S3-PRECEDENCE]`: `deriveFlowType()` gives the result of the first matching row of ADR 0013 D4. The override of the User is terminal, and a Transfer kind always gives `transfer` (`OverrideTerminal`, `TransferHidden`).
  - `[criterion:B10-S3-SERIES]`: only a confirmed Recurring series changes the Flow type. Its override wins over its importance, and `transfer` and `other` fall through to rows 6 to 8.
  - `[criterion:B10-S3-SIGN]`: the default of a Category reaches an outflow only (`DefaultOnOutflowOnly`).
  - `[criterion:B10-S3-FEE-SIGNAL]`: only an institution fee gives the fee signal. A tax code never gives it (`OnlyInstitutionFeeIsFee`).
  - `[criterion:B10-S3-REFUND]`: the refund hook accepts a positive amount only, and a refund is never income (`HookOnInflowOnly`, `RefundNeverIncome`).
  - `[criterion:B10-S3-COLOUR]`: one slug gives one of the eight chart tokens on every call.
  - `[criterion:B10-S3-PURITY]`: no source file of `packages/categories` reads a database, a network, a clock, an environment variable or randomness.
