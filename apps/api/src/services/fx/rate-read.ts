import type { Db } from "@sumdoor/db/queries/db";
import { fxRatesOn } from "@sumdoor/db/queries/fx_rates";
import { pairRate } from "@sumdoor/ledger/fx";

export type DatedRate = { readonly rate: string; readonly rateDate: string };

/** Gives the units of `quote` that one unit of `base` buys, and the date of that rate. A missing rate gives null (I10). */
export async function lookupRate(
  db: Db,
  pair: { readonly base: string; readonly quote: string; readonly date: string },
): Promise<DatedRate | null> {
  const rates = await fxRatesOn(db, pair);
  if (rates === null) return null;
  const rate = pairRate(rates);
  return rate === null ? null : { rate, rateDate: rates.rateDate };
}
