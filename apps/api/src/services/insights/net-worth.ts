import type { Db } from "@sumdoor/db/queries/db";
import { ACCOUNT_BALANCE_SOURCES, WRAPPER_LIQUIDITIES } from "@sumdoor/db/vocabularies";
import { flowsFactor, yearBefore } from "@sumdoor/ledger/balances";
import { type DatedRate, type MoneyCurrency, nextDay } from "@sumdoor/ledger/fx";
import { convert, MoneyError } from "@sumdoor/ledger/money";
import {
  decomposeNetWorth,
  type NetWorthChange,
  type NetWorthDay,
} from "@sumdoor/ledger/net-worth";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { today } from "../../api/today";
import { baseCurrency, timeZone } from "../access/read-contracts";
import { baseCurrencyRun, ratesForDates } from "../fx/read-contracts";
import {
  type NetWorthHistory,
  netWorthHistory,
  type NetWorthPart,
  netWorthParts,
} from "../ledger/read-contracts";
import { type AccountWrapper, wrapperCatalogue } from "../platform/read-contracts";

const RANGE = z.enum(["1M", "3M", "1Y", "All"]);
const CAUSES = ["missing_rate", "no_balance", "history_shallow"] as const;
const NO_CURRENCY = "XXX";

const COVERAGE = z.object({
  enabled: z.int(),
  covered: z.int(),
  missing_rate: z.int(),
  no_balance: z.int(),
  history_shallow: z.int(),
});
const AMOUNTS = z.object({
  assetsMinor: z.int(),
  liabilitiesMinor: z.int(),
  netWorthMinor: z.int(),
});
const SOURCE = z.enum([...ACCOUNT_BALANCE_SOURCES, "current"]);
const GROUP = AMOUNTS.extend({
  group: z.string(),
  liquidity: z.enum(WRAPPER_LIQUIDITIES).nullable(),
  covered: z.int(),
});
const POSITION = AMOUNTS.extend({
  groups: z.array(GROUP),
  sources: z.array(SOURCE),
  rates: z.array(z.object({ currency: z.string(), rateDate: z.iso.date(), rate: z.string() })),
  accounts: z
    .array(
      z.object({
        accountId: z.guid(),
        name: z.string(),
        wrapperCode: z.string().nullable(),
        group: z.string(),
        source: SOURCE,
        amountMinor: z.int(),
      }),
    )
    .optional(),
});
const POINT = z.object({ date: z.iso.date(), coverage: COVERAGE });
const DAY = z.discriminatedUnion("state", [
  POINT.extend({
    state: z.literal("not_available"),
    reason: z.enum(CAUSES),
    through: z.iso.date(),
  }),
  POINT.extend({ ...POSITION.shape, state: z.literal("ready") }),
  POINT.extend({ ...POSITION.shape, state: z.literal("partial"), reason: z.enum(CAUSES) }),
]);
const CHANGE = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    currency: z.string(),
    openingMinor: z.int(),
    closingMinor: z.int(),
    deltaMinor: z.int(),
    flowsMinor: z.int(),
    marketMinor: z.int(),
    fxMinor: z.int(),
    adjustmentsMinor: z.int(),
  }),
  z.object({
    state: z.literal("not_available"),
    reason: z.enum([
      ...CAUSES,
      "onboarding_incomplete",
      "invalid_range",
      "invalid_currency",
      "coverage_changed",
      "ambiguous_balance",
      "unexplained",
      "missing_price",
    ]),
  }),
]) satisfies z.ZodType<NetWorthChange>;
const SWITCH = z.object({ status: z.enum(["updating", "failed"]), to: z.string() });
const HISTORY = POSITION.extend({
  basis: z.literal("report_date"),
  coverage: COVERAGE,
  series: z.array(DAY),
  change: CHANGE,
});
const NET_WORTH = z.object({
  asOf: z.iso.date(),
  from: z.iso.date(),
  total: z.object({ amountMinor: z.int(), currency: z.string() }),
  earliestCompleteFrom: z.iso.date().optional(),
  currencySwitch: SWITCH.optional(),
  ...HISTORY.partial().shape,
});

