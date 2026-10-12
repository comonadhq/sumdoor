import { describe, expect, test } from "bun:test";
import {
  addDays,
  BANK_HOLIDAYS,
  CALENDAR,
  type Calendar,
  calendarOf,
  dateOfWorkingTime,
  firstWorkingDay,
  isWorkingDay,
  londonDate,
  londonMidnight,
  OWNER_LEAVE,
  workingDaysBetween,
  workingTime,
} from "./calendar";

const at = (iso: string): number => Date.parse(iso);
const HOUR = 1 / 24;

describe("the working calendar", () => {
  test("the vendored bank holidays are the sixteen England and Wales dates of 2026 and 2027", () => {
    expect(BANK_HOLIDAYS).toEqual([
      "2026-01-01",
      "2026-04-03",
      "2026-04-06",
      "2026-05-04",
      "2026-05-25",
      "2026-08-31",
      "2026-12-25",
      "2026-12-28",
      "2027-01-01",
      "2027-03-26",
      "2027-03-29",
      "2027-05-03",
      "2027-05-31",
      "2027-08-30",
      "2027-12-27",
      "2027-12-28",
    ]);
    expect(CALENDAR.from).toBe("2026-01-01");
    expect(CALENDAR.to).toBe("2027-12-31");
  });

  test("no leave is recorded, and a day of leave is a day off like a bank holiday", () => {
    expect(OWNER_LEAVE).toEqual([]);
    expect(CALENDAR).toEqual(calendarOf(BANK_HOLIDAYS, OWNER_LEAVE));
    const withLeave = calendarOf(BANK_HOLIDAYS, ["2026-10-13"]);
    expect([withLeave.from, withLeave.to]).toEqual([CALENDAR.from, CALENDAR.to]);
    expect(isWorkingDay("2026-10-13")).toBe(true);
    expect(isWorkingDay("2026-10-13", withLeave)).toBe(false);
    expect(isWorkingDay("2026-12-28", withLeave)).toBe(false);
    expect(isWorkingDay("2026-12-28", calendarOf([], ["2026-10-13"]))).toBe(true);
    // Monday 12:00 to Wednesday 12:00 London, with Tuesday on leave: two half days.
    expect(
      workingTime(at("2026-10-12T11:00:00Z"), at("2026-10-14T11:00:00Z"), withLeave),
    ).toBeCloseTo(1, 12);
    expect(dateOfWorkingTime("2026-10-12", 2, withLeave)).toBe("2026-10-14");
    expect(workingDaysBetween("2026-10-12", "2026-10-14", withLeave)).toBe(1);
  });

  test("2026-12-28 is not a working day", () => {
    expect(isWorkingDay("2026-12-28")).toBe(false);
    expect(isWorkingDay("2026-12-25")).toBe(false);
    expect(isWorkingDay("2026-12-24")).toBe(true);
    expect(isWorkingDay("2026-12-29")).toBe(true);
  });

  test("a working day is a Monday to Friday that is neither a bank holiday nor leave", () => {
    expect(isWorkingDay("2026-10-09")).toBe(true);
    expect(isWorkingDay("2026-10-10")).toBe(false);
    expect(isWorkingDay("2026-10-11")).toBe(false);
    expect(isWorkingDay("2026-10-12")).toBe(true);
    const withLeave: Calendar = { ...CALENDAR, off: new Set([...CALENDAR.off, "2026-10-12"]) };
    expect(isWorkingDay("2026-10-12", withLeave)).toBe(false);
    expect(firstWorkingDay("2026-10-10", withLeave)).toBe("2026-10-13");
  });

  test("a date after 2027-12-31 throws, and so does one before the calendar starts", () => {
    expect(isWorkingDay("2027-12-31")).toBe(true);
    expect(() => isWorkingDay("2028-01-03")).toThrow(
      "2028-01-03 is outside the working calendar (2026-01-01 to 2027-12-31)",
    );
    expect(() => isWorkingDay("2028-01-01")).toThrow("outside the working calendar");
    expect(() => isWorkingDay("2025-12-31")).toThrow("outside the working calendar");
    expect(() => dateOfWorkingTime("2027-12-30", 3)).toThrow("2028-01-01 is outside");
    expect(() => workingTime(at("2027-12-31T12:00:00Z"), at("2028-01-01T12:00:00Z"))).toThrow(
      "2028-01-01 is outside",
    );
    // An interval that ends as 2028 begins lies inside 31 December 2027, a Friday: twelve hours.
    expect(workingTime(at("2027-12-31T12:00:00Z"), at("2028-01-01T00:00:00Z"))).toBeCloseTo(
      0.5,
      12,
    );
    expect(() => workingTime(at("2027-12-31T12:00:00Z"), at("2028-01-01T00:00:01Z"))).toThrow(
      "2028-01-01 is outside",
    );
  });

  test("isWorkingDay, addDays and workingDaysBetween refuse a string that is not a calendar date", () => {
    expect(() => isWorkingDay("2026-02-30")).toThrow('"2026-02-30" is not a calendar date');
    expect(() => isWorkingDay("12 October")).toThrow("is not a calendar date");
    expect(() => addDays("2026-13-01", 1)).toThrow("is not a calendar date");
    expect(() => workingDaysBetween("2026-12-01", "2026-12-99")).toThrow(
      '"2026-12-99" is not a calendar date',
    );
    expect(() => workingDaysBetween("2026-13-01", "2026-12-01")).toThrow(
      '"2026-13-01" is not a calendar date',
    );
  });
});

