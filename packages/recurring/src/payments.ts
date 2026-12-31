import { calendarDay } from "@sumdoor/ledger/candidates";

import { amountMargin } from "./amounts";
import { dateAt, dueDates, nextDueDate, previousDueDate, stepDays } from "./cadence";
import type { CalendarSeries } from "./projection";
import type { Cadence } from "./types";

// Source: docs/product/blocks/B20.md (DS-333).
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

export function reserveMargin(cadence: Cadence, dayWindow: number) {
  return Math.max(slotMargin(cadence, dayWindow), 2 * dayWindow);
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

export function nearestSlot(
  dates: Iterable<string>,
  dueDate: string,
  cadence: Cadence,
  dayWindow: number,
) {
  const day = calendarDay(dueDate);
  const margin = slotMargin(cadence, dayWindow);
  let nearest = dueDate;
  let distance = Infinity;
  for (const date of dates) {
    if (date === dueDate) return date;
    const gap = Math.abs(calendarDay(date) - day);
    if (gap <= margin && (gap < distance || (gap === distance && date < nearest))) {
      nearest = date;
      distance = gap;
    }
  }
  return nearest;
}

export function stepSeriesDate(
  series: CalendarSeries,
  date: string,
  storedDates: Iterable<string>,
) {
  const next = nextDueDate(series, date);
  if (!next || (series.cadence !== "monthly" && series.cadence !== "irregular")) return next;
  const occupant = nearestSlot(storedDates, date, series.cadence, series.dayWindow ?? 0);
  return occupant > date && next.slice(0, 7) === occupant.slice(0, 7)
    ? nextDueDate(series, occupant)
    : next;
}

function nearestScheduledGap(series: CalendarSeries, date: string): number | null {
  if (series.nextExpected === null) return null;
  const day = calendarDay(date);
  let due = series.nextExpected;
  let best = Math.abs(calendarDay(due) - day);
  const step = date < due ? previousDueDate : nextDueDate;
  while (due !== date) {
    const next = step(series, due);
    if (!next) break;
    best = Math.min(best, Math.abs(calendarDay(next) - day));
    if (due < date ? next >= date : next <= date) break;
    due = next;
  }
  return best;
}

export function isScheduledDate(series: CalendarSeries, date: string) {
  return nearestScheduledGap(series, date) === 0;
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
  const preAnchors = [...schedule].filter((date) => !nextExpected || date < nextExpected).sort();
  const earliest = preAnchors[0];
  if (nextExpected && earliest) {
    const occupied = [...preAnchors.map(calendarDay), calendarDay(nextExpected)];
    for (
      let date = previousDueDate(series, nextExpected);
      date && date >= earliest;
      date = previousDueDate(series, date)
    ) {
      const day = calendarDay(date);
      if (isSlotOccupied(occupied, day, cadence, dayWindow)) continue;
      if (cadence === "weekly" || cadence === "biweekly") {
        const index = occupied.findIndex((d) => d > day);
        const before = occupied[index - 1];
        const after = occupied[index];
        if (
          before !== undefined &&
          after !== undefined &&
          after - before <= stepDays[cadence] + dayWindow
        )
          continue;
      }
      schedule.add(date);
    }
  } else if (nextExpected === null) {
    for (const [index, anchor] of preAnchors.entries()) {
      const next = preAnchors[index + 1];
      for (
        let date = nextDueDate(series, anchor);
        date && (!next || date < next) && date <= end;
        date = nextDueDate(series, date)
      ) {
        if (!isSlotOccupied(storedDays, calendarDay(date), cadence, dayWindow)) schedule.add(date);
      }
    }
  }
  for (
    let date = nextExpected;
    date && date <= end;
    date = stepSeriesDate(series, date, storedDates)
  ) {
    if (!isSlotOccupied(storedDays, calendarDay(date), cadence, dayWindow)) schedule.add(date);
  }
  return [...schedule].sort();
}

export interface Payment {
  id: string;
  amountMinor: bigint;
  currency: string;
  effectiveDate: string;
}

interface ExpectedAmount {
  expectedMinor: bigint | null;
  currency: string | null;
  tolerancePct: number;
}

export function amountMatches(
  { expectedMinor, currency, tolerancePct }: ExpectedAmount,
  { amountMinor, currency: paidIn }: { amountMinor: bigint; currency: string | null },
) {
  if (currency !== null && currency !== paidIn) return false;
  if (expectedMinor === null) return true;
  if (currency !== paidIn) return false;
  const amount = amountMinor < 0n ? -amountMinor : amountMinor;
  const margin = amountMargin(expectedMinor, tolerancePct);
  return amount >= expectedMinor - margin && amount <= expectedMinor + margin;
}

export function paymentStatus(
  bill: ExpectedAmount & { dueDate: string },
  payment: Omit<Payment, "id">,
) {
  if (payment.effectiveDate > bill.dueDate) return "late";
  return amountMatches(bill, payment) ? "paid" : "paid_different";
}

interface TargetBill {
  transactionId: string | null;
  amountMinor: bigint | null;
  currency: string | null;
  dueDate?: string;
}

export function matchesSeriesAmount(
  series: CalendarSeries,
  { amountMinor, currency }: Pick<TargetBill, "amountMinor" | "currency">,
) {
  return (
    amountMinor === null ||
    amountMatches(
      {
        expectedMinor: series.expectedMinor,
        currency: series.currency,
        tolerancePct: series.membershipTolerancePct ?? 0,
      },
      { amountMinor, currency },
    )
  );
}

export function matchesGroup(group: readonly CalendarSeries[], bill: TargetBill) {
  const { transactionId } = bill;
  return (
    (transactionId !== null &&
      group.some((s) => s.memberTransactionIds?.includes(transactionId))) ||
    group.some((s) => s.amountAgnostic || matchesSeriesAmount(s, bill))
  );
}

export function targetBillOwners(
  siblings: readonly CalendarSeries[],
  { transactionId, amountMinor, currency, dueDate }: TargetBill,
) {
  if (transactionId !== null) {
    const member = siblings.find((s) => s.memberTransactionIds?.includes(transactionId));
    if (member) return [member];
  }
  const byAmount = siblings.filter(
    (s) => s.amountAgnostic || matchesSeriesAmount(s, { amountMinor, currency }),
  );
  if (byAmount.length === 1) return byAmount;
  const pool = byAmount.length > 0 ? byAmount : siblings;
  if (!dueDate) return pool;
  const covered = pool.flatMap((series) => {
    const gap = nearestScheduledGap(series, dueDate);
    return gap !== null && gap <= slotMargin(series.cadence, series.dayWindow ?? 0)
      ? [{ series, gap }]
      : [];
  });
  if (covered.length === 0) return [];
  const minGap = Math.min(...covered.map(({ gap }) => gap));
  return covered.filter(({ gap }) => gap === minGap).map(({ series }) => series);
}

export function targetBillOwner(siblings: readonly CalendarSeries[], bill: TargetBill) {
  const owners = targetBillOwners(siblings, bill);
  return owners.length === 1 ? owners[0]?.id : undefined;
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

export function uniquePayments(payments: readonly Payment[]) {
  return [...new Map(payments.map((payment) => [payment.id, payment])).values()];
}

export function matchDates(
  dates: readonly string[],
  payments: readonly Payment[],
  dayWindow: number,
  evidence: "member" | "candidate",
) {
  const ordered = uniquePayments(payments).sort(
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
