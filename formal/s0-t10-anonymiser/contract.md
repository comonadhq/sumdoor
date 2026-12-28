# T10 fixture copies

B11 Open question 9 and DS-318 govern the owner's copies.
ADR 0027 D3 puts the two tooling files in the proof scope.

- `[criterion:T10-PRIVACY]` Redact each non-empty preamble line. Give each other non-empty cell outside the keep list a pseudonym. Equal values in one column with one key have the same pseudonym.
- `[criterion:T10-FORMAT]` Preserve the character set, byte order and byte-order mark. Keep the header, row order, separators, quotes, line breaks, empty cells and selected cells intact.
- `[criterion:T10-FILES]` Write only to a new file. Print only the summary after a successful write. A refusal prints no source data.

## Owner use

Run the tool locally. Use the preset slug for the output file name.

```sh
bun tooling/fixtures/anonymise.ts --input "$source" --output "$copies/monzo.csv" --slug monzo --profile monzo
```

The profiles are `monzo`, `starling`, `barclays`, `amex-uk`, `revolut` and `wise`.
A profile looks for a date and an amount column.
With no profile the first non-empty line is the header and the tool keeps no data columns by default.

If the file has a preamble, use `--header-line` with the header's line number.
Count from 1 and use decimal digits only. The first digit must be 1 to 9.
Use `--delimiter` with `comma`, `semicolon`, `tab` or `pipe` for an ambiguous header.

Use `--keep` for a list of exact header names separated by commas.
Use `--keep-col` for one exact name, as in `--keep-col "Amount, gross"`.
You can repeat both options. Together they replace the profile defaults.
Examine the header and all kept columns before you share a copy.

For files without a profile, pass `--currency-col` to count rows with unknown currency codes.
Use `--foreign-currency-col` for a second currency column.
The summary counts each row with one or more unknown three-letter codes once.

The tool reads `SUMDOOR_ANONYMISE_KEY` or the variable named by `--key-env`.
Without a key it uses a fresh key for each run.

## Model

The model follows one part of a file from classification to output.
It assumes a correct header and keep list. The tests cover the parser, the profile rules and actual file bytes.
The negative control copies a private cell verbatim and violates `PrivateMasked`.
