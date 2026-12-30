# Net worth history by Wrapper

Source: B23/S2 (#779), I7, I10, ADR 0003 D4, ADR 0006 D1, ADR 0009 D1 and ADR 0012 D2, D4 and D7.

- [criterion:S2-FIGURES] Keep the current figure separate from each dated close. Group signed values by Wrapper and liquidity. Use the Account kind when the Wrapper is absent. Explain changes only between comparable positions.
- [criterion:S2-GAPS] Omit disabled Accounts. Count each affected Account once per cause. A gap carries no amount. Preserve a known 0. The last history start gives the date of complete coverage only if every enabled Account has one.
- [criterion:S2-CURRENCY] Price each balance in one Base currency. Use the report date and show the actual rate date. Keep the previous Base currency during a switch and after failure.
- [criterion:S2-DOORS] Return the same default and calendar ranges on all four Doors. If MCP shortens the series, report the truncation and keep the totals and coverage.
- [criterion:S2-ACCESS] Restrict every read to the caller's Space. Require `reports.read` for the report and `accounts.read` for Account names and ids.

### Formal claim

ADR 0010 D4 ratifies ADR 0003 D4, ADR 0006 D1 and ADR 0009 D1.
`formal/b23-s2-net-worth-history/History.tla` checks one day for an asset and a liability.
`formal/b23-s2-net-worth-history/History.cfg` selects six invariants.
The asset takes three values, including an exact offset to the debt.
Each Account can have a known value, a gap in history, no balance, no rate or a disabled status.
The model varies the Wrapper, the Scope and the switch status independently.

### Category composition

`netWorthOf` takes the Account figures, Base currency, dates and evidence and returns a `NetWorthRead`.
The `Axis` supplies the two dates. The pure calculation performs no writes.
The same inputs give the same figures and omissions. This projection defines no custom composition.
`apps/api/src/services/insights/__tests__/net-worth.test.ts` exercises the typed calculation and the read in a transaction.

### Implementation correspondence

`Observe` models the projection in `netWorthOf`. It signs the covered amounts, groups the asset by Wrapper or kind and filters Account details.
`NoInventedBalance` distinguishes zero from a gap. `CompleteComparison` requires coverage of all enabled Accounts before a comparison.
`GroupTotals` checks the signed sum. `PreviousBase` checks the selected currency and switch status. `ScopeBound` protects Account ids.
The model assumes valid references and one Space. The database tests exercise deletion, grants, foreign keys and isolation.
The service tests cover dates, Valuations, flows, rounding, carry and the change across several days.
The S1 calculation checks the change identity over the full range.

### Verification

`formal/b23-s2-net-worth-history/spec-drift.json` links these criteria to the service tests and `apps/api/src/__tests__/net-worth-door.test.ts`.
The negative control exposes Account ids without the Scope. It must violate `ScopeBound`.
Restore the guard and check that the original state counts return.
