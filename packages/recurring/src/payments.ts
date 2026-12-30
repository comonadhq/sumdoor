import { calendarDay } from "@sumdoor/ledger/candidates";

import { amountMargin } from "./amounts";
import { dateAt, dueDates, nextDueDate } from "./cadence";
import type { CalendarSeries } from "./projection";
import type { Cadence } from "./types";

const slotMargins = {
  weekly: 2,
  biweekly: 5,
  semi_monthly: 5,
  monthly: 10,
  irregular: 10,
  quarterly: 30,
  annual: 60,
} satisfies Record<Cadence, number>;

export function slotMargin(cadence: Cadence, dayWindow: number) {
  return Math.max(dayWindow, slotMargins[cadence]);
}

export function isSlotOccupied(
  storedDays: readonly number[],
  candidateDay: number,
  cadence: Cadence,
  dayWindow: number,
) {
  const margin = slotMargin(cadence, dayWindow);
  return storedDays.some((day) => Math.abs(day - candidateDay) <= margin);
}

export function seriesSchedule(
  series: CalendarSeries & { dayWindow: number },
  storedDates: readonly string[],
  through: string,
) {
  const schedule = new Set(storedDates);
  const storedDays = [...schedule].map(calendarDay);
  const { nextExpected, cadence, dayWindow } = series;
  const last = nextExpected && nextExpected > through ? nextExpected : through;
  const day = calendarDay(last);
  const end = dateAt({ date: last, day, cadenceHint: null }, day + dayWindow);
  const occupiedBeforeNext =
    nextExpected && !isSlotOccupied(storedDays, calendarDay(nextExpected), cadence, dayWindow)
      ? [...storedDays, calendarDay(nextExpected)]
      : storedDays;
  let date: string | null = null;
  for (const stored of schedule) {
    if (!date || stored < date) date = stored;
  }
  while (date && date <= end && (!nextExpected || date < nextExpected)) {
    if (!isSlotOccupied(occupiedBeforeNext, calendarDay(date), cadence, dayWindow))
      schedule.add(date);
    date = nextDueDate(series, date);
  }
  for (const due of dueDates(series, end)) {
    if (!isSlotOccupied(storedDays, calendarDay(due), cadence, dayWindow)) schedule.add(due);
  }
  return [...schedule].sort();
}

export interface Payment {
  id: string;
  amountMinor: bigint;
  currency: string;
  effectiveDate: string;
}

export function paymentStatus(
  {
    expectedMinor,
    dueDate,
    currency,
    tolerancePct,
  }: {
    expectedMinor: bigint | null;
    currency: string | null;
    dueDate: string;
    tolerancePct: number;
  },
  { amountMinor, effectiveDate, currency: paidIn }: Omit<Payment, "id">,
) {
  if (effectiveDate > dueDate) return "late";
  if (expectedMinor === null) return "paid";
  if (currency !== paidIn) return "paid_different";
  const amount = amountMinor < 0n ? -amountMinor : amountMinor;
  const margin = amountMargin(expectedMinor, tolerancePct);
  return amount < expectedMinor - margin || amount > expectedMinor + margin
    ? "paid_different"
    : "paid";
}

export function paymentDates(
  series: CalendarSeries,
  payments: readonly Payment[],
  dayWindow: number,
  evidence: "member" | "candidate" = "member",
) {
  const last = payments.reduce<Payment | undefined>(
    (latest, row) => (!latest || row.effectiveDate > latest.effectiveDate ? row : latest),
    undefined,
  );
  if (!last || !series.nextExpected) return [];
  const day = calendarDay(last.effectiveDate);
  const through = dateAt({ date: last.effectiveDate, day, cadenceHint: null }, day + dayWindow);
  return matchDates([...dueDates(series, through)], payments, dayWindow, evidence);
}

export function matchDates(
  dates: readonly string[],
  payments: readonly Payment[],
  dayWindow: number,
  evidence: "member" | "candidate",
) {
  const ordered = [...payments].sort(
    (a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.id.localeCompare(b.id),
  );
  const matches = [];
  let i = 0;
  for (const payment of ordered) {
    const actual = calendarDay(payment.effectiveDate);
    let dueDate = dates[i];
    if (!dueDate) break;
    let dueDay = calendarDay(dueDate);
    if (actual < dueDay - dayWindow) continue;
    while (i + 1 < dates.length) {
      const next = dates[i + 1];
      if (!next) break;
      const nextDay = calendarDay(next);
      if (nextDay > actual + dayWindow) break;
      if (nextDay > actual && nextDay - actual >= Math.abs(actual - dueDay)) break;
      dueDate = next;
      dueDay = nextDay;
      i++;
    }
    if (evidence === "candidate" && actual > dueDay + dayWindow) continue;
    matches.push({ payment, dueDate });
    i++;
  }
  return matches;
}
