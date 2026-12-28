# Pending register rows for `alex/s0-p8-transfer-dedup-goldens`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-320 | **P8 Transfer and duplicate thresholds (#170).** Use Effective dates throughout this prototype. Allow 1 day at one Institution, 3 domestic days and 7 days for international moves or currency changes. The floors in minor units are `GBP=100, EUR=100, USD=100, CAD=100, JPY=100`. Use `10^currencies.exponent` elsewhere. For FX take the larger of the Base currency floor and 3% of the debit in base. Use the outflow date for both legs and fees. Start at 80 points or 79 for a floor alone. Add 10 per leg with a Provider hint, 10 for an own identifier, 10 for ATM and 1 for a name. Divide by 100 and stop at 1. Only a unique best pair on both sides can link at `0.90` or above. Tier 4 requires equal fingerprints. Tier 5 requires word trigram similarity of at least `0.60`. Both require equal signed amounts within 3 days. ADR 0014 D3 specifies booked dates for the database join. The minimum precision and recall are each `0.95` per test. Both measured `1.00` for auto links (15 of 29 pairs), tier 4 (4 of 22) and tier 5 (6 of 22). Each group had no false positives or misses. These labels use anonymised T10 rows and generated counterparts. Separate replays cover 812 savings moves and 1,972 Import rows. Of these Import rows 377 lack a description. SHA-256 of each `goldens.json` file, Transfer `6daafa40a4ef81bc23aa98298abd324e2a6f9083bfa1025596769130c6b545c0`, duplicate `888d1ec497e3fc28f90a64c603e645f13d9f1b47f0280c3cf54d53a8f751f6ca`. | 2026-12-28 | spine P8 | `packages/ledger/goldens/transfers/`, `packages/matching/goldens/dedup/`, ADR 0015 D2–D4, ADR 0014 D3 | B14/S2, B21/S1 |
