# Pending register rows — `alex/s0-561-access-account-count`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-305 | **`profile.update` locks the User row and the Space row before it counts the Accounts of the Space.** `services/access/profile.ts` imports `accountCount` from Ledger's `read-contracts.ts` and calls it in the transaction of the Door. An Account insert holds a `FOR KEY SHARE` lock on its Space row through the foreign key. The `FOR UPDATE` lock of `lockProfile` conflicts with that lock. A change of the Base currency thus waits for an open Account insert, then counts that Account and answers 409 `base_currency_locked`. An Account insert that starts later waits until the profile change commits. A count before the lock lets both changes commit. `FOR NO KEY UPDATE` does not conflict with `FOR KEY SHARE`, so #557 can use it only for a call that does not change the Base currency. A test in `profile.test.ts` holds an Account insert open and fails if the count comes first or if the lock is weaker. | 2026-12-24 | session S0 (#561) | `apps/api/src/services/access/profile.ts`; `apps/api/src/__tests__/profile.test.ts` | S0 (#561); #557; T37 (#308) |
