# P10 Sankey allocation

The Ledger calculates one graph for the full period. B15 can use the same figures for both views.

- [criterion:P10-ROWS] Omit removed, merged, superseded and held rows. Omit the six Transfer Kinds from spend and income. Read the stored Flow type of each row or Split, including linked fees and loan interest.
- [criterion:P10-SPLIT] Count a parent once. Divide its full snapshot by Split magnitude in ID order. Each payment can only increase the paid amount of a Split. Full payment must reach each target. Flag a breakdown without a valid basis.
- [criterion:P10-NET] Net each Account class before layout. Keep each income Category separate. Show a negative amount as a reversal. Deduct loan interest once from tracked principal.
- [criterion:P10-REFUND] Replay refunds by Effective date and ID across periods. When currencies match, round cumulative credits at the purchase rate with half-even rounding. Use the change in that total for each credit. Otherwise, use the refund snapshot. Reduce only the remaining purchase amount, with or without Splits. Net by band, Category and Merchant and move excess to Refunds.
- [criterion:P10-FX] Count a real fee once. Keep the Implied FX cost outside cash flow. On both bases, subtract the full credit value from the credit snapshot, including any amount that reduces unpaid principal. Report the FX difference separately on the Effective date.
- [criterion:P10-CASH] Allocate Card payments across linked purchases by payment date at the purchase rates. Replay payments and credits in date order. Divide each payment by unpaid Split amounts. For two Splits before any credit, keep cumulative rounding to preserve the payment dates of minor units. Apply credits to unpaid amounts first, then reverse paid shares in proportion to each paid Split. A credit that clears exactly the unpaid amount absorbs its remaining Base currency value.
- [criterion:P10-STATEMENT] A missing or invalid Statement puts purchases on that card in doubt through the payment date. Before and during the period, each Statement that includes an affected purchase puts all its purchases in doubt. Keep unrelated later purchases separate. A refund on a different card from the purchase has no cash attribution. Keep the original Account's principal intact. Report `statement_gap` once per affected payment or credit in the period. Omit the cash share and FX difference of an affected credit. Use `partial` when other rows contribute and `not_available` otherwise.
- [criterion:P10-COVERAGE] Omit snapshots in a different Base currency. Keep the reason and the Account counts. Distinguish unavailable data from an empty period.
- [criterion:P10-RANGE] Refuse an unsafe total before conversion to a number.
- [criterion:P10-BALANCE] Balance the whole period once. Every link must have a positive width and advance one column. Conserve flow at each intermediate node.
- [criterion:P10-GOLDENS] Compare the three months on both bases. Check totals, links, nodes and the Transaction IDs for each link.
- [criterion:P10-CI] Run the replay after a change to a source history, the savings lines or the expected graphs.
