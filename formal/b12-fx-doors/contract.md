# B12/S4 contract: the Doors of the FX rates

- `[criterion:B12-S4-RATE]` `rateOn` is `ready` with the rate string of `lookupRate` and the date of its row. That date is never after the day asked (`NoRateAfterItsDay`). Where a rate is missing, it is `not_available` with `missing_rate` (`NoFigureWithoutRate`, I10).
- `[criterion:B12-S4-CONVERT]` `convertOn` gives the minor units of `convert()` at the rate of `lookupRate`, with each exponent from `currencies`. A currency into itself keeps its amount at rate `1.0000000000` with no stored rate. Two different currencies never convert at 1:1 for a missing rate (`OneOnlyIntoItself`, I10). It throws a `MoneyError` when the converted amount is no safe integer.
- `[criterion:B12-S4-DAY]` A call with no date reads today in the time zone of the User, and in UTC where the User has none. A call with a date does not read the clock.
- `[criterion:B12-S4-READ-BACK]` One call gives the owner the same rate string, dates, integers and `source: 'ecb'` on tRPC, REST `/v1`, the MCP tool and `sumdoor fx --json`.
- `[criterion:B12-S4-MISSING]` A missing rate answers `not_available` with `missing_rate` on the four Doors, with no figure and no source. `XXX` is a code that `currencies` holds, so it answers the same and not 400.
- `[criterion:B12-S4-REFUSED-INPUT]` A code that `currencies` does not hold answers 400 `BAD_REQUEST` and names its field. A malformed input and a converted amount that is too large also answer 400, and never 500.
- `[criterion:B12-S4-PERSONAS]` A key without `reports.read` gets 403 `SCOPE_REQUIRED` with `requiredScope: 'reports.read'` (`ScopeBeforeRate`). A call with no bearer gets 401. A tool in `disabled_tools` is not in `tools/list`.
- `[criterion:B12-S4-ATTRIBUTION]` Each tool description, the `source` field in OpenAPI, the help and the table of `sumdoor fx` name the European Central Bank as the source. They also state that a rate that does not start from EUR is calculated.
- `[criterion:B12-S4-ROUNDING]` `convert()` over the rates of one ECB publication gives the fixed figures of the rounding spec, byte for byte. A tie goes to the even unit.
- `[criterion:B12-S4-EASTER]` The run of Easter Tuesday carries the rates of Thursday over Good Friday, Saturday, Sunday and Easter Monday, each day with `provider: 'ecb-carry'`. An amount on one of these days converts at the cross rate of Thursday.
