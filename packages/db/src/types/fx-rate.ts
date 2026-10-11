// FX rates (ADR 0003 D3): SQL `numeric(20,10)` ⇄ a decimal string, never a JS number, so all ten
// decimals survive a core select, insert and update. A rate is written as a plain unsigned decimal
// with at most ten integer digits (the column's precision 20 minus its scale 10) and at most ten
// decimals: a longer fraction would be rounded by Postgres without a word, so it is refused here
// instead. Postgres reads a rate back at its scale — "1.25" comes back as "1.2500000000". Whether a
// rate may be zero is the owning table's CHECK (B04/S3's `fx_rates`), not this type's.
//
// Not through a relational nested read. Drizzle 0.45's relational queries (RQB v1) build a nested
// `with:` relation as `json_build_array(...)`, which is read through `JSON.parse`, so a numeric
// arrives here as a JS number that has already lost digits (9999999999.9999999999 arrives as
// 10000000000). This type throws FxRateError on that number by design, rather than hand back a
// rounded rate. To read a rate in that position, leave the column out and select its text —
// `columns: { fxRate: false }, extras: (t, { sql }) => ({ fxRate:
// sql<string>`${t.fxRate}::text`.as("fx_rate_text") })` — round-trip.test.ts holds both. Measured on
// drizzle-orm 0.45.3; re-measure on the 1.0 upgrade (RQB v2).
import { customType } from "drizzle-orm/pg-core";

const RATE_IN = /^\d{1,10}(\.\d{1,10})?$/;
// What Postgres prints for numeric(20,10); 'NaN' and 'Infinity' are numeric values a rate never is.
const RATE_OUT = /^-?\d+(\.\d+)?$/;

export class FxRateError extends RangeError {
  override name = "FxRateError";
}

/** A rate as written: an unsigned decimal string with ≤ 10 integer digits and ≤ 10 decimals. */
export function fxRateToDriver(value: unknown): string {
  if (typeof value !== "string" || !RATE_IN.test(value)) {
    throw new FxRateError(
      `fxRate: ${JSON.stringify(value)} is not a decimal string with at most 10 integer digits and 10 decimals (ADR 0003 D3)`,
    );
  }
  return value;
}

/** A rate as Postgres returns it: the decimal text at the column's scale, kept as a string. */
export function fxRateFromDriver(value: unknown): string {
  if (typeof value !== "string" || !RATE_OUT.test(value)) {
    throw new FxRateError(`fxRate: ${JSON.stringify(value)} is not a decimal rate`);
  }
  return value;
}

/** `fxRate("fx_rate")`: a `numeric(20,10)` column read and written as a decimal string. */
export const fxRate = customType<{ data: string; driverData: string }>({
  dataType: () => "numeric(20, 10)",
  fromDriver: (value) => fxRateFromDriver(value),
  toDriver: (value) => fxRateToDriver(value),
});