export const NET_WORTH_QUERY = z.strictObject({ range: RANGE.default("1Y") });
export const NET_WORTH_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: NET_WORTH }),
  z.object({
    state: z.literal("partial"),
    data: NET_WORTH,
    completeFrom: z.iso.date().optional(),
    reason: z.enum(CAUSES),
    detail: z.string(),
  }),
  z.object({
    state: z.literal("not_available"),
    reason: z.enum(["missing_rate", "no_balance", "onboarding_incomplete"]),
    detail: z.string().optional(),
    currencySwitch: SWITCH.optional(),
  }),
  z.object({ state: z.literal("empty"), currencySwitch: SWITCH.optional() }),
]) satisfies z.ZodType<Read<z.output<typeof NET_WORTH>>>;

export type NetWorthRead = z.output<typeof NET_WORTH_READ>;
type Axis = { readonly asOf: string; readonly from: string };
type Day = z.output<typeof DAY>;
type Evidence = {
  readonly history: NetWorthHistory;
  readonly wrappers: ReadonlyMap<string, AccountWrapper>;
  readonly rates: ReadonlyMap<string, ReadonlyMap<string, DatedRate>>;
  readonly includeAccounts: boolean;
};
type Figure = {
  readonly part: NetWorthPart;
  readonly rate: DatedRate;
  readonly source: z.output<typeof SOURCE>;
  readonly amount: bigint;
};

function startDate(range: z.output<typeof RANGE>, asOf: string, earliest: string | undefined) {
  switch (range) {
    case "All":
      return earliest && earliest < asOf ? earliest : asOf;
    case "1Y":
      return yearBefore(asOf);
    case "1M":
    case "3M": {
      const date = new Date(asOf);
      const day = date.getUTCDate();
      date.setUTCMonth(date.getUTCMonth() - (range === "1M" ? 1 : 3) + 1, 0);
      date.setUTCDate(Math.min(day, date.getUTCDate()));
      return date.toISOString().slice(0, 10);
    }
    default: {
      const neverRange: never = range;
      return neverRange;
    }
  }
}

function startsOf(parts: readonly NetWorthPart[]) {
  const starts = parts
    .flatMap((p) => (p.enabled && p.historyCompleteFrom !== null ? [p.historyCompleteFrom] : []))
    .sort();
  return {
    earliest: starts[0],
    latest: starts.length === parts.filter((p) => p.enabled).length ? starts.at(-1) : undefined,
  };
}

function figure(
  part: NetWorthPart,
  base: MoneyCurrency,
  amount: number,
  rate: DatedRate,
  source: Figure["source"],
): Figure {
  const minor = convert(amount, rate.rate, part.exponent, base.exponent);
  return { part, rate, source, amount: BigInt(flowsFactor(part.classification)) * BigInt(minor) };
}

function safe(value: bigint) {
  const total = Number(value);
  if (!Number.isSafeInteger(total))
    throw new MoneyError("out_of_range", "net worth is outside the safe integer range");
  return total;
}

function amounts(figures: readonly Figure[]) {
  let assets = 0n;
  let liabilities = 0n;
  for (const { part, amount } of figures) {
    if (part.classification === "asset") assets += amount;
    else liabilities -= amount;
  }
  return {
    assetsMinor: safe(assets),
    liabilitiesMinor: safe(liabilities),
    netWorthMinor: safe(assets - liabilities),
  };
}

function position(
  figures: readonly Figure[],
  { wrappers, includeAccounts }: Evidence,
): z.output<typeof POSITION> {
  const groups = new Map<
    string,
    { group: string; liquidity: AccountWrapper["liquidity"] | null; rows: Figure[] }
  >();
  const rates = new Map<string, DatedRate>();
  const accounts = [];
  for (const row of figures) {
    const { part, rate, source, amount } = row;
    const wrapper = part.wrapperCode === null ? undefined : wrappers.get(part.wrapperCode);
    const group = wrapper?.netWorthGroup ?? part.kind;
    const liquidity = wrapper?.liquidity ?? null;
    const key = JSON.stringify([group, liquidity]);
    const existing = groups.get(key);
    if (existing) existing.rows.push(row);
    else groups.set(key, { group, liquidity, rows: [row] });
    rates.set(part.currency, rate);
    if (includeAccounts)
      accounts.push({
        accountId: part.accountId,
        name: part.name,
        wrapperCode: part.wrapperCode,
        group,
        source,
        amountMinor: safe(amount),
      });
  }
  return {
    ...amounts(figures),
    groups: Array.from(groups.values(), ({ group, liquidity, rows }) => ({
      group,
      liquidity,
      covered: rows.length,
      ...amounts(rows),
    })),
    rates: Array.from(rates, ([currency, rate]) => ({ currency, ...rate })),
    sources: [...new Set(figures.map((row) => row.source))],
    ...(includeAccounts ? { accounts } : {}),
  };
}

