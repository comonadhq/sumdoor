import { describe, expect, test } from "bun:test";

import { coverageOf } from "../transactions";

const MARCH = "2026-03-01";
const MAY = "2026-05-01";

describe("the coverage of a period", () => {
  test.each([
    ["no date filter", [MARCH, null], {}, { isShallow: false }],
    ["a start on the latest history start", [MARCH, MAY], { dateFrom: MAY }, { isShallow: false }],
    [
      "a start one day before the latest history start",
      [MAY, MARCH],
      { dateFrom: "2026-04-30" },
      { isShallow: true, completeFrom: MAY },
    ],
    [
      "an end with no start",
      [MARCH],
      { dateTo: "2026-06-30" },
      { isShallow: true, completeFrom: MARCH },
    ],
    ["an Account with no history start", [MARCH, null], { dateFrom: MAY }, { isShallow: true }],
    ["no listed Account", [], { dateFrom: MARCH }, { isShallow: false }],
  ])("[control:B09-S1-COVERAGE] %s", (_case, starts, period, coverage) => {
    expect(coverageOf(starts, period)).toEqual(coverage);
  });
});
