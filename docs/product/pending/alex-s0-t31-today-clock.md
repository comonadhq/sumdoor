# Pending register rows — `alex/s0-t31-today-clock`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-285 | **T31 lands the clock before B06/S6, and the persona and state captures move to B06/S6.** DS-162 put T31 after B06/S6, and DZ-100 defers that Session, so `bun run shots` is not on `main`. T31 lands `today()`, `SEEDED_TODAY`, the pins, Access's `timeZone` and the refusal in the Playwright config. B06/S6 builds `--persona`, the `--as-<name>` and `--state-<state>` names, and the refusal of `bun run shots` with no `SUMDOOR_TODAY`. Where DS-162 is silent: outside production, a `SUMDOOR_TODAY` that is no calendar date makes `today()` throw at the call, never at import, and a blank one reads the clock. A hosted runtime logs its one error at the first call of `today()`, once for each process. `timeZone` answers null for a Space that the caller cannot see, as for a User with no time zone. The Playwright config reads the pin from the shell first and then from the root `.env`, so a run against a Provider sandbox can leave the API unpinned (B13). | 2026-12-24 | session S0 (T31) | `apps/api/src/api/today.ts`; `apps/api/src/services/access/read-contracts.ts`; `apps/dashboard/e2e/lane.ts` | T31 (#302); B06/S6 |
