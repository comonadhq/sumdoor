import { calendarDay } from "@sumdoor/ledger/candidates";

import type { Cadence, HistoryRow } from "./types";

interface Observation {
  date: string;
  day: number;
  cadenceHint: HistoryRow["cadenceHint"];
}

function yearMonth({ date }: Observation, offset: number) {
  const month = Number(date.slice(5, 7)) - 1 + offset;
  const year = Number(date.slice(0, 4)) + Math.floor(month / 12);
  return String(year).padStart(4, "0") + "-" + String(((month + 12) % 12) + 1).padStart(2, "0");
}

function monthStart(row: Observation, offset: number) {
  return calendarDay(yearMonth(row, offset) + "-01");
}

export function dateAt(row: Observation, day: number) {
  let offset = 0;
  while (monthStart(row, offset + 1) <= day) offset++;
  return yearMonth(row, offset) + "-" + String(day - monthStart(row, offset) + 1).padStart(2, "0");
}

function nextMonth(row: Observation, start = 1) {
  const hint = row.cadenceHint;
  if (!hint) return start;
  const current = Number(row.date.slice(5, 7));
  for (let offset = start; offset < start + 12; offset++) {
    const month = ((current + offset - 1) % 12) + 1;
    if (
      "months" in hint
        ? hint.months.some((value) => Number(value) === month)
        : (month - Number(hint.starts) + 12) % 12 < hint.count
    )
      return offset;
  }
  return start;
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
  const slots: number[] = [];
  for (let anchor = 1; anchor <= 31; anchor++) {
    if (
      Math.abs(day - Math.min(anchor, length)) <= 1 ||
      (day === length && anchor === 1) ||
      (previousLength !== undefined && anchor >= previousLength)
    )
      slots.push(anchor);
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

function bin(previous: CalendarSlot, day: number, gap: number, established: Cadence): Cadence {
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

export function inferCadence(members: readonly Observation[]) {
  const gaps: number[] = [];
  const cadences: Cadence[] = ["irregular"];
  const schedules: (Schedule | undefined)[] = [undefined];
  let slot: CalendarSlot | undefined;
  const histogram = new Map<Cadence, number>();
  const grids = new Map<string, number>();
  const pairs = new Map<string, number>();
  let bestGrid = 0;
  let bestPair = 0;
  for (const [i, current] of members.entries()) {
    const previous = members[i - 1];
    if (!previous || !slot) {
      slot = { ...current, anchor: dayOfMonth(current) };
      continue;
    }
    const gap = current.day - previous.day;
    gaps.push(gap);
    const binName = bin(slot, current.day, gap, cadences[i - 1] ?? "irregular");
    histogram.set(binName, (histogram.get(binName) ?? 0) + 1);
    if (binName === "biweekly") {
      for (let phase = 0; phase < 14; phase++) {
        if (onGrid(previous.day, phase) && onGrid(current.day, phase))
          bestGrid = Math.max(bestGrid, vote(grids, String(phase)));
      }
      const slots = monthlySlots(current);
      for (const a of monthlySlots(previous)) {
        for (const b of slots) {
          if (a === b) continue;
          const key = a < b ? `${a},${b}` : `${b},${a}`;
          bestPair = Math.max(bestPair, vote(pairs, key));
        }
      }
    }
    let cadence: Cadence = "irregular";
    for (const [name, count] of histogram) {
      if (count * 2 > gaps.length) cadence = name;
    }
    if (cadence === "biweekly" && i >= 2 && bestPair * 2 > i && bestPair > bestGrid)
      cadence = "semi_monthly";
    cadences.push(cadence);
    slot =
      cadence in stepMonths || (cadence === "irregular" && current.cadenceHint)
        ? calendarSlot(current, slot, schedules[i - 1])
        : { ...current, anchor: dayOfMonth(current) };
    schedules.push(forecast(cadence, slot, previous));
  }
  return { gaps, cadences, schedules };
}

function withinMonths(last: Observation, slot: number, step?: number) {
  if (!last.cadenceHint) return slot;
  const candidate = { date: dateAt(last, slot), day: slot, cadenceHint: last.cadenceHint };
  const offset = nextMonth(candidate, 0);
  if (!offset) return slot;
  if (!step) return anniversary(candidate, offset);
  const delay = monthStart(candidate, offset) - slot;
  return slot + Math.ceil(delay / step) * step;
}

function scheduled(due: number, period: number, dayWindow: number) {
  return { due, dayWindow, end: due + Math.floor(period / 2) + 1 };
}

function intervalWindow(days: number) {
  if (days <= 45) return dayWindows.monthly;
  if (days <= 120) return dayWindows.quarterly;
  return dayWindows.annual;
}

function forecast(cadence: Cadence, last: CalendarSlot, prior: Observation): Schedule | undefined {
  switch (cadence) {
    case "weekly":
    case "biweekly": {
      const period = cadence === "weekly" ? 7 : 14;
      const due = withinMonths(last, last.day + period, period);
      return scheduled(due, period, dayWindows[cadence]);
    }
    case "semi_monthly": {
      const period = (anniversary(last, 1) - last.day) / 2;
      const slot = anniversary(prior, 1);
      const next = inFortnightWindow(slot - last.day) ? slot : last.day + Math.round(period);
      const due = withinMonths(last, next);
      const end = last.day + Math.floor((3 * period) / 2) + 1 + (due - next);
      return { due, dayWindow: dayWindows[cadence], end };
    }
    case "monthly":
    case "quarterly":
    case "annual": {
      const step = stepMonths[cadence];
      const offset = nextMonth(last, step);
      const due = anniversary(last, offset, last.anchor);
      const start = monthStart(last, offset);
      const period =
        cadence === "monthly"
          ? monthStart(last, offset + 1) - start
          : anniversary(last, offset + step, due - start + 1) - due;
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
