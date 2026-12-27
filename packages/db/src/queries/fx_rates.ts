import { sql } from "drizzle-orm";

import { fxRateFromDriver } from "../types";
import type { Db } from "./db";

export type FxRatesOn = {
  readonly rateDate: string;
  readonly baseRate: string;
  readonly quoteRate: string;
};

/**
 * Reads the EUR rates of two currencies on the latest date on or before `date` that holds any rate,
 * or null where a rate is missing (I10, ADR 0003 D3).
 */
export async function fxRatesOn(
  db: Db,
  pair: { readonly base: string; readonly quote: string; readonly date: string },
): Promise<FxRatesOn | null> {
  const [row] = await db.execute(sql`
    select rate_date::text as rate_date, base_rate::text as base_rate, quote_rate::text as quote_rate
    from util.fx_rates_on(${pair.date}::date, ${pair.base}::bpchar, ${pair.quote}::bpchar)`);
  if (row === undefined) return null;
  return {
    rateDate: String(row.rate_date),
    baseRate: fxRateFromDriver(row.base_rate),
    quoteRate: fxRateFromDriver(row.quote_rate),
  };
}
