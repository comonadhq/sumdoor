import type { AccountClassification } from "./accounts";
import { MoneyError } from "./money";

const THIRTY_DAY_MONTHS: ReadonlySet<number> = new Set([4, 6, 9, 11]);

export type DayAmount = { readonly date: string; readonly amountMinor: number };

export type RolledSource = "provider" | "derived" | "reverse_derived" | "valuation";

export type RolledDay = {
  readonly date: string;
  readonly balanceMinor: number;
  readonly source: RolledSource;
};

export type AccountToRoll = {
  readonly classification: AccountClassification;
  readonly connectionFed: boolean;
  readonly historyCompleteFrom: string | null;
  readonly currentMinor: number | null;
  readonly valuations: readonly DayAmount[];
  readonly reported: readonly DayAmount[];
  readonly flows: readonly DayAmount[];
};

export type RolledAccount = {
  readonly currentMinor: number | null;
  readonly days: readonly RolledDay[];
};

type Anchor = { readonly amountMinor: number; readonly source: RolledSource | "reported" };

const later = (a: string, b: string) => (a > b ? a : b);

function daysInMonth(year: number, month: number): number {
  if (THIRTY_DAY_MONTHS.has(month)) return 30;
  if (month !== 2) return 31;
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
}

function nextDay(date: string): string {
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const isMonthEnd = day === daysInMonth(year, month);
  const isYearEnd = isMonthEnd && month === 12;
  const parts = [
    isYearEnd ? year + 1 : year,
    isYearEnd ? 1 : isMonthEnd ? month + 1 : month,
    isMonthEnd ? 1 : day + 1,
  ];
  return parts.map((part) => String(part).padStart(2, "0")).join("-");
}

function daysBetween(first: string, last: string): readonly string[] {
  const days: string[] = [];
  for (let day = first; day <= last; day = nextDay(day)) days.push(day);
  return days;
}

/** The same calendar day one year earlier. 29 February gives 28 February. */
export function yearBefore(date: string): string {
  const monthAndDay = date.endsWith("-02-29") ? "-02-28" : date.slice(4);
  return `${Number(date.slice(0, 4)) - 1}${monthAndDay}`;
}

/** The date of a run that a write triggers: the later of the local today and the UTC today. */
export function snapshotDate(localToday: string, utcToday: string): string {
  return later(localToday, utcToday);
}

/** The idempotency key of the run that one write triggers for one Space. */
export function snapshotKey(spaceId: string, correlationId: string): string {
  return `ledger.snapshot_balances:${spaceId}:${correlationId}`;
}

/** The last day that a run rolls: its own date, or the latest day that the Space already holds. */
export function rollEnd(runDate: string, heldDays: readonly string[]): string {
  return heldDays.reduce(later, runDate);
}

/** +1 for an asset and −1 for a liability, whose balance is positive when it is owed (I7). */
export function flowsFactor(classification: AccountClassification): 1 | -1 {
  return classification === "liability" ? -1 : 1;
}

function exact(amountMinor: number): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new MoneyError("out_of_range", "a rolled balance is outside the safe integer range");
  }
  return amountMinor === 0 ? 0 : amountMinor;
}

function movesByDay({ classification, flows }: AccountToRoll): ReadonlyMap<string, number> {
  const factor = flowsFactor(classification);
  const moves = new Map<string, number>();
  for (const { date, amountMinor } of flows) {
    moves.set(date, exact((moves.get(date) ?? 0) + factor * amountMinor));
  }
  return moves;
}

function currentBalance(
  account: AccountToRoll,
  anchoring: readonly DayAmount[],
  moves: ReadonlyMap<string, number>,
  end: string,
): number | null {
  if (account.connectionFed || account.valuations.length === 0) return account.currentMinor;
  const [latest] = [...anchoring].sort((a, b) => (a.date < b.date ? 1 : -1));
  if (latest === undefined) return null;
  return [...moves]
    .filter(([date]) => date > latest.date && date <= end)
    .reduce((balance, [, move]) => exact(balance + move), latest.amountMinor);
}

function anchorsOf(
  account: AccountToRoll,
  anchoring: readonly DayAmount[],
  reported: readonly DayAmount[],
  currentMinor: number | null,
  end: string,
): ReadonlyMap<string, Anchor> {
  const anchors = new Map<string, Anchor>();
  for (const { date, amountMinor } of anchoring) {
    anchors.set(date, { amountMinor, source: "valuation" });
  }
  if (currentMinor !== null && account.connectionFed) {
    anchors.set(end, { amountMinor: currentMinor, source: "provider" });
  }
  if (currentMinor !== null && !account.connectionFed && anchoring.length === 0) {
    anchors.set(end, { amountMinor: currentMinor, source: "reverse_derived" });
  }
  for (const { date, amountMinor } of reported) {
    anchors.set(date, { amountMinor, source: "reported" });
  }
  return anchors;
}

/**
 * Rolls the Daily balances of one Account from its anchors to `end`, and gives its current balance (I7).
 * `days` omits each reported day, because a run keeps it. An Account with no anchor gets no day.
 */
export function rollAccount(account: AccountToRoll, end: string): RolledAccount {
  const start = account.historyCompleteFrom;
  const inView = ({ date }: DayAmount) => (start === null || date >= start) && date <= end;
  const anchoring = account.valuations.filter(inView);
  const moves = movesByDay(account);
  const currentMinor = currentBalance(account, anchoring, moves, end);
  const anchors = anchorsOf(account, anchoring, account.reported.filter(inView), currentMinor, end);

  const [earliest] = [...anchors].sort(([a], [b]) => (a < b ? -1 : 1));
  if (earliest === undefined || (start !== null && start > end)) return { currentMinor, days: [] };
  const [anchorDay, { amountMinor: opening }] = earliest;

  const forward: RolledDay[] = [];
  let balance = opening;
  for (const date of daysBetween(anchorDay, end)) {
    const anchor = anchors.get(date);
    balance = anchor?.amountMinor ?? exact(balance + (moves.get(date) ?? 0));
    const source = anchor?.source ?? "derived";
    if (source !== "reported") forward.push({ date, balanceMinor: balance, source });
  }

  const backward: RolledDay[] = [];
  let dayAfter = anchorDay;
  balance = opening;
  for (const date of daysBetween(start ?? anchorDay, anchorDay)
    .slice(0, -1)
    .reverse()) {
    balance = exact(balance - (moves.get(dayAfter) ?? 0));
    backward.push({ date, balanceMinor: balance, source: "reverse_derived" });
    dayAfter = date;
  }
  return { currentMinor, days: [...backward.reverse(), ...forward] };
}
