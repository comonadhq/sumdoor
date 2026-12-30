import { calendarDay } from "@sumdoor/ledger/candidates";

import { amountMargin } from "./amounts";
import { dateAt, dueDates } from "./cadence";
import type { CalendarSeries } from "./projection";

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
