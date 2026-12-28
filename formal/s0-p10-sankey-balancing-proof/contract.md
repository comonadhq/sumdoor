# P10 Sankey allocation

The Ledger calculates one graph for the full period. B15 can use the same figures for both views.

- [criterion:P10-ROWS] Omit removed, merged, superseded and held rows. Omit the six Transfer Kinds from spend and income. Read the stored Flow type of each row or Split, including linked fees and loan interest.
- [criterion:P10-SPLIT] Count a parent once. Divide its full snapshot by Split magnitude in ID order. Each payment can only increase the paid amount of a Split. Full payment must reach each target. Flag a breakdown without a valid basis.
- [criterion:P10-NET] Net each Account class before layout. Keep each income Category separate. Show a negative amount as a reversal. Deduct loan interest once from tracked principal.
- [criterion:P10-REFUND] Use the purchase rate when the currencies match. Otherwise, use the refund snapshot. Keep the FX difference separate on both bases. Use the full credit on its Effective date even when part reduces unpaid principal. Apply each refund to the remaining purchase Splits in date and ID order across periods. Net by band, Category and Merchant. Move excess to Refunds.
- [criterion:P10-FX] Count a real fee once. Keep the Implied FX cost outside cash flow.
- [criterion:P10-CASH] Allocate Card payments across linked purchases by payment date at the purchase rates. Replay payments and credits in date order. Divide each payment by unpaid Split amounts. For two Splits before any credit, keep cumulative rounding to preserve the payment dates of minor units. Apply credits to unpaid amounts first, then reverse paid shares in proportion to each paid Split. Report missing evidence. Flag a prior gap when a current Statement lists a purchase on that card from the gap date or earlier.
- [criterion:P10-COVERAGE] Omit snapshots in a different Base currency. Keep the reason and the Account counts. Distinguish unavailable data from an empty period.
- [criterion:P10-RANGE] Refuse an unsafe total before conversion to a number.
- [criterion:P10-BALANCE] Balance the whole period once. Every link must have a positive width and advance one column. Conserve flow at each intermediate node.
- [criterion:P10-GOLDENS] Compare the three months on both bases. Check totals, links, nodes and the Transaction IDs for each link.
- [criterion:P10-CI] Run the replay after a change to a source history, the savings lines or the expected graphs.
