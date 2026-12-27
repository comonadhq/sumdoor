// The working calendar of the milestone forecast (programme.md §1, DZ-83): England and Wales
// working days, with the owner's recorded leave removed. Dates are Europe/London calendar dates
// written YYYY-MM-DD; instants are epoch milliseconds. Pure: nothing here reads the clock.
//   bun test tooling/forecast/calendar.test.ts

import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };

// Source: https://www.gov.uk/bank-holidays.json, division `england-and-wales`, every event from
// 2026-01-01 to 2027-12-31, read on 2026-10-12.
export const BANK_HOLIDAYS: readonly string[] = [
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
];

// Days the owner is away. Their only purpose is capacity: a day listed here is not a working day (DZ-68).
export const OWNER_LEAVE: readonly string[] = [];

export type Calendar = { from: string; to: string; off: ReadonlySet<string> };

/** The calendar of 2026 and 2027 whose days off are the bank holidays and the leave given. */
export function calendarOf(holidays: readonly string[], leave: readonly string[]): Calendar {
  return { from: "2026-01-01", to: "2027-12-31", off: new Set([...holidays, ...leave]) };
}

export const CALENDAR: Calendar = calendarOf(BANK_HOLIDAYS, OWNER_LEAVE);

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const LONDON = new Intl.DateTimeFormat(undefined, {
  calendar: "gregory",
  numberingSystem: "latn",
  timeZone: owner.timezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Whether `date` is a calendar date written YYYY-MM-DD: 2027-02-30 is not. */
export function isCalendarDate(date: string): boolean {
  const at = ISO_DATE.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === date;
}

function utcMidnight(date: string): number {
  if (!isCalendarDate(date)) throw new Error(`"${date}" is not a calendar date (YYYY-MM-DD)`);
  return Date.parse(`${date}T00:00:00Z`);
}

function londonClock(instant: number): { date: string; time: string } {
  if (!Number.isFinite(instant)) throw new Error(`${instant} is not an instant`);
  const parts = new Map(LONDON.formatToParts(instant).map((part) => [part.type, part.value]));
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const value = parts.get(type);
    if (value === undefined)
      throw new Error(`${owner.timezone} clock has no ${type} for ${instant}`);
    return value;
  };
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}:${part("second")}`,
  };
}

export function londonDate(instant: number): string {
  return londonClock(instant).date;
}

/** The instant a London calendar date begins. */
export function londonMidnight(date: string): number {
  const utc = utcMidnight(date);
  for (const candidate of [utc, utc - HOUR]) {
    const clock = londonClock(candidate);
    if (clock.date === date && clock.time === "00:00:00") return candidate;
  }
  throw new Error(`${date} has no midnight on the ${owner.timezone} clock`);
}

export function addDays(date: string, days: number): string {
  return new Date(utcMidnight(date) + days * DAY).toISOString().slice(0, 10);
}

export function isWorkingDay(date: string, calendar: Calendar = CALENDAR): boolean {
  const weekday = new Date(utcMidnight(date)).getUTCDay();
  if (date < calendar.from || date > calendar.to) {
    throw new Error(`${date} is outside the working calendar (${calendar.from} to ${calendar.to})`);
  }
  return weekday !== 0 && weekday !== 6 && !calendar.off.has(date);
}

export function firstWorkingDay(date: string, calendar: Calendar = CALENDAR): string {
  let day = date;
  while (!isWorkingDay(day, calendar)) day = addDays(day, 1);
  return day;
}

/** Working time between two instants, in days: the part of [from, to) inside working days. */
export function workingTime(from: number, to: number, calendar: Calendar = CALENDAR): number {
  for (const instant of [from, to]) {
    if (!Number.isFinite(instant)) throw new Error(`${instant} is not an instant`);
  }
  if (from > to) {
    throw new Error(
      `working time runs backwards: ${new Date(from).toISOString()} to ${new Date(to).toISOString()}`,
    );
  }
  let total = 0;
  const last = londonDate(to);
  for (let day = londonDate(from); day <= last; day = addDays(day, 1)) {
    const begins = londonMidnight(day);
    const ends = londonMidnight(addDays(day, 1));
    const overlap = Math.min(to, ends) - Math.max(from, begins);
    // An interval that ends on a day's first instant has no part in that day.
    if (overlap > 0 && isWorkingDay(day, calendar)) total += overlap;
  }
  return total / DAY;
}

/**
 * The date a simulated time falls on. `elapsed` is working days since 00:00 on the first working
 * day on or after `start`; a time in (k − 1, k] is that calendar's k-th working day, and 0 is the first.
 */
export function dateOfWorkingTime(
  start: string,
  elapsed: number,
  calendar: Calendar = CALENDAR,
): string {
  if (!Number.isFinite(elapsed) || elapsed < 0) {
    throw new Error(`${elapsed} is not a time in working days`);
  }
  let day = firstWorkingDay(start, calendar);
  for (let k = Math.max(1, Math.ceil(elapsed)); k > 1; k -= 1) {
    day = firstWorkingDay(addDays(day, 1), calendar);
  }
  return day;
}

/**
 * Working days from one date to another: those in (from, to]. With `to` the earlier date, the
 * count from `to` to `from`, negated.
 */
export function workingDaysBetween(
  from: string,
  to: string,
  calendar: Calendar = CALENDAR,
): number {
  for (const date of [from, to]) utcMidnight(date);
  if (to < from) return 0 - workingDaysBetween(to, from, calendar);
  let count = 0;
  for (let day = addDays(from, 1); day <= to; day = addDays(day, 1)) {
    if (isWorkingDay(day, calendar)) count += 1;
  }
  return count;
}
