import { expect, test } from "bun:test";

import { isAfter, LAST_DATE } from "./history-start";

test.each([
  ["2026-10-31", "2026-10-31", false],
  ["2026-11-01", "2026-10-31", true],
  ["2026-10-30", "2026-10-31", false],
  ["12026-02-03", "2026-10-31", true],
  ["10000-01-01", LAST_DATE, true],
  [LAST_DATE, LAST_DATE, false],
  ["", LAST_DATE, false],
])("isAfter(%p, %p) is %p", (date, limit, expected) => {
  expect(isAfter(date, limit)).toBe(expected);
});
