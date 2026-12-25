import { describe, expect, test } from "bun:test";

import { type CadenceHint, type Month, parseCadenceHint, parsePayeeHints } from "./hints";

const ALL_MONTHS: readonly Month[] = [
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "11",
  "12",
];

describe("parseCadenceHint", () => {
  const readable: readonly CadenceHint[] = [
    { every: "month", count: 10, starts: "04" },
    { every: "month", count: 2, starts: "01" },
    { every: "month", count: 11, starts: "12" },
    { months: ["02", "05", "08", "11"] },
    { months: ["12"] },
    { months: ALL_MONTHS.slice(0, 11) },
  ];
  test.each(readable)("reads %j", (hint) => {
    expect(parseCadenceHint(hint)).toEqual({ ok: true, value: hint });
  });

  test.each([
    ["both forms", { every: "month", count: 10, starts: "04", months: ["04"] }],
    ["a count of 1", { every: "month", count: 1, starts: "04" }],
    ["a count of 12", { every: "month", count: 12, starts: "04" }],
    ["a fractional count", { every: "month", count: 2.5, starts: "04" }],
    ["a count written as text", { every: "month", count: "10", starts: "04" }],
    ["another interval", { every: "quarter", count: 4, starts: "02" }],
    ["no start", { every: "month", count: 10 }],
    ["a start outside the year", { every: "month", count: 10, starts: "13" }],
    ["a start with one digit", { every: "month", count: 10, starts: "4" }],
    ["no month", { months: [] }],
    ["twelve months", { months: ALL_MONTHS }],
    ["months out of order", { months: ["06", "02"] }],
    ["a month twice", { months: ["06", "06"] }],
    ["a month outside the year", { months: ["00"] }],
    ["a month as a number", { months: [6] }],
    ["a day beside months", { months: ["06"], day: 16 }],
    ["a day beside a start", { every: "month", count: 10, starts: "01", day: 15 }],
    ["a list", ["06"]],
    ["null", null],
    ["text", "monthly"],
  ])("refuses %s", (_name, hint) => {
    expect(parseCadenceHint(hint).ok).toBe(false);
  });
});

describe("parsePayeeHints", () => {
  test("reads lower-case phrases of 3 to 40 characters, accents kept", () => {
    const hints = ["tax", "taxe foncière", "x".repeat(40)];
    expect(parsePayeeHints(hints)).toEqual({ ok: true, value: hints });
    expect(parsePayeeHints([])).toEqual({ ok: true, value: [] });
  });

  test.each([
    ["an upper-case letter", ["Council"]],
    ["a space at an end", ["council "]],
    ["2 characters", ["tv"]],
    ["41 characters", ["x".repeat(41)]],
    ["the same phrase twice", ["council", "council"]],
    ["an element that is not text", [42]],
    ["text in place of a list", "council"],
  ])("refuses %s", (_name, hints) => {
    expect(parsePayeeHints(hints).ok).toBe(false);
  });
});
