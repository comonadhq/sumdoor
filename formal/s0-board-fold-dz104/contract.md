# Programme preservation after DZ-104

- [criterion:B03-domain] Preserve the DZ-91 digest, the DZ-92 row, the Transaction status identifiers and the neutral status identifiers.
- [criterion:DZ-104] Extend the DZ-94 and DZ-99 dependency exceptions only to B22b and B31b. Compare all other unamended rows against the B03 baseline.

B20 supplies the calendar projection before B22b connects the payment schedules.
B31b adds multi-account app migration in W3.
The forecast reads the new dependencies. The preservation test filters both versions of the ledger before comparing them.

`changed` represents differences between parsed dependency rows, including new rows.
B04 represents DZ-94 and B13 represents DZ-99.
B22 and `other` represent the protected rows.
`failed` records any combination of failures in the four independent checks.

`Compare` must accept changes confined to the amended blocks when all four checks pass.
The negative control also exempts B22 and violates `DependenciesPreserved`.
The test reads the real documents and Git history. The model takes the comparison results as inputs.