function omissions() {
  return {
    missing_rate: new Set<number>(),
    no_balance: new Set<number>(),
    history_shallow: new Set<number>(),
  };
}
type Omissions = ReturnType<typeof omissions>;

function coverageOf(enabled: number, covered: number, missing: Omissions) {
  return {
    enabled,
    covered,
    missing_rate: missing.missing_rate.size,
    no_balance: missing.no_balance.size,
    history_shallow: missing.history_shallow.size,
  };
}
function reasonFor(missing: Omissions) {
  return CAUSES.find((cause) => missing[cause].size > 0);
}
function detailOf(missing: Omissions) {
  return CAUSES.filter((cause) => missing[cause].size > 0)
    .map((cause) => `${cause}: ${missing[cause].size}`)
    .join(", ");
}

function historyOf(
  evidence: Evidence,
  base: MoneyCurrency,
  { from, asOf }: Axis,
  omitted: Omissions,
  current: Figure[],
): z.output<typeof HISTORY> {
  const accounts = evidence.history.map(({ part, days, flows, valuations }) => {
    const anchors = new Map(valuations.map((row) => [row.date, row.amountMinor]));
    const byDate = new Map(days.map((row) => [row.date, row]));
    const priced: NetWorthDay[] = [];
    return { part, byDate, anchors, priced, flows };
  });
  const series: Day[] = [];
  for (let date = from; date <= asOf; date = nextDay(date)) {
    const figures: Figure[] = [];
    const missing = omissions();
    for (const [index, { part, byDate, anchors, priced }] of accounts.entries()) {
      const { historyCompleteFrom: start, currency } = part;
      if (start === null || date < start) {
        missing.history_shallow.add(index);
        continue;
      }
      const day = byDate.get(date);
      if (!day) {
        missing.no_balance.add(index);
        continue;
      }
      const rate =
        date === asOf
          ? part.rate
          : currency === base.code
            ? { rate: "1.0000000000", rateDate: date }
            : evidence.rates.get(currency)?.get(date);
      if (rate) figures.push(figure(part, base, day.balanceMinor, rate, day.source));
      else missing.missing_rate.add(index);
      const source =
        day.source === "valuation" && anchors.get(date) !== day.balanceMinor
          ? "derived"
          : day.source;
      const value = {
        date,
        balanceMinor: day.balanceMinor,
        rate: rate ? { ...rate, baseCurrency: base.code } : null,
      };
      priced.push(
        source === "adjustment" ? { ...value, source, adjustmentMinor: 0 } : { ...value, source },
      );
    }
    for (const cause of CAUSES) for (const id of missing[cause]) omitted[cause].add(id);
    const coverage = coverageOf(accounts.length, figures.length, missing);
    const reason = reasonFor(missing);
    if (reason && figures.length === 0) {
      const last = series.at(-1);
      if (
        last?.state === "not_available" &&
        last.reason === reason &&
        CAUSES.every((cause) => last.coverage[cause] === coverage[cause])
      ) {
        last.through = date;
      } else series.push({ date, through: date, coverage, state: "not_available", reason });
    } else {
      const snapshot = { date, coverage, ...position(figures, evidence) };
      series.push(
        reason ? { ...snapshot, state: "partial", reason } : { ...snapshot, state: "ready" },
      );
    }
  }
  const change = decomposeNetWorth({
    from,
    asOf,
    base,
    accounts: accounts.map(({ part, flows, priced }) => ({
      classification: part.classification,
      historyCompleteFrom: part.historyCompleteFrom,
      flows,
      days: priced,
      currency: { code: part.currency, exponent: part.exponent },
    })),
  });
  const matchesHeadline = accounts.every(
    ({ part, byDate }) => byDate.get(asOf)?.balanceMinor === part.currentMinor,
  );
  return {
    ...position(current, evidence),
    basis: "report_date",
    coverage: coverageOf(accounts.length, current.length, omitted),
    series,
    change:
      change.state === "ready" && !matchesHeadline
        ? { state: "not_available", reason: "unexplained" }
        : change,
  };
}

