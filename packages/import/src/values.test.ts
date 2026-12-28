import { expect, test } from "bun:test";

import { figure, inferDecimal } from "./amount";
import { calendarDate, inferDateFormat } from "./date";

test("minor units stay exact through signs, grouping, precision and the safe integer boundary", () => {
  for (const group of [",", " ", "\u00a0", "\u202f", "'", "’"]) {
    expect(figure(` −1${group}234.5600 `, "point", 2)).toBe(-123456);
  }
  expect(figure("+1.234,5", "comma", 2)).toBe(123450);
  expect(figure("90071992547409.82", "point", 2)).toBe(9007199254740982);
  expect(figure("-90071992547409.91", "point", 2)).toBe(-9007199254740991);
  expect(figure("90071992547409.92", "point", 2)).toBe("amount_out_of_range");
  expect(figure("1.001", "point", 2)).toBe("amount_excess_precision");
  expect(figure("0.29", "point", 2)).toBe(29);
  expect(figure("10.000", "point", 0)).toBe(10);
  for (const bad of ["1,2.00", "1,000.2 333", "--5", "+ 1", "12e4", "1.", "1.2.3", "1.2,00"]) {
    expect(figure(bad, "point", 2)).toBe("amount_unreadable");
  }
});

test("[control:B11-GROUPING] a figure must use the same separator for every group", () => {
  expect(figure("1 234,500", "point", 2)).toBe("amount_unreadable");
  expect(figure("1 234.500", "comma", 2)).toBe("amount_unreadable");
  expect(figure("1'234.500", "comma", 2)).toBe("amount_unreadable");
  expect(figure("1,234 567.89", "point", 2)).toBe("amount_unreadable");
  expect(figure("1,234'567.89", "point", 2)).toBe("amount_unreadable");
  expect(figure("1,234,567.89", "point", 2)).toBe(123456789);
  expect(figure("1'234'567,89", "comma", 2)).toBe(123456789);
});

test("a grouping separator distinguishes three decimal places from another group", () => {
  expect(inferDecimal(["1 234,500"])).toBe("comma");
  expect(inferDecimal(["1 234,567"])).toBe("comma");
  expect(inferDecimal(["1 234.500"])).toBe("point");
  expect(inferDecimal(["1'234.500"])).toBe("point");
});

test("a column settles the decimal mark or reports both readings", () => {
  expect(inferDecimal(["1,234"])).toBeUndefined();
  expect(inferDecimal(["1,234", "0.43"])).toBe("point");
  expect(inferDecimal(["1.234,567"])).toBe("comma");
  expect(inferDecimal(["1.234.567"])).toBe("comma");
  expect(inferDecimal(["1,2", "1.2"])).toBeUndefined();
  expect(inferDecimal(["100", "0"])).toBe("point");
});

test("written calendar dates keep their day, including at offsets across midnight", () => {
  for (const cell of [
    "2024-02-29",
    "2024-02-29T00:01:33+14:00",
    "29.02.24 23:30-1200",
    "29 2 2024 08:40 UTC",
    "29/02/24 08:40:00 Europe/Paris",
  ]) {
    expect(calendarDate(cell, "dmy")).toBe("2024-02-29");
  }
  expect(calendarDate("31/12/99", "dmy")).toBe("2099-12-31");
  for (const bad of ["29.02.2023", "31/04/26", "12-32-25", "01/01/2024 25:61", "10/04/23x"])
    expect(calendarDate(bad, "dmy")).toBeNull();
  expect(inferDateFormat(["01/02/26"])).toBeUndefined();
  expect(inferDateFormat(["01/02/26", "13/02/26"])).toBe("dmy");
  expect(inferDateFormat(["01/02/26", "02/14/26"])).toBe("mdy");
  expect(inferDateFormat(["2026/01/02"])).toBe("ymd");
});

test.each(["2026-99-99", "2026-01-02 badstuff"])(
  "invalid ISO text %s cannot set the date order",
  (text) => {
    expect(inferDateFormat([text, "05/05/2026"])).toBe("dmy");
    expect(inferDateFormat([text])).toBe("dmy");
  },
);

test("[control:B11-DATES] ISO dates leave the order of other dates open", () => {
  expect(inferDateFormat(["2026-01-15", "05/05/2026"])).toBe("dmy");
  expect(inferDateFormat(["2026-01-15", "05/06/2026"])).toBeUndefined();
  expect(inferDateFormat(["05/05/2026", "2026-01-15", "05/13/2026"])).toBe("mdy");
  expect(inferDateFormat(["2026-01-15"])).toBe("ymd");
});

test("non-ISO year-first dates conflict with day-first or month-first dates", () => {
  expect(inferDateFormat(["2026/01/05", "05/05/2026"])).toBeUndefined();
  expect(inferDateFormat(["05/05/2026", "2026/01/05"])).toBeUndefined();
});
