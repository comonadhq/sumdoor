import { latestBaseCurrencyRun } from "@sumdoor/db/queries/base_currency_runs";
import {
  countSnapshotRows,
  type SnapshotRowCounts,
} from "@sumdoor/db/queries/base_currency_snapshots";
import type { Db } from "@sumdoor/db/queries/db";
import { fxRatesForDates } from "@sumdoor/db/queries/fx_rates";
import { currencyExponents } from "@sumdoor/db/queries/fx_snapshots";
import { type DatedRate, pairRate } from "@sumdoor/ledger/fx";
import { convert } from "@sumdoor/ledger/money";
import type { Read } from "@sumdoor/permissions/read";

import { lookupRate } from "./rate-read";

export type BaseCurrencyRun = {
  readonly id: string;
  readonly to: string;
  readonly status: "running" | "failed";
  readonly startedAt: string;
};

export type BaseCurrencyRows = {
  readonly counted: number;
  readonly leftOut: number;
};

/** The open recompute run of a Space, else its latest run where that run failed, else null (ADR 0012 D2). */
export async function baseCurrencyRun(db: Db, spaceId: string): Promise<BaseCurrencyRun | null> {
  const latest = await latestBaseCurrencyRun(db, spaceId);
  if (latest === null) return null;
  const { id, to, status, startedAt } = latest;
  return status === "completed" ? null : { id, to, status, startedAt };
}

/** The Transactions of a Space that a switch converts again, and those whose snapshot a lock keeps (I5, ADR 0012 D2). */
export async function baseCurrencySwitchCounts(
  db: Db,
  spaceId: string,
): Promise<SnapshotRowCounts> {
  return countSnapshotRows(db, spaceId);
}

function gapDetail({ leftOut }: BaseCurrencyRows, run: BaseCurrencyRun | null): string {
  if (run === null) return `Transactions with no amount in the Base currency: ${leftOut}`;
  switch (run.status) {
    case "running":
      return `The Base currency is being changed to ${run.to}`;
    case "failed":
      return `The last change of the Base currency to ${run.to} failed`;
    default: {
      const exhaustive: never = run.status;
      return exhaustive;
    }
  }
}

/**
 * Wraps an aggregate that counts only the rows of `snapshotCountsIn` for the Base currency of the Space (I10, ADR 0012 D2).
 * It is `partial` when it leaves a row out, and `not_available` when it counts none, never a figure of 0.
 */
export function baseCurrencyRead<T>(
  data: T,
  rows: BaseCurrencyRows,
  run: BaseCurrencyRun | null,
): Read<T> {
  if (rows.leftOut === 0) return { state: "ready", data };
  const gap = { reason: "missing_rate", detail: gapDetail(rows, run) } as const;
  return rows.counted === 0
    ? { state: "not_available", ...gap }
    : { state: "partial", data, ...gap };
}

const MISSING_RATE = { state: "not_available", reason: "missing_rate" } as const;

/** A `Read` of one rate or one conversion, which is ready or has no rate, and is never partial. */
export type RateRead<T> = Extract<Read<T>, { state: "ready" }> | typeof MISSING_RATE;

export type ConvertedAmount = DatedRate & {
  readonly amountMinor: number;
  readonly currency: string;
};

/** The units of `quote` that one unit of `base` buys on a date, or `missing_rate`, never 1:1 (I10, ADR 0012 D4). */
export async function rateOn(
  db: Db,
  pair: { readonly base: string; readonly quote: string; readonly date: string },
): Promise<RateRead<DatedRate>> {
  const rate = await lookupRate(db, pair);
  return rate === null ? MISSING_RATE : { state: "ready", data: rate };
}

export async function ratesForDates(
  db: Db,
  quote: string,
  requests: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const pairs = Array.from(requests, ([currency, dates]) =>
    Array.from(dates, (date) => ({ currency, date })),
  ).flat();
  const rates = new Map<string, Map<string, DatedRate>>();
  if (pairs.length === 0) return rates;
  for (const row of await fxRatesForDates(db, quote, pairs)) {
    const rate = pairRate(row);
    if (rate === null) continue;
    const dated = rates.get(row.currency) ?? new Map<string, DatedRate>();
    dated.set(row.date, { rate, rateDate: row.rateDate });
    rates.set(row.currency, dated);
  }
  return rates;
}

/**
 * Converts minor units of `currency` into `to` at the rate of a date, or answers `missing_rate`, never 1:1 (I10, ADR 0012 D4).
 * It throws a `MoneyError` with the code `out_of_range` when the converted amount is no safe integer.
 */
export async function convertOn(
  db: Db,
  amount: {
    readonly amountMinor: number;
    readonly currency: string;
    readonly to: string;
    readonly date: string;
  },
): Promise<RateRead<ConvertedAmount>> {
  const { amountMinor, currency, to, date } = amount;
  const rate = await lookupRate(db, { base: currency, quote: to, date });
  if (rate === null) return MISSING_RATE;
  const exponents = await currencyExponents(db, new Set([currency, to]));
  const from = exponents.get(currency);
  const into = exponents.get(to);
  if (from === undefined || into === undefined) {
    throw new RangeError(`currencies holds no exponent for ${currency} or ${to}`);
  }
  return {
    state: "ready",
    data: { amountMinor: convert(amountMinor, rate.rate, from, into), currency: to, ...rate },
  };
}
