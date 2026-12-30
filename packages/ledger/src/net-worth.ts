import { type AccountToRoll, flowsFactor, type RolledDay as BalanceDay } from "./balances";
import { calendarDay } from "./candidates";
import { type DatedRate, type MoneyCurrency, nextDay } from "./fx";
import { convert } from "./money";
import { assertExponent, assertSafeInteger, bigintToSafeNumber as safe } from "./money/errors";
import { validCurrency } from "./sankey-contract";

type RolledDay = {
  readonly source: Exclude<BalanceDay["source"], "valuation">;
  readonly adjustmentMinor?: never;
};

type ValuationDay = { readonly source: "valuation"; readonly adjustmentMinor?: never };
type AdjustmentDay = { readonly source: "adjustment"; readonly adjustmentMinor: number };
type DailyBalance = Omit<BalanceDay, "source"> & (RolledDay | ValuationDay | AdjustmentDay);

export type NetWorthDay = DailyBalance & {
  readonly rate?: (DatedRate & { readonly baseCurrency: string }) | null;
  readonly marketMinor?: number | null;
};

export type NetWorthAccount = Pick<
  AccountToRoll,
  "classification" | "historyCompleteFrom" | "flows"
> & {
  readonly currency: MoneyCurrency;
  readonly days: readonly NetWorthDay[];
  readonly closedOn?: string | null;
};

export type NetWorthRange = {
  readonly from: string;
  readonly asOf: string;
  readonly base: MoneyCurrency | null;
  readonly accounts: readonly NetWorthAccount[];
};

type Gap = {
  readonly state: "not_available";
  readonly reason:
    | "onboarding_incomplete"
    | "invalid_range"
    | "invalid_currency"
    | "coverage_changed"
    | "history_shallow"
    | "no_balance"
    | "ambiguous_balance"
    | "unexplained"
    | "missing_rate"
    | "missing_price";
};

export type NetWorthChange =
  | Gap
  | {
      readonly state: "ready";
      readonly currency: string;
      readonly openingMinor: number;
      readonly closingMinor: number;
      readonly deltaMinor: number;
      readonly flowsMinor: number;
      readonly marketMinor: number;
      readonly fxMinor: number;
      readonly adjustmentsMinor: number;
    };

function validCurrencies(base: MoneyCurrency, accounts: readonly NetWorthAccount[]) {
  if (!validCurrency(base.code)) return false;
  const exponents = new Map([[base.code, assertExponent(base.exponent)]]);
  for (const { currency } of accounts) {
    const { code, exponent } = currency;
    if (!validCurrency(code) || (exponents.get(code) ?? exponent) !== exponent) return false;
    exponents.set(code, assertExponent(exponent));
  }
  return true;
}

function validAccountDates({ historyCompleteFrom, closedOn, flows }: NetWorthAccount) {
  return (
    (historyCompleteFrom === null || Number.isFinite(calendarDay(historyCompleteFrom))) &&
    (closedOn == null || Number.isFinite(calendarDay(closedOn))) &&
    flows.every(({ date }) => Number.isFinite(calendarDay(date)))
  );
}

function postedFlows({ flows }: NetWorthAccount, from: string, asOf: string) {
  const totals = new Map<string, bigint>();
  for (const { date, amountMinor } of flows) {
    if (date > from && date <= asOf) {
      totals.set(
        date,
        (totals.get(date) ?? 0n) + BigInt(assertSafeInteger(amountMinor, "amountMinor")),
      );
    }
  }
  return totals;
}

function balancesFor(
  { closedOn, historyCompleteFrom, days }: NetWorthAccount,
  from: string,
  asOf: string,
): Gap | { readonly state: "ready"; readonly days: ReadonlyMap<string, NetWorthDay> } {
  if (historyCompleteFrom === null || historyCompleteFrom > from) {
    return { state: "not_available", reason: "history_shallow" };
  }
  if (closedOn != null && closedOn < asOf) {
    return { state: "not_available", reason: "coverage_changed" };
  }
  const indexed = new Map<string, NetWorthDay>();
  for (const day of days) {
    if (day.date < from || day.date > asOf) continue;
    if (indexed.has(day.date)) return { state: "not_available", reason: "ambiguous_balance" };
    indexed.set(day.date, day);
  }
  return { state: "ready", days: indexed };
}

