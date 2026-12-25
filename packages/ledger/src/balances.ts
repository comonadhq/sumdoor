import type { AccountClassification } from "./accounts";
import { MoneyError } from "./money";

const DAY_MS = 86_400_000;
const FIRST_DAY = "0001-01-01";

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

function shiftDay(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The same calendar day one year earlier. 29 February gives 28 February. */
export function yearBefore(date: string): string {
  const year = Number(date.slice(0, 4)) - 1;
  if (year < 1) return FIRST_DAY;
  const monthAndDay = date.endsWith("-02-29") ? "-02-28" : date.slice(4);
  return `${String(year).padStart(4, "0")}${monthAndDay}`;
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
  const [firstDay, { amountMinor: opening }] = earliest;

  const forward: RolledDay[] = [];
  let balance = opening;
  for (let date = firstDay; date <= end; date = shiftDay(date, 1)) {
    const anchor = anchors.get(date);
    balance = anchor?.amountMinor ?? exact(balance + (moves.get(date) ?? 0));
    const source = anchor?.source ?? "derived";
    if (source !== "reported") forward.push({ date, balanceMinor: balance, source });
  }

  const backward: RolledDay[] = [];
  balance = opening;
  for (let day = firstDay; start !== null && day > start;) {
    balance = exact(balance - (moves.get(day) ?? 0));
    day = shiftDay(day, -1);
    backward.push({ date: day, balanceMinor: balance, source: "reverse_derived" });
  }
  return { currentMinor, days: [...backward.reverse(), ...forward] };
}
