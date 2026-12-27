const DAYS_PER_ERA = 146_097;
const EPOCH_OFFSET = 719_468;
const FRIDAY = 5;
const SATURDAY = 6;
const DAYS_PER_WEEK = 7;

export type EpochDay = number;

export function epochDayOf(isoDate: string): EpochDay {
  const [yearText, monthText, dayText] = isoDate.split("-");
  const month = Number(monthText);
  const year = Number(yearText) - (month <= 2 ? 1 : 0);
  const era = Math.floor(year / 400);
  const yearOfEra = year - era * 400;
  const dayOfYear =
    Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + Number(dayText) - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * DAYS_PER_ERA + dayOfEra - EPOCH_OFFSET;
}

export function isoDateOf(day: EpochDay): string {
  const shifted = day + EPOCH_OFFSET;
  const era = Math.floor(shifted / DAYS_PER_ERA);
  const dayOfEra = shifted - era * DAYS_PER_ERA;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const marchMonth = Math.floor((5 * dayOfYear + 2) / 153);
  const dayOfMonth = dayOfYear - Math.floor((153 * marchMonth + 2) / 5) + 1;
  const month = marchMonth + (marchMonth < 10 ? 3 : -9);
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(dayOfMonth).padStart(2, "0"),
  ].join("-");
}

export function nextDay(isoDate: string): string {
  return isoDateOf(epochDayOf(isoDate) + 1);
}

/** The Friday before a Saturday or a Sunday, or null for a weekday. */
export function fridayBeforeWeekendDay(day: EpochDay): EpochDay | null {
  const weekday = (((day + 4) % DAYS_PER_WEEK) + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  if (weekday === SATURDAY) return day - 1;
  if (weekday === 0) return day - (DAYS_PER_WEEK - FRIDAY);
  return null;
}
