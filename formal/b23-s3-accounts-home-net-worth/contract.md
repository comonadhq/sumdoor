# Accounts and Home show one report

Source: B23/S3 (#780), ADR 0007 D4, ADR 0012 D7 and DZ-74.

- [criterion:S3-REPORT] Keep the current figure, change and coverage equal on Accounts and Home for the same year. Home keeps its saved place.
- [criterion:S3-DATES] Plot each dated value in the table, including a known 0. Leave gaps blank and mark the time before history.
- [criterion:S3-MASK] Hide figures from the chart, names, table, Account rows and daily details. A report Scope alone gives no Account names.
- [criterion:S3-GROUP] Keep instant access, notice, locked funds and unknown access separate. Use the Account kind without a Wrapper.

### Formal claim

`Display.tla` checks two dates. Each can hold a loss, a known 0, a gain or a gap. The current value varies apart from the close.
`Display.cfg` checks five invariants for both mask settings, both comparison states and each access term.
ADR 0010 D4 governs the record.

### Category composition

`datedSeries` maps a Net worth report to a sequence of plot points. It reads no clock and writes no data.
Each point keeps the date. Only covered dates have values. The table reads the same report.
The projection defines no custom composition.

### Implementation correspondence

`Render` reads the same dates as `datedSeries`. The view hides points when the mask is on.
`SameReport` checks the two summaries. `DatedOnly` checks the table, plot and daily details.
`Private` checks each amount when masked. `AccessTerms` keeps each balance with its stated access.
The model assumes one authorised report. It omits layout, rates, the browser and authentication.

### Verification

`spec-drift.json` links the claims to component and browser tests. These check the URL, keyboard, two Spaces and restricted reads.
The negative control gives the masked table every dated amount. It must violate `Private`. Restore the guard and repeat the run.
