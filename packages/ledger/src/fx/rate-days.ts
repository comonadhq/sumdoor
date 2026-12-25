import { epochDayOf, fridayBeforeWeekendDay, isoDateOf } from "./calendar";

export type Publication = {
  readonly date: string;
  readonly rates: ReadonlyMap<string, string>;
};

export type RateDay = {
  readonly date: string;
  readonly provider: "ecb" | "ecb-carry";
  readonly rates: ReadonlyMap<string, string>;
};

/**
 * Turns the ECB's publications into the days of rates that a run writes, in date order (I10, ADR 0012 D4).
 * `publications` holds each publication from the first start date on, and the last one before it.
 * `startDates` gives each currency the first date that it still needs.
 */
export function rateDaysToWrite(input: {
  readonly publications: readonly Publication[];
  readonly runDate: string;
  readonly startDates: ReadonlyMap<string, string>;
}): readonly RateDay[] {
  const publications = input.publications
    .filter((publication) => publication.date <= input.runDate)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const publishedDays = new Set(publications.map((publication) => epochDayOf(publication.date)));
  const starts = [...input.startDates].sort(([a], [b]) => (a < b ? -1 : 1));
  const dayAfterRun = epochDayOf(input.runDate) + 1;
  const days: RateDay[] = [];

  const addDay = (date: string, provider: RateDay["provider"], published: RateDay["rates"]) => {
    const rates = new Map<string, string>();
    for (const [quote, startDate] of starts) {
      const rate = published.get(quote);
      if (rate !== undefined && date >= startDate) rates.set(quote, rate);
    }
    if (rates.size > 0) days.push({ date, provider, rates });
  };

  for (const [index, publication] of publications.entries()) {
    addDay(publication.date, "ecb", publication.rates);
    const next = publications[index + 1];
    const end = next === undefined ? dayAfterRun : epochDayOf(next.date);
    for (let day = epochDayOf(publication.date) + 1; day < end; day += 1) {
      const friday = fridayBeforeWeekendDay(day);
      const isSkipKnown = next !== undefined || (friday !== null && publishedDays.has(friday));
      if (isSkipKnown) addDay(isoDateOf(day), "ecb-carry", publication.rates);
    }
  }
  return days;
}
