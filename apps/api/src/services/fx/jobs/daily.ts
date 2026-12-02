import { currencies, type FxRateProvider, fxRates, fxRateToDriver } from "@sumdoor/db";
import { isValidIsoCalendarDate, type TaskPayload } from "@sumdoor/jobs";
import { z } from "zod";

import type { AmbientJobContext } from "../../jobs/context";

// Source: ADR 0003 D3, ADR 0012 D4, docs/DEPLOYMENT.md §1 (Frankfurter v2 ECB reference rates).
export const FRANKFURTER_V2_RATES_URL = "https://api.frankfurter.dev/v2/rates";
export const FX_BASE_CURRENCY = "EUR";
const UNASSIGNED_CURRENCY = "XXX";

export type FxRateInsertRow = {
  readonly date: string;
  readonly base: string;
  readonly quote: string;
  readonly rate: string;
  readonly provider: FxRateProvider;
};

export type FxDailyOutput = {
  readonly date: string;
  readonly publishedDate: string;
  readonly written: number;
  readonly carried: number;
  readonly currencies: readonly string[];
};

const frankfurterV2Entry = z.object({
  date: z.string(),
  base: z.string(),
  quote: z.string(),
  rate: z.union([z.number().positive(), z.string()]),
});

const frankfurterObjectResponse = z.object({
  date: z.string(),
  base: z.string(),
  rates: z.record(z.string(), z.union([z.number().positive(), z.string()])),
});

const SCIENTIFIC_RATE = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/;

function expandScientificDecimal(text: string): string {
  const match = SCIENTIFIC_RATE.exec(text);
  if (match === null) return text;
  const intPart = match[1] ?? "";
  const fracPart = match[2] ?? "";
  const exponent = Number(match[3]);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 20) return text;
  const digits = `${intPart}${fracPart}`;
  const decimalPos = intPart.length + exponent;
  if (decimalPos <= 0) {
    return `0.${"0".repeat(-decimalPos)}${digits}`.replace(/\.?0+$/, "");
  }
  if (decimalPos >= digits.length) {
    return `${digits}${"0".repeat(decimalPos - digits.length)}`;
  }
  return `${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`.replace(/\.?0+$/, "");
}

function formatRateDecimal(raw: number | string, quote: string): string {
  if (typeof raw === "number" && !Number.isFinite(raw)) {
    throw new RangeError(`Invalid FX rate for ${quote}`);
  }
  const rawText = typeof raw === "string" ? raw.trim() : String(raw);
  const text = expandScientificDecimal(rawText);
  if (text === "" || Number(text) <= 0 || !Number.isFinite(Number(text))) {
    throw new RangeError(`Invalid FX rate for ${quote}`);
  }
  try {
    return fxRateToDriver(text);
  } catch {
    throw new RangeError(`Invalid FX rate precision or range for ${quote}`);
  }
}

function nextIsoDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const next = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, (d ?? 1) + 1));
  return next.toISOString().slice(0, 10);
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Builds published ECB and weekend/holiday carry-forward fx_rates rows from one ECB publication (ADR 0012 D4). */
export function buildFxDailyRows(input: {
  readonly runDate: string;
  readonly publishedDate: string;
  readonly rates: Readonly<Record<string, number | string>>;
  readonly knownCurrencies: ReadonlySet<string>;
}): readonly FxRateInsertRow[] {
  if (!isValidIsoCalendarDate(input.runDate) || !isValidIsoCalendarDate(input.publishedDate)) {
    throw new RangeError("buildFxDailyRows requires valid ISO calendar dates");
  }
  if (input.publishedDate > input.runDate) {
    throw new RangeError("publishedDate cannot be after runDate");
  }
  const normalized: Array<{ readonly quote: string; readonly rate: string }> = [];
  for (const [rawQuote, rawRate] of Object.entries(input.rates).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const quote = rawQuote.trim().toUpperCase();
    if (quote === FX_BASE_CURRENCY || quote === UNASSIGNED_CURRENCY) continue;
    if (!input.knownCurrencies.has(quote)) continue;
    const rate = formatRateDecimal(rawRate, quote);
    normalized.push({ quote, rate });
  }
  const rows: FxRateInsertRow[] = [];
  for (const item of normalized) {
    rows.push({
      date: input.publishedDate,
      base: FX_BASE_CURRENCY,
      quote: item.quote,
      rate: item.rate,
      provider: "ecb",
    });
  }
  let day = input.publishedDate;
  while (day < input.runDate) {
    day = nextIsoDate(day);
    for (const item of normalized) {
      rows.push({
        date: day,
        base: FX_BASE_CURRENCY,
        quote: item.quote,
        rate: item.rate,
        provider: "ecb-carry",
      });
    }
  }
  return rows;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function preserveDecimalRatesInJson(rawJson: string): string {
  return rawJson
    .replace(/("rate"\s*:\s*)(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=\s*[,}\]])/g, '$1"$2"')
    .replace(/("[A-Za-z]{3}"\s*:\s*)(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=\s*[,}\]])/g, '$1"$2"');
}

