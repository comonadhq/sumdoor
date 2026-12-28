# T10 fixture copies

B11 Open question 9 and DS-318 govern the owner's copies. G19 governs currency codes.
ADR 0027 D3 puts the two tooling files in the proof scope.

- `[criterion:T10-PRIVACY]` Redact each non-empty preamble line. Give each other non-empty cell outside the keep list a pseudonym. Equal values in one column with one key have the same pseudonym.
- `[criterion:T10-FORMAT]` Preserve the header, row order, encoding, byte-order mark, separators, quotes, line breaks, empty cells and selected cells.
- `[criterion:T10-FILES]` Write only to a new file. Print only the summary after a successful write. A refusal prints no source data.

## Owner use

Run the tool locally. Use the preset slug for the output file name.

```sh
bun tooling/fixtures/anonymise.ts --input "$source" --output "$copies/monzo.csv" --slug monzo --profile monzo
```

The profiles are `monzo`, `starling`, `barclays`, `amex-uk`, `revolut` and `wise`.
A profile looks for a date and an amount column.
With no profile the first non-empty line is the header and the tool keeps no data columns by default.
Use `--header-line` with a line number starting at 1 for a preamble.
Check the selected header and all kept columns before sharing a copy.
An explicit `--keep` list replaces the defaults. Use exact header names separated by commas.

Use `--delimiter` with `comma`, `semicolon`, `tab` or `pipe` for an ambiguous header.
Use `--currency-col` and `--foreign-currency-col` for custom currency columns.
The summary counts each row with one or more unknown three-letter codes once.
The tool reads `SUMDOOR_ANONYMISE_KEY` or the variable named by `--key-env`.
Without a key it uses a fresh key for each run.

## Model

The model follows one part of a file from classification to output.
It assumes a correct header and keep list. The tests cover the parser, the profile rules and actual file bytes.
The negative control copies a private cell verbatim and violates `PrivateMasked`.
