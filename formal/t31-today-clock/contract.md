# T31 contract: the clock of the API, the pinned day and Access's time zone

- `[criterion:T31-TODAY-CLOCK]` `today(timeZone)` in `apps/api/src/api/today.ts` gives the calendar date in an IANA time zone, and in `Etc/UTC` for a null or absent one. Outside production a valid `SUMDOOR_TODAY` is the answer for every zone. `today()` throws on a malformed one at the call, never at import (`MalformedPinNeverAnswers`). In production the clock is the answer (`ProductionReadsClock`), and one error for each process reports the ignored pin (`IgnoredPinReportedOnce`).
- `[criterion:T31-ONE-CLOCK]` `runFxDaily`, the Trigger task `fx.daily` and the MCP instructions take their day from `today()`. An `fx.daily` run that names no date takes `today("Etc/UTC")`, never the date of its cron timestamp. The MCP instructions take the time zone of the User.
- `[criterion:T31-TIME-ZONE]` `timeZone(db, spaceId)` in `apps/api/src/services/access/read-contracts.ts` gives `users.timezone` of the User of the Space. A User reads null for the Space of another User.
- `[criterion:T31-PINNED-DAY]` `.env.example`, the workflow `env` of `check.yml` and the `gates` job of `production.yml` set `SUMDOOR_TODAY` to `SEEDED_TODAY` of `@sumdoor/supabase`.
- `[criterion:T31-HOSTED-UNPINNED]` No other job of `production.yml` sets `SUMDOOR_TODAY`.
