# Pending register rows — `alex/s0-595-strict-int-parsing`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-312 | **REST and the CLI read an integer only from base-10 digits, and REST refuses a repeated parameter that is not an array.** An integer path or query parameter, and each item of an integer array, is an optional minus sign and digits, from -9007199254740991 to 9007199254740991. A number that is not an integer is digits with an optional decimal part. Hexadecimal, binary, octal and exponent forms, spaces and an empty value answer 400 `BAD_REQUEST`, and the reason names the parameter. On a Door that declares an input schema, a repeated parameter that is not an array answers the same 400, also when its values are equal. The same rule applies to a repeated parameter that the schema does not declare. A GET Door with no input schema does not read its query, so it ignores each query parameter. An array parameter keeps each value in order. This row amends the Registry contract of B05: REST accepts a scalar parameter once and refuses a repeated scalar parameter with 400. A CLI integer flag uses `parseIntegerFlag`, which refuses the same text with exit code 2 before a request. No command on `main` has an integer flag on this date. The first Session that adds one, and the generator of B25, use this parser. | 2026-12-25 | session S0 (#595) | `apps/api/src/api/translate.ts`; `packages/cli/src/integer-flag.ts`; ADR 0006 D2 and D8; `docs/product/blocks/B05.md`, Contracts, Registry | S0 (#595) |
