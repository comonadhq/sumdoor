import { expect, test } from "bun:test";

import { createLoader } from "nuqs/server";

import { FLOW_PARAMS, flowQuery, movePeriod } from "./flow";

const load = createLoader(FLOW_PARAMS);
test("server defaults stay on the server and sheet keys do not change the report", () => {
  expect(flowQuery(load(""))).toEqual({ period: "month" });
  expect(
    flowQuery(load("?from=2026-08-01&to=2026-09-01&basis=cash&node=x&sheet=flow&id=y")),
  ).toEqual({ from: "2026-08-01", to: "2026-09-01", basis: "cash" });
  expect(flowQuery(load("?from=2026-09-01&to=2026-08-01&basis=bad"))).toEqual({});
});
test("scrubbing respects leap days, inclusive custom widths and year boundaries", () => {
  expect(movePeriod("month", { from: "2024-03-01", to: "2024-03-31" }, -1)).toEqual({
    from: "2024-02-01",
    to: "2024-02-29",
  });
  expect(movePeriod("custom", { from: "2026-09-29", to: "2026-10-01" }, 1)).toEqual({
    from: "2026-10-02",
    to: "2026-10-04",
  });
  expect(movePeriod("quarter", { from: "2026-01-01", to: "2026-03-31" }, -1)).toEqual({
    from: "2025-10-01",
    to: "2025-12-31",
  });
});
