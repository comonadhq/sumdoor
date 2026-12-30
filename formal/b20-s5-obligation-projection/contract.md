# B20/S5 Count each obligation once

- [criterion:B20-IDENTITY] A Space, target Account, cadence and due date identify one payment. A migration hint adds no payment. A second schedule for that key adds no debit. Separate targets, Merchant series, invoices and manual bills keep their own dates and amounts.
- [criterion:B20-BALANCE] Use the edited amount when present. Each paying Account starts with its own dated balance. A Transfer reduces that balance and adds no committed spend. An overdue bill remains due. A paid or skipped bill adds no debit. Equality covers a payment.
- [criterion:B20-LINK] A posted Transaction settles a bill. Use the effective date and amount tolerance. A repeat adds no second audit record. Only the current invoice match can settle a bill. Removing that match reopens it.
- [criterion:B20-SPACE] The caller can read only the assigned Space. Project eligible series through the end of the requested range. Keep unknown amounts, rates and balances explicit.

The finite model follows one obligation key. A source can arrive in any order or repeat. A hint alone leaves the count at zero. The amount starts at two minor units and an edit sets it to one. The payer has one or two units. The same rules apply to a Transfer.

A link commits before publication. A repeated publication or a new match after an unmatch keeps the original audit identity. The model checks safety. It makes no claim about eventual delivery. Tests cover SQL roles, date arithmetic, independent keys, currencies and unavailable amounts.
