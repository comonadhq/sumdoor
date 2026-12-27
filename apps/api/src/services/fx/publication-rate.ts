import { fxRateToDriver } from "@sumdoor/db";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 60_000;

export function requestSignal(run: AbortSignal): AbortSignal {
  return AbortSignal.any([run, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
}

// Source: ADR 0003 D3, ADR 0012 D4 (the ECB publishes units of a currency for one euro).
export const FX_BASE_CURRENCY = "EUR";
const UNASSIGNED_CURRENCY = "XXX";

const SCIENTIFIC_RATE = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d{1,2})$/;

function expandScientificDecimal(text: string): string {
  const match = SCIENTIFIC_RATE.exec(text);
  if (match === null) return text;
  const [, integer = "", fraction = "", exponentText] = match;
  const digits = `${integer}${fraction}`;
  const point = integer.length + Number(exponentText);
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return digits.padEnd(point, "0");
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Parses one published rate into the decimal string that numeric(20,10) holds without rounding (ADR 0003 D3). */
export function publishedRate(raw: string, quote: string): string {
  const text = expandScientificDecimal(raw.trim());
  if (!/[1-9]/.test(text)) throw new RangeError(`Invalid FX rate for ${quote}`);
  try {
    return fxRateToDriver(text);
  } catch (error) {
    throw new RangeError(`Invalid FX rate precision or range for ${quote}`, { cause: error });
  }
}

/** The currencies a load can write: every code of `currencies` that is neither the base nor unassigned (ADR 0012 D4). */
export function quotableCurrencies(codes: Iterable<string>): ReadonlySet<string> {
  return new Set(
    [...codes].filter((code) => code !== FX_BASE_CURRENCY && code !== UNASSIGNED_CURRENCY),
  );
}
