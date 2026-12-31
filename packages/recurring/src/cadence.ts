import { calendarDay } from "@sumdoor/ledger/candidates";

import type { Cadence, HistoryRow, Series } from "./types";

interface Observation {
  date: string;
  day: number;
  cadenceHint: HistoryRow["cadenceHint"];
}

function yearMonth({ date }: Observation, offset: number) {
  const month = Number(date.slice(5, 7)) - 1 + offset;
  const year = Number(date.slice(0, 4)) + Math.floor(month / 12);
  return (
    String(year).padStart(4, "0") + "-" + String((((month % 12) + 12) % 12) + 1).padStart(2, "0")
  );
}

function monthStart(row: Observation, offset: number) {
  return calendarDay(yearMonth(row, offset) + "-01");
}

export function dateAt(row: Observation, day: number) {
  let offset = 0;
  while (monthStart(row, offset) > day) offset--;
  while (monthStart(row, offset + 1) <= day) offset++;
  return yearMonth(row, offset) + "-" + String(day - monthStart(row, offset) + 1).padStart(2, "0");
}

function inHint(hint: NonNullable<Observation["cadenceHint"]>, month: number) {
  return "months" in hint
    ? hint.months.some((value) => Number(value) === month)
    : (month - Number(hint.starts) + 12) % 12 < hint.count;
}

function hintedMonth(row: Observation, start: number, direction: 1 | -1) {
  if (!row.cadenceHint) return direction * start;
  for (let offset = start; offset < start + 12; offset++) {
    const month = Number(yearMonth(row, direction * offset).slice(5));
    if (inHint(row.cadenceHint, month)) return direction * offset;
  }
  return direction * start;
}

function nextMonth(row: Observation, start = 1) {
  return hintedMonth(row, start, 1);
}

function previousMonth(row: Observation, start = 1) {
  return hintedMonth(row, start, -1);
}

function dayOfMonth(row: Observation) {
  return Number(row.date.slice(8));
}

function anniversary(row: Observation, months: number, anchor = dayOfMonth(row)) {
  const end = monthStart(row, months + 1) - 1;
  return Math.min(monthStart(row, months) + anchor - 1, end);
}

function monthlySlots(row: Observation) {
  const day = dayOfMonth(row);
  const length = monthStart(row, 1) - (row.day - day + 1);
  const previousLength = day === 1 ? row.day - monthStart(row, -1) : undefined;
  const slots = [];
  for (let anchor = 1; anchor <= 31; anchor++) {
    const scheduledDay = Math.min(anchor, length);
    if (
      Math.abs(day - scheduledDay) <= 1 ||
      (day === length && anchor === 1) ||
      (previousLength !== undefined && anchor >= previousLength)
    )
      slots.push({ anchor, exact: day === scheduledDay });
  }
  return slots;
}

function inFortnightWindow(gap: number) {
  return Math.abs(gap - 14) <= dayWindows.biweekly;
}

const dayWindows = {
  weekly: 2,
  biweekly: 3,
  semi_monthly: 3,
  monthly: 4,
  quarterly: 7,
  annual: 14,
} satisfies Record<Exclude<Cadence, "irregular">, number>;

export const stepDays = { weekly: 7, biweekly: 14 };
const stepMonths = { monthly: 1, quarterly: 3, annual: 12 };

function shortestStep(hint: NonNullable<Observation["cadenceHint"]>) {
  if ("every" in hint) return 1;
  let shortest = 12;
  for (const [i, month] of hint.months.entries()) {
    const previous = hint.months.at(i - 1);
    if (!previous) continue;
    const gap = Number(month) - Number(previous);
    shortest = Math.min(shortest, gap > 0 ? gap : gap + 12);
  }
  return shortest;
}

interface CalendarSlot extends Observation {
  anchor: number;
}

interface Schedule {
  due: number;
  dayWindow: number;
  end: number;
}

function calendarSlot(
  row: Observation,
  prior: CalendarSlot,
  schedule: Schedule | undefined,
): CalendarSlot {
  if (schedule && Math.abs(row.day - schedule.due) <= schedule.dayWindow) {
    const date = dateAt(prior, schedule.due);
    if (date.slice(0, 7) !== row.date.slice(0, 7)) {
      return { date, day: schedule.due, anchor: prior.anchor, cadenceHint: row.cadenceHint };
    }
  }
  const day = dayOfMonth(row);
  const clamped = day >= 28 && day < prior.anchor && row.day === monthStart(row, 1) - 1;
  return { ...row, anchor: clamped ? prior.anchor : day };
}

type GapCadence = Exclude<Cadence, "semi_monthly">;

