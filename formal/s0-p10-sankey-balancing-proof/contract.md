# P10 Sankey allocation

The Ledger calculates one graph for the full period. B15 can use the same figures for both views.

- [criterion:P10-ROWS] Omit removed, merged, superseded and held rows. Omit the six Transfer Kinds from spend and income. Read the stored Flow type.
- [criterion:P10-SPLIT] Count a parent once. Divide its snapshot by Split magnitude in ID order. For partial payments, use the difference between cumulative allocations. Flag a breakdown without a valid basis.
- [criterion:P10-NET] Net each Account class before layout. Keep each income Category separate. Show a negative amount as a reversal. Deduct loan interest once from tracked principal.
- [criterion:P10-REFUND] Use the purchase rate when the currencies match. Otherwise, use the refund snapshot. Keep the FX difference separate. Net by band, Category and Merchant. Move excess to Refunds.
- [criterion:P10-FX] Count a real fee once. Keep the Implied FX cost outside cash flow.
- [criterion:P10-CASH] Allocate partial Card payments across linked purchases. Use the payment date and the purchase snapshots. Apply credits to unpaid amounts first. Reverse only the paid amount. Report missing evidence.
- [criterion:P10-COVERAGE] Omit snapshots in a different Base currency. Keep the reason and the Account counts. Distinguish unavailable data from an empty period.
- [criterion:P10-RANGE] Refuse an unsafe total before conversion to a number.
- [criterion:P10-BALANCE] Balance the whole period once. Every link must have a positive width and advance one column. Conserve flow at each intermediate node.
- [criterion:P10-GOLDENS] Compare the three months on both bases. Check totals, links, nodes and the Transaction IDs for each link.
- [criterion:P10-CI] Run the replay after a change to a source history, the savings lines or the expected graphs.