describe("London dates", () => {
  test("an instant belongs to the London date, an hour ahead of UTC in summer", () => {
    expect(londonDate(at("2026-10-09T23:30:00Z"))).toBe("2026-10-10");
    expect(londonDate(at("2026-10-09T22:59:59Z"))).toBe("2026-10-09");
    expect(londonDate(at("2026-11-09T23:30:00Z"))).toBe("2026-11-09");
  });

  test("a London date begins at 23:00 UTC the day before in summer and at 00:00 UTC in winter", () => {
    expect(londonMidnight("2026-10-12")).toBe(at("2026-10-11T23:00:00Z"));
    expect(londonMidnight("2026-10-25")).toBe(at("2026-10-24T23:00:00Z"));
    expect(londonMidnight("2026-10-26")).toBe(at("2026-10-26T00:00:00Z"));
    expect(londonMidnight("2027-03-28")).toBe(at("2027-03-28T00:00:00Z"));
    expect(londonMidnight("2027-03-29")).toBe(at("2027-03-28T23:00:00Z"));
  });

  test("every working day of the calendar is 24 hours long", () => {
    const lengths = new Set<number>();
    for (let day = CALENDAR.from; day <= CALENDAR.to; day = addDays(day, 1)) {
      if (isWorkingDay(day)) lengths.add(londonMidnight(addDays(day, 1)) - londonMidnight(day));
    }
    expect([...lengths]).toEqual([24 * 3_600_000]);
  });
});

describe("working time between two instants", () => {
  test("inside one working day it is the hours over 24", () => {
    expect(workingTime(at("2026-10-12T09:00:00Z"), at("2026-10-12T15:00:00Z"))).toBeCloseTo(
      6 * HOUR,
      12,
    );
    expect(workingTime(at("2026-10-12T09:00:00Z"), at("2026-10-12T09:00:00Z"))).toBe(0);
  });

  test("a weekend between the two instants adds nothing", () => {
    // Friday 20:00 London to Monday 02:00 London: four hours of Friday and two of Monday.
    expect(workingTime(at("2026-10-09T19:00:00Z"), at("2026-10-12T01:00:00Z"))).toBeCloseTo(
      6 * HOUR,
      12,
    );
    // Saturday to Sunday.
    expect(workingTime(at("2026-10-10T08:00:00Z"), at("2026-10-11T20:00:00Z"))).toBe(0);
  });

  test("a bank holiday adds nothing", () => {
    // Thursday 24 December 12:00 to Tuesday 29 December 12:00: the 25th and the 28th are holidays.
    expect(workingTime(at("2026-12-24T12:00:00Z"), at("2026-12-29T12:00:00Z"))).toBeCloseTo(1, 12);
  });

  test("the day changes at London midnight, not at UTC midnight", () => {
    // 23:30 UTC on Friday 9 October is 00:30 on Saturday in London.
    expect(workingTime(at("2026-10-09T22:30:00Z"), at("2026-10-09T23:30:00Z"))).toBeCloseTo(
      0.5 * HOUR,
      12,
    );
    // 23:30 on Sunday to 00:30 on Monday in London: the half hour of Monday.
    expect(workingTime(at("2026-10-11T22:30:00Z"), at("2026-10-11T23:30:00Z"))).toBeCloseTo(
      0.5 * HOUR,
      12,
    );
    // 23:30 on Monday to 00:30 on Tuesday in London: the whole hour, on two working days.
    expect(workingTime(at("2026-10-12T22:30:00Z"), at("2026-10-12T23:30:00Z"))).toBeCloseTo(
      HOUR,
      12,
    );
    // 10:00 on Monday to 00:30 on Tuesday in London.
    expect(workingTime(at("2026-10-12T09:00:00Z"), at("2026-10-12T23:30:00Z"))).toBeCloseTo(
      14.5 * HOUR,
      12,
    );
  });

  test("an interval that runs backwards, or an end that is no instant, is refused", () => {
    expect(() => workingTime(at("2026-10-12T10:00:00Z"), at("2026-10-12T09:00:00Z"))).toThrow(
      "working time runs backwards: 2026-10-12T10:00:00.000Z to 2026-10-12T09:00:00.000Z",
    );
    expect(() => workingTime(Number.NaN, at("2026-10-12T09:00:00Z"))).toThrow(
      "NaN is not an instant",
    );
    expect(() => workingTime(at("2026-10-12T09:00:00Z"), at("not a time"))).toThrow(
      "NaN is not an instant",
    );
    expect(() => workingTime(at("2026-10-12T09:00:00Z"), Number.POSITIVE_INFINITY)).toThrow(
      "Infinity is not an instant",
    );
  });
});