function bin(previous: CalendarSlot, day: number, gap: number, established: Cadence): GapCadence {
  if (Math.abs(gap - 7) <= dayWindows.weekly) return "weekly";
  if (inFortnightWindow(gap)) return "biweekly";
  const matches = (cadence: keyof typeof stepMonths, months = stepMonths[cadence]) =>
    Math.abs(day - anniversary(previous, months, previous.anchor)) <= dayWindows[cadence];
  if (matches("monthly")) return "monthly";
  if (matches("annual")) return "annual";
  const quarterly = matches("quarterly");
  const hint = previous.cadenceHint;
  const shortest = hint && shortestStep(hint);
  if (shortest === stepMonths.monthly) {
    if (
      established === "quarterly" &&
      matches("quarterly", nextMonth(previous, stepMonths.quarterly))
    )
      return "quarterly";
    if ((!quarterly || established === "monthly") && matches("monthly", nextMonth(previous)))
      return "monthly";
  } else if (shortest && shortest < stepMonths.quarterly) return "irregular";
  return quarterly ? "quarterly" : "irregular";
}

function onGrid(day: number, phase: number) {
  const offset = Math.abs((day - phase) % 14);
  return offset <= 1 || offset === 13;
}

function vote(counts: Map<string, number>, key: string) {
  const count = (counts.get(key) ?? 0) + 1;
  counts.set(key, count);
  return count;
}

interface AnchorPair {
  first: number;
  second: number;
  gaps: number;
  exact: number;
}

function votePairs(
  pairs: Map<string, AnchorPair>,
  best: AnchorPair | undefined,
  previous: Observation,
  current: Observation,
) {
  const slots = monthlySlots(current);
  for (const a of monthlySlots(previous)) {
    for (const b of slots) {
      if (a.anchor === b.anchor) continue;
      const first = Math.min(a.anchor, b.anchor);
      const second = Math.max(a.anchor, b.anchor);
      const key = `${first},${second}`;
      const pair = pairs.get(key) ?? { first, second, gaps: 0, exact: 0 };
      pair.gaps++;
      pair.exact += Number(a.exact) + Number(b.exact);
      pairs.set(key, pair);
      if (!best || pair.gaps > best.gaps || (pair.gaps === best.gaps && pair.exact > best.exact))
        best = pair;
    }
  }
  return best;
}

export function inferCadence({
  first,
  members,
}: {
  first: Observation;
  members: readonly Observation[];
}) {
  const gaps: number[] = [];
  const cadences: Cadence[] = ["irregular"];
  const schedules: (Schedule | undefined)[] = [undefined];
  let slot: CalendarSlot = { ...first, anchor: dayOfMonth(first) };
  let rule: Pick<Series, "anchor" | "days"> = { anchor: slot.anchor };
  const histogram = new Map<GapCadence, number>();
  const grids = new Map<string, number>();
  const pairs = new Map<string, AnchorPair>();
  let bestGrid = 0;
  let bestPair: AnchorPair | undefined;
  for (const [i, current] of members.entries()) {
    const previous = members[i - 1];
    if (!previous) continue;
    const gap = current.day - previous.day;
    gaps.push(gap);
    const binName = bin(slot, current.day, gap, cadences[i - 1] ?? "irregular");
    histogram.set(binName, (histogram.get(binName) ?? 0) + 1);
    if (binName === "biweekly") {
      for (let phase = 0; phase < 14; phase++) {
        if (onGrid(previous.day, phase) && onGrid(current.day, phase))
          bestGrid = Math.max(bestGrid, vote(grids, String(phase)));
      }
      bestPair = votePairs(pairs, bestPair, previous, current);
    }
    let cadence: GapCadence = "irregular";
    for (const [name, count] of histogram) {
      if (count * 2 > gaps.length) cadence = name;
    }
    slot =
      cadence in stepMonths || (cadence === "irregular" && current.cadenceHint)
        ? calendarSlot(current, slot, schedules[i - 1])
        : { ...current, anchor: dayOfMonth(current) };
    if (
      cadence === "biweekly" &&
      i >= 2 &&
      bestPair &&
      bestPair.gaps * 2 > i &&
      bestPair.gaps > bestGrid
    ) {
      cadences.push("semi_monthly");
      const schedule = semiMonthly(slot, bestPair);
      schedules.push(schedule);
      rule = { anchor: schedule.previousAnchor, days: [bestPair.first, bestPair.second] };
    } else {
      cadences.push(cadence);
      schedules.push(forecast(cadence, slot));
      rule = { anchor: slot.anchor };
    }
  }
  return { gaps, cadences, schedules, ...rule };
}

function semiMonthly(last: Observation, { first, second }: Pick<AnchorPair, "first" | "second">) {
  const dayWindow = dayWindows.semi_monthly;
  const through = last.day + dayWindow;
  const month = through < monthStart(last, 1) ? 0 : 1;
  const offset = anniversary(last, month, second) > through ? month : month + 1;
  const anchor = anniversary(last, offset, first) > through ? first : second;
  const dueMonth = nextMonth(last, offset);
  const due = anniversary(last, dueMonth, anchor);
  const next =
    anchor === first ? anniversary(last, dueMonth, second) : anniversary(last, dueMonth + 1, first);
  return {
    ...scheduled(due, next - due, dayWindow),
    previousAnchor: anchor === first ? second : first,
  };
}

