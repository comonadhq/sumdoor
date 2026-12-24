# Pending register rows — `alex/s0-t31-today-clock`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-285 | **T31 lands the clock before B06/S6, and the persona and state captures move to B06/S6.** DS-162 put T31 after B06/S6. `docs/plans/w1-ledger-csv-delivery.md` puts B06/S6 out of the W1 scope, so `bun run shots` is not on `main`. DZ-100 is not the reason: in B06/S6 it defers only the hosted checks and the `apps/docs` logo. T31 lands `today()`, `SEEDED_TODAY`, the pins, Access's `timeZone` and the refusal in the Playwright config. B06/S6 builds `--persona`, the `--as-<name>` and `--state-<state>` names, and the refusal of `bun run shots` with no `SUMDOOR_TODAY`. B08/S2 starts in one of two ways: the local part of B06/S6 lands first, or B08/S2 takes its captures by hand with the file names of DS-162 (4). B06/S1 also took its screenshots by hand. Where DS-162 is silent: outside production, a `SUMDOOR_TODAY` that is no calendar date makes `today()` throw at the call, never at import, and a blank one reads the clock. A hosted runtime logs its one error at the first call of `today()`, once for each process. `timeZone` answers null for a Space that the caller cannot see, as for a User with no time zone. The Playwright config reads the pin from the shell first and then from the root `.env`, so a run against a Provider sandbox can leave the API unpinned (B13). | 2026-12-24 | session S0 (T31) | `apps/api/src/api/today.ts`; `apps/api/src/services/access/read-contracts.ts`; `apps/dashboard/e2e/lane.ts`; `blocks/B06.md` (S6); `blocks/B08.md` Open question 20 | T31 (#302); B06/S6; B08/S2 |
