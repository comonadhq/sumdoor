# Report projections balance every returned graph

B15/S1 applies the P10 allocation rules to the published reads for one Space.

- [criterion:REPORT-SOURCE] Use the same Space and database handle for each read. Preserve locks, history, the currency and missing rates. Hide the six Transfer Kinds.
- [criterion:REPORT-BASIS] Use the Effective date for accrual. For cash, require evidence for the purchases and allocate a partial payment on the payer date.
- [criterion:REPORT-BALANCE] Net refunds and class moves before the period residual. Every link must advance one column. Each intermediate node conserves its amount. Sources equal sinks.
- [criterion:REPORT-RANGE] Read the exact sum as text from SQL. Reject amounts outside the safe range before a report can return them.

The model represents a purchase, a refund, income and a class move. It varies ownership, visibility, eligibility, card use, basis, evidence and rate availability.
A bound of four units exercises both sides of the range check. The negative run removes the deficit from the source amount.
The tests cover real integer bounds, database roles, each graph column and the three P10 periods on both bases.
