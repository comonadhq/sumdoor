# Pending register rows for `alex/s0-p10-sankey-balancing-proof`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-401 | **P10 Sankey allocation (#172).** P10 supersedes P1 (#163). B15 supplies the inclusive period, basis, Base currency, canonical rows, Splits, Transfer pairs, Statement links and history coverage to `projectSankeyReport`. Use the stored Flow type. Use the Effective date for accrual. For cash, divide each Card payment across the linked purchases by unpaid amount. Keep the purchase snapshots. Report a gap without evidence. Apply card credits to unpaid amounts first. Net refunds by band, Category and Merchant. Net Transfers by Account class. If the refund and purchase currencies differ, use the refund snapshot without an FX adjustment. Show negative income in each Category as a reversal outside spend. Balance the entire period once. Pass the graph and mask through `toSankeyProps`. The replay uses 814 anonymised T10 rows from eight banks and 353 P8 pairs. January 2026 covers refunds, fees and FX. March has a deficit on accrual. April has a surplus. The dates and amounts come from the Import histories. The test supplies classifications, opposite legs, Statement links and rates of GBP 0.85 per EUR and GBP 0.75 per USD. These are test assumptions. The three April debits match 11 March purchases for 547338 minor units. The January fees total 593. The separate Implied FX cost is 248. SHA-256 of `goldens.json` is `0ebd4caaf6cc5480724e7a760ef65ed45e745c55fbd81fec2a54c42e52977118`. | 2026-12-28 | spine P10 | `packages/ledger/goldens/sankey/`, `packages/ledger/src/sankey.ts`, ADR 0013 D1–D7, ADR 0015 D4 | B15/S1, B15/S3 |
