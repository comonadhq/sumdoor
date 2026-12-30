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
    String(year).padStart(4, "0") + "-" + String((month % 12) + 1).padStart(2, "0") + "-01",
  );
}

function dayOfMonth(row: Observation) {
  return Number(row.date.slice(8));
}

function anniversary(row: Observation, months: number, anchor = dayOfMonth(row)) {
  const end = monthStart(row, months + 1) - 1;
  return Math.min(monthStart(row, months) + anchor - 1, end);
}

function sameSlot(previous: Observation, current: Observation) {
  const anchor = Math.max(dayOfMonth(previous), dayOfMonth(current));
  return (
    previous.day === anniversary(previous, 0, anchor) &&
    current.day === anniversary(previous, 1, anchor)
  );
}

function bin(previous: Observation, gap: number): Cadence {
  if (Math.abs(gap - 7) <= 2) return "weekly";
  if (Math.abs(gap - 14) <= 3) return "biweekly";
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
  let alternating = members.length >= 3;
  for (const [i, current] of members.entries()) {
    const previous = members[i - 1];
    if (!previous) continue;
    const gap = current.day - previous.day;
    gaps.push(gap);
    const cadence = bin(previous, gap);
    histogram.set(cadence, (histogram.get(cadence) ?? 0) + 1);
    const otherMonth = members[i - 2];
    if (cadence !== "biweekly" || (otherMonth && !sameSlot(otherMonth, current)))
      alternating = false;
  }
  if (alternating && gaps.some((gap) => gap !== 14)) return { gaps, cadence: "semi_monthly" };
  for (const [cadence, count] of histogram) {
    if (count * 2 > gaps.length) return { gaps, cadence };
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
