# S0 #612 contract: Lane A status catalogue exemption for excluded

- `[criterion:S612-STATUS-A-EXCLUDED]` `packages/i18n/messages/en-GB/status/a.json` may hold the Transaction status word Excluded (`StatusAExcludedPasses`).
- `[criterion:S612-LEDGER-EXCLUDED]` Another UI catalogue that holds Excluded still fails the forbidden-words gate (`OtherCatalogueExcludedFails`).
- The model treats `statusB` and `ledger` as those other catalogues.
- `[criterion:S612-DOCS-EXCLUDED]` A docs file that holds excluded still fails the forbidden-words gate (`DocsExcludedFails`).
- `[criterion:S612-STATUS-A-INTERNAL]` `packages/i18n/messages/en-GB/status/a.json` that holds internal still fails the forbidden-words gate (`StatusAInternalFails`).
- `[criterion:S612-RULE-SPLIT]` The glossary forbidden-words table keeps `internal` and `internal transfer` in scope `all` with no exemption. It keeps `excluded` (as a Transfer) in scope `all` except `packages/i18n/messages/en-GB/status/a.json`.
- The model sets `Exempt` to `[excluded |-> {"statusA"}, internal |-> {}]`.
