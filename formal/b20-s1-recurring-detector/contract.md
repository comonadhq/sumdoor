# Recurring payments from history

- [criterion:I8-INPUT] Use the Effective date through the supplied date. Trim IDs and require a Transaction ID, a Space ID and an Account ID. Count each posted canonical Transaction ID once in its Space. Skip synthetic and hidden rows. Count only the debit of a Transfer between distinct Accounts with a non-blank target ID.
- [criterion:I8-IDENTITY] Keep currency, direction and Merchant, name key or target Account separate. If the Merchant ID is blank, use the normalised name key. A change of payer keeps the target. Compare the nearest last amount in minor units. Keep a move of 25%. Split a larger move before you count gaps.
- [criterion:I8-TIME] Use a strict majority of gaps. Two payments suffice for an early series or a mature annual series. Other series mature at three. Only a delay beyond 1.5 periods ends an active series.

  Semi-monthly payments need at least three dates and two distinct days of the month. Clamp each day to the end of a short month and allow a shift of one day either way. For each 14-day grid `r` from 0 to 13, a date fits if `(day - r) mod 14` is 13, 0 or 1. For each pair and each grid, count gaps of 11 to 17 days that fit at both ends. The best monthly pair must fit more than half of all gaps and more gaps than the best single grid. A tie stays biweekly.

- [criterion:I8-CHOICE] Keep a mute, a dismissal and the detection switch across replay. A hint can corroborate the same target and cadence. It cannot add a payment or confirm a series.
- [criterion:I8-CHECKS] Keep I/O outside the package. Select the package tests and replay for changes to the rules or fixtures. Compare each synthetic case in four orders. Report only its ID on failure.

The model follows one loan among two targets. IDs 1 to 3 pay the loan. ID 4 pays the card. ID 5 is a credit and ID 6 is synthetic.
The third payment uses a new payer. The last price can stay at 100 or rise to 125 or 126.
Tests cover the other identities, real calendar lengths, histogram votes, ties and decreases.
