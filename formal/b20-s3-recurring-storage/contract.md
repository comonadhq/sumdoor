# B20/S3 Recurring storage

- [criterion:B20-SPACE] A User reads only their own Space. Reject foreign references. Erasure removes all four tables' rows for that Space.
- [criterion:B20-TARGET] A dismissal follows the target after a change of payer. Another target can have the same amount.
- [criterion:B20-CURRENT] Read current Ledger evidence on a merge, a replacement, Import Undo or restore. Keep original IDs to recover the members and refusals. The last payment date is the latest effective date among current members. It is absent when none remain. After Undo, a replacement can precede the removed payment. An earlier detection cannot replace a newer active payment.
- [criterion:B20-RULES] When two Merchants merge, keep both rules and the decisions. Leave locked Transactions alone.
- [criterion:B20-PAID] Delivery and backfill keep a paid invoice. Use the current link for a payment. An unknown amount stays unavailable.
- [criterion:B20-FLOW] A confirmed member supplies Importance. Structural Kind takes precedence.

The model covers two targets, two payers, two Merchant rules and one invoice. It checks both a linked payment and a payment without a link.
The tests cover actual roles, dates, amounts, related files and page boundaries.
