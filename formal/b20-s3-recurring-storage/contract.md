# B20/S3 Recurring storage

- [criterion:B20-SPACE] A User reads only their own Space. Reject foreign references. Erasure removes all four tables' rows for that Space.
- [criterion:B20-TARGET] A dismissal follows the target after a change of payer. Another target can have the same amount. A matching rule blocks a new proposal. An existing series for that target can advance if it shares no current members or original evidence with the dismissal. Dismissing that series adds its evidence to the first decision and blocks further updates.
- [criterion:B20-CURRENT] Read current Ledger evidence on a merge, a replacement, Import Undo or restore. Keep original IDs to recover the members and refusals. The last payment date is the latest effective date among current members. It is absent when none remain. After Undo, a replacement can precede the removed payment. An earlier detection cannot replace a newer active payment.
- [criterion:B20-RULES] When two Merchants merge, keep both rules and the decisions. When a dismissal or merge finds the same key, keep the first decision's ID, rule and time. Combine the original IDs and the current IDs separately, even if no members remain. Repeats and changes in order give the same sorted sets. Leave locked Transactions alone. For a proposal without a target, check dismissals without a target in the same Space, direction and currency. A shared member or original ID blocks replay even if the Merchant changed. A matching Merchant rule blocks new proposals but lets a separate existing series advance.
- [criterion:B20-PAID] Delivery and backfill keep a paid invoice. Use the current link for a payment. An unknown amount stays unavailable.
- [criterion:B20-FLOW] A confirmed member supplies Importance. Structural Kind takes precedence.

The model covers two targets, two payers, two Merchant streams with a shared name and one invoice. Payment 4 belongs to the separate stream. The model checks both a linked payment and a payment without a link.
The tests cover actual roles, dates, amounts, related files and page boundaries.