export function netWorthOf(
  parts: readonly NetWorthPart[],
  base: MoneyCurrency | null,
  axis: Axis,
  evidence?: Evidence,
  currencySwitch?: z.output<typeof SWITCH>,
): NetWorthRead {
  const enabled = parts.filter((part) => part.enabled);
  const status = currencySwitch ? { currencySwitch } : {};
  if (!enabled.length) return { state: "empty", ...status };
  if (!base) return { state: "not_available", reason: "onboarding_incomplete", ...status };
  const omitted = omissions();
  const current: Figure[] = [];
  for (const [index, part] of enabled.entries()) {
    if (part.rate === null) omitted.missing_rate.add(index);
    if (part.currentMinor === null) omitted.no_balance.add(index);
    if (part.rate && part.currentMinor !== null)
      current.push(figure(part, base, part.currentMinor, part.rate, "current"));
  }
  if (!current.length)
    return {
      state: "not_available",
      reason: omitted.missing_rate.size ? "missing_rate" : "no_balance",
      detail: detailOf(omitted),
      ...status,
    };
  for (const [index, part] of enabled.entries()) {
    if (!part.historyCompleteFrom || part.historyCompleteFrom > axis.from)
      omitted.history_shallow.add(index);
  }
  const { earliest, latest } = startsOf(enabled);
  const history = evidence ? historyOf(evidence, base, axis, omitted, current) : undefined;
  const data = {
    ...axis,
    ...status,
    ...history,
    total: {
      amountMinor: safe(current.reduce((sum, row) => sum + row.amount, 0n)),
      currency: base.code,
    },
    ...(earliest === undefined ? {} : { earliestCompleteFrom: earliest }),
  };
  const reason = reasonFor(omitted);
  if (!reason) return { state: "ready", data };
  return {
    state: "partial",
    data,
    ...(latest === undefined ? {} : { completeFrom: latest }),
    reason,
    detail: detailOf(omitted),
  };
}

export async function readNetWorth(
  db: Db,
  spaceId: string,
  { range }: z.output<typeof NET_WORTH_QUERY>,
  includeAccounts = false,
): Promise<NetWorthRead> {
  const asOf = today(await timeZone(db, spaceId));
  const base = await baseCurrency(db, spaceId);
  const run = await baseCurrencyRun(db, spaceId);
  const currencySwitch = run
    ? SWITCH.parse({ status: run.status === "running" ? "updating" : "failed", to: run.to })
    : undefined;
  const parts = await netWorthParts(db, spaceId, {
    baseCurrency: base?.code ?? NO_CURRENCY,
    date: asOf,
  });
  const from = startDate(range, asOf, startsOf(parts).earliest);
  if (!base || !parts.some((p) => p.enabled && p.rate && p.currentMinor !== null)) {
    return netWorthOf(parts, base, { asOf, from }, undefined, currencySwitch);
  }
  const history = await netWorthHistory(db, spaceId, parts, from, asOf);
  const requests = new Map<string, Set<string>>();
  for (const { part, days } of history) {
    const { currency, historyCompleteFrom: start } = part;
    if (currency === base.code || currency === NO_CURRENCY || !start) continue;
    const dates = requests.get(currency) ?? new Set<string>();
    for (const { date } of days) if (date >= start && date !== asOf) dates.add(date);
    requests.set(currency, dates);
  }
  const rates = await ratesForDates(db, base.code, requests);
  const wrappers = new Map((await wrapperCatalogue(db)).map((wrapper) => [wrapper.code, wrapper]));
  return netWorthOf(
    parts,
    base,
    { from, asOf },
    { history, rates, wrappers, includeAccounts },
    currencySwitch,
  );
}
