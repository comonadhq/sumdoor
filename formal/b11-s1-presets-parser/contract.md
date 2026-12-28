# CSV presets and row checks

B11/S1 adds a pure parser to Ledger. ADR 0010 D4 governs this record.

- `[criterion:B11-GATES]` Check the parser for I/O. Only migrations can write presets. Each dependent application must include the package in its deploy filter.
- `[criterion:B11-HEADERS]` Refuse repeated names in the selected header. Only an exact set of names can select a preset.
- `[criterion:B11-ROWS]` Skip empty or incomplete rows first. Validate the currency before the date and amount. Return only valid rows for the preview.

The model checks one selected header and one row after the caller settles the format.
The three gate inputs describe the source imports, seed writes and deploy filters.
The header inputs describe the names without outer spaces. The row inputs describe three independent reasons to withhold a row.
The tests check the real files, roles, currency exponents, dates, fees and balances.
The negative control removes the purity check from the gate.