function withinMonths(last: Observation, slot: number, step: number) {
  if (!last.cadenceHint) return slot;
  const candidate = { date: dateAt(last, slot), day: slot, cadenceHint: last.cadenceHint };
  const offset = nextMonth(candidate, 0);
  if (!offset) return slot;
  const delay = monthStart(candidate, offset) - slot;
  return slot + Math.ceil(delay / step) * step;
}

function withinMonthsBack(last: Observation, slot: number, step: number) {
  if (!last.cadenceHint) return slot;
  const candidate = { date: dateAt(last, slot), day: slot, cadenceHint: last.cadenceHint };
  const offset = previousMonth(candidate, 0);
  if (!offset) return slot;
  const monthEnd = monthStart(candidate, offset + 1) - 1;
  return slot - Math.ceil((slot - monthEnd) / step) * step;
}

function scheduled(due: number, period: number, dayWindow: number) {
  return { due, dayWindow, end: due + Math.floor(period / 2) + 1 };
}

function intervalWindow(days: number) {
  if (days <= 45) return dayWindows.monthly;
  if (days <= 120) return dayWindows.quarterly;
  return dayWindows.annual;
}

function forecast(cadence: GapCadence, last: CalendarSlot): Schedule | undefined {
  switch (cadence) {
    case "weekly":
    case "biweekly": {
      const period = stepDays[cadence];
      const due = withinMonths(last, last.day + period, period);
      return scheduled(due, period, dayWindows[cadence]);
    }
    case "monthly":
    case "quarterly":
    case "annual": {
      const step = stepMonths[cadence];
      const offset = nextMonth(last, step);
      const due = anniversary(last, offset, last.anchor);
      const period =
        cadence === "monthly"
          ? monthStart(last, offset + 1) - monthStart(last, offset)
          : anniversary(last, offset + step, last.anchor) - due;
      return scheduled(due, period, dayWindows[cadence]);
    }
    case "irregular": {
      if (!last.cadenceHint) return;
      const due = anniversary(last, nextMonth(last), last.anchor);
      const period = due - last.day;
      return scheduled(due, period, intervalWindow(period));
    }
    default: {
      const unhandled: never = cadence;
      return unhandled;
    }
  }
}

interface DateRule {
  nextExpected: string | null;
  cadence: Cadence;
  day: number;
  days?: Series["days"];
  cadenceHint?: HistoryRow["cadenceHint"];
}

function semiMonthlyDays(rule: DateRule, date: string) {
  const other = Number((rule.nextExpected ?? date).slice(-2));
  const [first, second] = rule.days ?? [Math.min(rule.day, other), Math.max(rule.day, other)];
  return { first, second };
}

export function previousDueDate(rule: DateRule, date: string): string | null {
  const { cadence, day: anchor, cadenceHint } = rule;
  const slot = { date, day: calendarDay(date), anchor, cadenceHint };
  let due: number;
  switch (cadence) {
    case "weekly":
    case "biweekly": {
      const period = stepDays[cadence];
      due = withinMonthsBack(slot, slot.day - period, period);
      break;
    }
    case "monthly":
    case "quarterly":
    case "annual":
      due = anniversary(slot, previousMonth(slot, stepMonths[cadence]), anchor);
      break;
    case "semi_monthly": {
      const { first, second } = semiMonthlyDays(rule, date);
      const current = !cadenceHint || inHint(cadenceHint, Number(date.slice(5, 7)));
      const later = anniversary(slot, 0, second);
      const earlier = anniversary(slot, 0, first);
      if (current && later < slot.day) due = later;
      else if (current && earlier < slot.day) due = earlier;
      else due = anniversary(slot, previousMonth(slot), second);
      break;
    }
    case "irregular":
      if (!cadenceHint) return null;
      due = anniversary(slot, previousMonth(slot), anchor);
      break;
    default: {
      const unhandled: never = cadence;
      return unhandled;
    }
  }
  return due >= calendarDay("0001-01-01") && due < slot.day ? dateAt(slot, due) : null;
}

export function nextDueDate(rule: DateRule, date: string) {
  const { cadence, day: anchor, cadenceHint } = rule;
  const slot = { date, day: calendarDay(date), anchor, cadenceHint };
  const next =
    cadence === "semi_monthly"
      ? semiMonthly(slot, semiMonthlyDays(rule, date))
      : forecast(cadence, slot);
  if (!next) return null;
  const due = dateAt(slot, next.due);
  return calendarDay(due) > slot.day ? due : null;
}

export function nextAfterMembers(rule: DateRule & { dayWindow: number }, dates: readonly string[]) {
  let due: string | null = null;
  for (const date of dates) {
    const observed = calendarDay(date);
    while (due && calendarDay(due) < observed - rule.dayWindow) due = nextDueDate(rule, due);
    const slot: string =
      due && Math.abs(observed - calendarDay(due)) <= rule.dayWindow ? due : date;
    due = nextDueDate(rule, slot);
  }
  return due;
}

export function* dueDates(rule: DateRule, through: string) {
  let date = rule.nextExpected;
  while (date && date <= through) {
    yield date;
    date = nextDueDate(rule, date);
  }
}