describe("a simulated time as a date", () => {
  test("a time in (k − 1, k] is the k-th working day on or after the start, and 0 is the first", () => {
    expect(dateOfWorkingTime("2026-10-12", 0)).toBe("2026-10-12");
    expect(dateOfWorkingTime("2026-10-12", 0.25)).toBe("2026-10-12");
    expect(dateOfWorkingTime("2026-10-12", 1)).toBe("2026-10-12");
    expect(dateOfWorkingTime("2026-10-12", 1.01)).toBe("2026-10-13");
    expect(dateOfWorkingTime("2026-10-12", 5)).toBe("2026-10-16");
    expect(dateOfWorkingTime("2026-10-12", 5.5)).toBe("2026-10-19");
  });

  test("the start moves forward to the first working day", () => {
    expect(dateOfWorkingTime("2026-10-10", 0)).toBe("2026-10-12");
    expect(dateOfWorkingTime("2026-10-10", 2)).toBe("2026-10-13");
  });

  test("bank holidays are stepped over", () => {
    expect(dateOfWorkingTime("2026-12-24", 2)).toBe("2026-12-29");
    expect(dateOfWorkingTime("2026-12-31", 2)).toBe("2027-01-04");
  });

  test("a negative or non-finite time is refused", () => {
    expect(() => dateOfWorkingTime("2026-10-12", -1)).toThrow("-1 is not a time in working days");
    expect(() => dateOfWorkingTime("2026-10-12", Number.NaN)).toThrow("NaN is not a time");
  });
});

describe("working days between two dates", () => {
  test("it counts the working days after the first date up to the second", () => {
    expect(workingDaysBetween("2026-11-02", "2026-11-02")).toBe(0);
    expect(workingDaysBetween("2026-11-02", "2026-11-04")).toBe(2);
    expect(workingDaysBetween("2026-10-30", "2026-11-02")).toBe(1);
    expect(workingDaysBetween("2026-12-24", "2026-12-29")).toBe(1);
    // The first date is left out and the second counted: Saturday to Monday is 1, Friday to Saturday 0.
    expect(workingDaysBetween("2026-10-10", "2026-10-12")).toBe(1);
    expect(workingDaysBetween("2026-10-09", "2026-10-10")).toBe(0);
  });

  test("with the second date the earlier, it is the count from the second to the first, negated", () => {
    expect(workingDaysBetween("2026-11-02", "2026-10-26")).toBe(-5);
    expect(workingDaysBetween("2026-11-02", "2026-10-30")).toBe(-1);
    expect(workingDaysBetween("2026-10-11", "2026-10-10")).toBe(0);
    // The last two pairs of the test above, the other way round.
    expect(workingDaysBetween("2026-10-12", "2026-10-10")).toBe(-1);
    expect(workingDaysBetween("2026-10-10", "2026-10-09")).toBe(0);
  });
});