async function fetchFrankfurterRates(
  runDate: string,
  fetchFn: FetchLike,
  signal: AbortSignal,
): Promise<{ readonly publishedDate: string; readonly rates: Record<string, number | string> }> {
  const url = `${FRANKFURTER_V2_RATES_URL}?base=${FX_BASE_CURRENCY}&date=${encodeURIComponent(runDate)}&providers=ecb`;
  const response = await fetchFn(url, { signal });
  if (!response.ok) {
    throw new Error(`Frankfurter v2 request failed with status ${response.status}`);
  }
  const json: unknown = JSON.parse(preserveDecimalRatesInJson(await response.text()));
  const arrayParsed = z.array(frankfurterV2Entry).safeParse(json);
  if (arrayParsed.success) {
    const entries = arrayParsed.data.filter(
      (entry) => entry.base.trim().toUpperCase() === FX_BASE_CURRENCY,
    );
    const first = entries[0];
    if (first === undefined) {
      throw new Error("Frankfurter v2 response contained no EUR rates");
    }
    const distinctDates = new Set(entries.map((entry) => entry.date));
    if (distinctDates.size > 1) {
      throw new Error("Frankfurter v2 response contained multiple publication dates");
    }
    const publishedDate = first.date;
    const rates: Record<string, number | string> = {};
    for (const entry of entries) {
      rates[entry.quote] = entry.rate;
    }
    return { publishedDate, rates };
  }
  const objectParsed = frankfurterObjectResponse.parse(json);
  if (objectParsed.base.trim().toUpperCase() !== FX_BASE_CURRENCY) {
    throw new Error(`Expected EUR base rates, received ${objectParsed.base}`);
  }
  return { publishedDate: objectParsed.date, rates: objectParsed.rates };
}

/** Daily fx.daily handler body: loads EUR-based ECB rates and carries skipped days forward (ADR 0003 D3, ADR 0005 D1). */
export async function runFxDaily(
  payload: TaskPayload<"fx.daily">,
  ctx: AmbientJobContext,
  deps?: { readonly fetch?: FetchLike; readonly todayUtc?: () => string },
): Promise<FxDailyOutput> {
  const runDate = payload.date ?? (deps?.todayUtc ?? utcToday)();
  const knownRows = await ctx.db.select({ code: currencies.code }).from(currencies);
  const knownCurrencies = new Set(knownRows.map((row) => row.code.trim().toUpperCase()));
  const { publishedDate, rates } = await fetchFrankfurterRates(
    runDate,
    deps?.fetch ?? fetch,
    ctx.signal,
  );
  const rows = buildFxDailyRows({ runDate, publishedDate, rates, knownCurrencies });
  const inserted =
    rows.length === 0
      ? []
      : await ctx.db
          .insert(fxRates)
          .values([...rows])
          .onConflictDoNothing({ target: [fxRates.date, fxRates.base, fxRates.quote] })
          .returning({ quote: fxRates.quote, provider: fxRates.provider });

  const written = inserted.filter((row) => row.provider === "ecb").length;
  const carried = inserted.filter((row) => row.provider === "ecb-carry").length;
  const currencyList = [...new Set(rows.map((row) => row.quote))].sort();
  ctx.log.info({
    event: "fx.daily.completed",
    ids: { date: runDate, publishedDate, written, carried },
  });
  return {
    date: runDate,
    publishedDate,
    written,
    carried,
    currencies: currencyList,
  };
}
