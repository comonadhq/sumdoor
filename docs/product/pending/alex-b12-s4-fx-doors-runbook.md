# Pending register rows — `alex/b12-s4-fx-doors-runbook`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B12 | in progress (S4) — [#593](https://github.com/comonadhq/sumdoor/pull/593) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-55 | **A converted amount that is no safe integer answers 400 on the Door, and `convertOn` throws.** `convert()` refuses an amount outside ±(2^53 − 1). The caller sent the amount, so `fx_rates_convert` answers `BAD_REQUEST` with `amountMinor: the converted amount is too large`. The contract `convertOn` keeps the `MoneyError` with the code `out_of_range`, because `missing_rate` would be false. A context that calls it decides what its own answer is. | 2026-12-25 | session B12/S4 | `apps/api/src/services/fx/door-reads.ts`; `apps/api/src/services/fx/read-contracts.ts` | B12/S4, B15, B22, B23, B27 |
| DS-56 | **The attribution of the ECB also states that a rate is calculated.** The terms of the ECB ask for its name as the source, and for a statement when a figure is changed. An inverse rate and a cross rate are calculated from two euro rates. Each place that names the source in the words of B12 Open question 29 thus adds one sentence: "A rate that does not start from EUR is calculated from these euro rates." The metadata of a REST Door has only a summary, so OpenAPI carries the words on the `source` field of each answer. | 2026-12-25 | session B12/S4 | `apps/api/src/services/fx/door-reads.ts`; `packages/cli/src/cli.ts`; `NOTICE.md` §2.3 | B12/S4, and each Block that gives a rate |
| DS-57 | **`_app.ts` has no lane sections, so a lane adds its import and one line at the end of the router.** The brief names a section of lane C that the file does not have on any branch. B08/S1 and B10/S5 add their routers in the same way. The test of the four Doors runs the CLI, so `apps/api` now has `@sumdoor/cli` as a development dependency. The gate of the deploy filters then asks for `packages/cli/**` in three filters of `production.yml`. The Spine owns that file, so this is a crossing, with the same three lines as in B08/S1. | 2026-12-25 | session B12/S4 | `apps/api/src/trpc/routers/_app.ts`; `.github/workflows/production.yml` | B12/S4 |
