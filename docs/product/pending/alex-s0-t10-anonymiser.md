# Pending register rows for `alex/s0-t10-anonymiser`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-318 | **The owner makes T10 copies locally (B11 Open question 9, G28).** The tool keeps the CSV format and the columns the owner selects. An explicit list replaces the bank profile defaults. It redacts the preamble and gives each other non-empty cell a keyed HMAC-SHA256 pseudonym per column. It uses a fresh 32-byte key unless the owner supplies one through the environment. It writes a new file and reports counts, including rows with a currency code absent from the reference data (G19). | 2026-12-28 | session S0 — T10 anonymiser | `tooling/fixtures/anonymise.ts` | S0 (#134) |