type Position = { readonly balance: bigint; readonly worth: bigint };

function rateFor(day: NetWorthDay, currency: MoneyCurrency, base: MoneyCurrency) {
  const { rate } = day;
  if (
    rate != null &&
    (!validCurrency(rate.baseCurrency) || !Number.isFinite(calendarDay(rate.rateDate)))
  ) {
    return null;
  }
  if (currency.code === base.code) return "1";
  return rate?.baseCurrency === base.code && rate.rateDate <= day.date ? rate.rate : null;
}

/**
 * Explains (from, asOf] in one Base currency. Supply one roll per Account with posted flows.
 * closedOn is the last included date. A later Valuation anchors the actual closing balance.
 * Market moves and explicit adjustments change the stored balance in Account minor units.
 * Omit marketMinor for no exposure. Use null for a required price that is missing.
 */
export function decomposeNetWorth({ from, asOf, base, accounts }: NetWorthRange): NetWorthChange {
  if (base === null) return { state: "not_available", reason: "onboarding_incomplete" };
  if (!(calendarDay(from) <= calendarDay(asOf)) || !accounts.every(validAccountDates)) {
    return { state: "not_available", reason: "invalid_range" };
  }
  if (!validCurrencies(base, accounts)) {
    return { state: "not_available", reason: "invalid_currency" };
  }
  const active = accounts.filter(({ closedOn }) => closedOn == null || closedOn >= from);
  if (active.length === 0) return { state: "not_available", reason: "no_balance" };
  let opening = 0n;
  let closing = 0n;
  let flows = 0n;
  let fx = 0n;
  let market = 0n;
  let adjustments = 0n;
  for (const account of active) {
    const indexed = balancesFor(account, from, asOf);
    if (indexed.state === "not_available") return indexed;
    const { currency } = account;
    const sign = BigInt(flowsFactor(account.classification));
    const posted = postedFlows(account, from, asOf);
    let previous: Position | undefined;
    for (let date = from; ; date = nextDay(date)) {
      const day = indexed.days.get(date);
      if (!day) return { state: "not_available", reason: "no_balance" };
      if (day.marketMinor === null) return { state: "not_available", reason: "missing_price" };
      const rate = rateFor(day, currency, base);
      if (rate === null) return { state: "not_available", reason: "missing_rate" };
      const value = (amount: bigint) =>
        sign * BigInt(convert(safe(amount), rate, currency.exponent, base.exponent));
      const balance = BigInt(assertSafeInteger(day.balanceMinor, "balanceMinor"));
      if (day.source !== "adjustment" && day.adjustmentMinor !== undefined) {
        return { state: "not_available", reason: "unexplained" };
      }
      const adjustment =
        day.source === "adjustment"
          ? BigInt(assertSafeInteger(day.adjustmentMinor, "adjustmentMinor"))
          : 0n;
      const worth = value(balance);
      if (previous === undefined) {
        opening += worth;
      } else {
        const afterFlow = previous.balance + sign * (posted.get(date) ?? 0n);
        const afterMarket =
          afterFlow + BigInt(assertSafeInteger(day.marketMinor ?? 0, "marketMinor"));
        if (day.source !== "valuation" && balance !== afterMarket + adjustment) {
          return { state: "not_available", reason: "unexplained" };
        }
        const repriced = value(previous.balance);
        const funded = value(afterFlow);
        const marked = value(afterMarket);
        fx += repriced - previous.worth;
        flows += funded - repriced;
        market += marked - funded;
        adjustments += worth - marked;
      }
      previous = { balance, worth };
      if (date === asOf) {
        closing += worth;
        break;
      }
    }
  }
  return {
    state: "ready",
    currency: base.code,
    openingMinor: safe(opening),
    closingMinor: safe(closing),
    deltaMinor: safe(closing - opening),
    flowsMinor: safe(flows),
    marketMinor: safe(market),
    fxMinor: safe(fx),
    adjustmentsMinor: safe(adjustments),
  };
}
