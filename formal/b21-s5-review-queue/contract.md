# B21/S5 Review queue

- [criterion:B21-CARDS] Count the open cards before pagination. A failed read cannot show an empty queue. Keep receipt and Transfer details behind their Scopes.
- [criterion:B21-EVIDENCE] Show the same amount, booked date gap and description similarity before and after the statement load.
- [criterion:B21-CONFIRMATION] The first call shows the survivor and conflicts. Only the same principal, input and current plan can commit a merge.
- [criterion:B21-DECISIONS] A dismissal keeps both rows. A merge hides one row. The audit ID lets the owner undo a current merge once.

The read shows one of two open cards. The model keeps this page as the result of the initial read.
The decision can use an ID from a previous read even when the latest read failed.
The model covers a merge or dismissal and two attempts to undo it. A changed input, principal or effect needs a new preview.
The tests cover all six counts, source permissions, keyboard actions and the contents of the two Transactions.
