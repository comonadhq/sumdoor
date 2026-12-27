# B12/S1 contract: the history of FX rates

- `[criterion:B12-S1-CURRENCY-FRONTIER]` The daily load of `fx.daily` reads the latest stored date of each currency separately. It writes each later publication for that currency, up to the date of the run (`LoadReachesEachCurrency`). The backfill of one currency does not move the frontier of another currency.
- `[criterion:B12-S1-CURRENCY-ISOLATION]` The backfill writes the history of each currency in one transaction. A currency that fails leaves the other currencies stored, and the run ends with an error that names it. The next run fills that currency (`WholeHistoryHasNoGap`).
- `[criterion:B12-S1-SHORT-HISTORY]` The backfill of a currency with stored rows needs a history that reaches its latest stored publication. A shorter history writes nothing for that currency, and the run ends with an error that names it (`WholeHistoryHasNoGap`). The next run with a complete history fills it.
- `[criterion:B12-S1-DAY-COMMITS]` The daily load writes all rates of one date in one transaction, in date order. A date that fails ends the load and keeps the dates before it. The next run writes from that date (`WholeHistoryHasNoGap`).
- `[criterion:B12-S1-CARRY]` `rateDaysToWrite` gives a carried day only when the publications show that the ECB skipped it. It gives no day after the date of the run (`NoRateAfterItsDay`). Runs on each day of a range write the same days as one run at the end of the range.
- `[criterion:B12-S1-RATE-READ]` `lookupRate` answers the rate of a pair and the date of that rate. It answers null where a rate is missing, and never 1 between two different currencies (I10).
- `[criterion:B12-S1-SEED-RATES]` `tooling/seed-fx-rates.ts` renders the rates of the seeded months through the same reader and the same carry rule. A second run replaces only its own part of `seed/lanes/c.sql`.
- `[criterion:B12-S1-RUN-DAY]` A run that names no date takes `today("Etc/UTC")`, as T31 gives it.
