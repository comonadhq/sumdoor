import { calendarDay } from "@sumdoor/ledger/candidates";

import type { Cadence, SeriesStatus } from "./types";

interface Observation {
  date: string;
  day: number;
}

function monthStart({ date }: Observation, offset: number) {
  const month = Number(date.slice(5, 7)) - 1 + offset;
  const year = Number(date.slice(0, 4)) + Math.floor(month / 12);
  return calendarDay(
    String(year).padStart(4, "0") + "-" + String(((month + 12) % 12) + 1).padStart(2, "0") + "-01",
  );
}

function dayOfMonth(row: Observation) {
  return Number(row.date.slice(8));
}

function anniversary(row: Observation, months: number) {
  const end = monthStart(row, months + 1) - 1;
  return Math.min(monthStart(row, months) + dayOfMonth(row) - 1, end);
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
  return Math.abs(gap - 14) <= 3;
}

function bestFortnightPhaseCount(members: readonly Observation[]) {
  let best = 0;
  for (let phase = 0; phase < 14; phase++) {
    let count = 0;
    let previousMatch: number | undefined;
    for (const { day } of members) {
      const offset = Math.abs((day - phase) % 14);
      const matches = offset <= 1 || offset === 13;
      if (matches && previousMatch !== undefined && inFortnightWindow(day - previousMatch)) count++;
      previousMatch = matches ? day : undefined;
    }
    best = Math.max(best, count);
  }
  return best;
}

function hasMonthlyPair(members: readonly Observation[], gaps: readonly number[]) {
  if (gaps.length < 2) return false;
  const fortnightCount = bestFortnightPhaseCount(members);
  if (fortnightCount === gaps.length) return false;
  const slots = members.map(monthlySlots);
  const pairs = new Map<string, number>();
  let bestMonthlyPairCount = 0;
  for (const [i, gap] of gaps.entries()) {
    if (!inFortnightWindow(gap)) continue;
    for (const a of slots[i] ?? []) {
      for (const b of slots[i + 1] ?? []) {
        if (a === b) continue;
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const count = (pairs.get(key) ?? 0) + 1;
        pairs.set(key, count);
        bestMonthlyPairCount = Math.max(bestMonthlyPairCount, count);
      }
    }
  }
  return bestMonthlyPairCount * 2 > gaps.length && bestMonthlyPairCount > fortnightCount;
}

function bin(previous: Observation, gap: number): Cadence {
  if (Math.abs(gap - 7) <= 2) return "weekly";
  if (inFortnightWindow(gap)) return "biweekly";
  const day = previous.day + gap;
  if (Math.abs(day - anniversary(previous, 1)) <= 4) return "monthly";
  if (Math.abs(day - anniversary(previous, 3)) <= 7) return "quarterly";
  if (Math.abs(day - anniversary(previous, 12)) <= 14) return "annual";
  return "irregular";
}

export function inferCadence(members: readonly Observation[]): {
  gaps: number[];
  cadence: Cadence;
} {
  const gaps: number[] = [];
  const histogram = new Map<Cadence, number>();
  for (const [i, current] of members.entries()) {
    const previous = members[i - 1];
    if (!previous) continue;
    const gap = current.day - previous.day;
    gaps.push(gap);
    const cadence = bin(previous, gap);
    histogram.set(cadence, (histogram.get(cadence) ?? 0) + 1);
  }
  for (const [cadence, count] of histogram) {
    if (count * 2 <= gaps.length) continue;
    if (cadence === "biweekly" && hasMonthlyPair(members, gaps))
      return { gaps, cadence: "semi_monthly" };
    return { gaps, cadence };
  }
  return { gaps, cadence: "irregular" };
}

function period(cadence: Cadence, last: Observation) {
  switch (cadence) {
    case "weekly":
      return 7;
    case "biweekly":
      return 14;
    case "semi_monthly":
      return (anniversary(last, 1) - last.day) / 2;
    case "monthly":
      return anniversary(last, 1) - last.day;
    case "quarterly":
      return anniversary(last, 3) - last.day;
    case "annual":
      return anniversary(last, 12) - last.day;
    case "irregular":
      return undefined;
    default: {
      const unhandled: never = cadence;
      return unhandled;
    }
  }
}

export function lifecycle(
  cadence: Cadence,
  count: number,
  last: Observation,
  asOf: number,
): SeriesStatus {
  const days = period(cadence, last);
  if (days !== undefined && (asOf - last.day) * 2 > days * 3) return "tombstoned";
  return count >= 3 || cadence === "annual" ? "mature" : "early_detection";
}
