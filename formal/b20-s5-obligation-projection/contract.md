# B20/S5 Count each obligation once

- [criterion:B20-IDENTITY] A Space, target Account, cadence and due date identify one payment. A migration hint adds no payment. A second schedule for that key adds no debit. Separate targets, Merchant series, invoices and manual bills keep their own dates and amounts. A short month changes the due date for that month only. Save both anchors for a twice-monthly series.
- [criterion:B20-BALANCE] Use the edited amount when present. Each paying current Account starts with its own dated balance. A card payment source has no cash projection. A missing or disabled payer leaves coverage partial. Check history on current Accounts. If there are none, check the other payers. A Transfer reduces that balance and adds no committed spend. An overdue bill remains due. A paid or skipped bill adds no debit. Equality covers a payment.
- [criterion:B20-LINK] A posted Transaction settles a bill. This includes the payment that admits a mature series under automatic detection. A confirmed series still settles when detection is off or the series resumes. A historical member covers its matching schedule without an audit event. A merge moves the link. Removal reopens the original date and restore links the payment again. Use the effective date and amount tolerance. A repeat adds no second audit record. Only the current invoice match can settle a bill. Removing that match reopens it.
- [criterion:B20-SPACE] The caller can read only the assigned Space. Project eligible series through the end of the requested range. Keep unknown amounts, rates and balances explicit.

The finite model follows one obligation key. A source can arrive in any order or repeat. A hint alone leaves the count at zero. The amount starts at two minor units and an edit sets it to one. The current Account has one or two units. Only a current Account can show a cash shortfall. The same rules apply to a Transfer.

The model alternates between months with 28 and 31 days. It checks days 1 and 31 and the pair 15 and 31. A payment that makes the series eligible settles the obligation in the same step.

In the coverage model a current Account has complete history and a card has unknown history. The card can be the only payer or share a Space with a current Account.

A live link commits before publication. A repeated publication or a new match after an unmatch keeps the original audit identity. The model checks safety. It makes no claim about eventual delivery. Tests cover SQL roles, date arithmetic, independent keys, currencies and unavailable amounts.
