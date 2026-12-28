import type { DateFormat } from "./mapping";

const isoPrefix = /^\d{4}-\d\d-\d\d/;
const dateCell =
  /^(\d{1,4})([-/. ])(\d{1,2})\2(\d{1,4})(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?: ?(?:[A-Za-z]{1,5}|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?))?)?$/;

function daysInMonth(year: number, month: number) {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function iso(year: number, month: number, day: number) {
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

export function tomorrow(loadDate: string) {
  const year = Number(loadDate.slice(0, 4));
  const month = Number(loadDate.slice(5, 7));
  const day = Number(loadDate.slice(8));
  if (day < daysInMonth(year, month)) return iso(year, month, day + 1);
  return month === 12 ? iso(year + 1, 1, 1) : iso(year, month + 1, 1);
}

export function calendarDate(cell: string, format: DateFormat): string | null {
  const text = cell.trim();
  const match = dateCell.exec(text);
  if (!match) return null;
  const [, first = "", , middle = "", last = ""] = match;
  const order = isoPrefix.test(text) ? "ymd" : format;
  const yearText = order === "ymd" ? first : last;
  if (
    (yearText.length !== 4 && (order === "ymd" || yearText.length !== 2)) ||
    (order === "ymd" ? last : first).length > 2
  )
    return null;
  const year = Number(yearText.length === 2 ? "20" + yearText : yearText);
  const month = Number(order === "mdy" ? first : middle);
  const day = Number(order === "mdy" ? middle : order === "ymd" ? last : first);
  if (!year || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return iso(year, month, day);
}

export function inferDateFormat(cells: readonly string[]): DateFormat | undefined {
  const possible = new Set<DateFormat>();
  let ambiguous = false;
  let isoSeen = false;
  let dmyMdySeen = false;
  for (const cell of cells) {
    const text = cell.trim();
    if (isoPrefix.test(text)) {
      isoSeen ||= calendarDate(text, "ymd") !== null;
      continue;
    }
    if (calendarDate(text, "ymd")) possible.add("ymd");
    const dmy = calendarDate(text, "dmy");
    const mdy = calendarDate(text, "mdy");
    if (dmy && mdy) {
      dmyMdySeen = true;
      ambiguous ||= dmy !== mdy;
    } else if (dmy) possible.add("dmy");
    else if (mdy) possible.add("mdy");
  }
  if (possible.size > 1 || (possible.has("ymd") && dmyMdySeen)) return undefined;
  if (ambiguous && possible.size === 0) return undefined;
  return possible.values().next().value ?? (isoSeen && !dmyMdySeen ? "ymd" : "dmy");
}
