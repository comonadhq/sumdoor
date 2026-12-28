# Pending register rows for `alex/b11-s1-presets-parser`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B11 | in progress (S1) — [#668](https://github.com/comonadhq/sumdoor/pull/668) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-256 | **CSV formats and presets.** The EU preset is `n26` and the US preset is `chase`. The parser accepts `comma`, `semicolon`, `tab` and `pipe` for `delimiter`. It accepts `utf-8`, `utf-16le`, `utf-16be` and `windows-1252` for `encoding`. Dates use three numbers with a dash, slash, point or space between them. The parser keeps the written date when a time follows. Figures use one optional leading sign and the group separators in B11 Open question 31. The eight copies require no further forms. Revolut and Wise deduct the magnitude of the fee. | 2026-12-28 | session B11/S1 | `packages/import/src` and `19_import_presets.sql` | B11/S1 |
