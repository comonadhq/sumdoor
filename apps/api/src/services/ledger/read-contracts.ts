import { type AccountFigure, listAccountFigures } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import type { DatedRate } from "@sumdoor/ledger/fx";

import { lookupRate } from "../fx/rate-read";
import { NO_CURRENCY } from "./accounts";

export {
  countAccounts as accountCount,
  type LinkCandidate,
  listLinkCandidates as linkCandidates,
} from "@sumdoor/db/queries/accounts";

const RATE_INTO_ITSELF = "1.0000000000";

export type NetWorthPart = AccountFigure & { readonly rate: DatedRate | null };

async function ratesInto(
  db: Db,
  baseCurrency: string,
  codes: ReadonlySet<string>,
  date: string,
): Promise<ReadonlyMap<string, DatedRate | null>> {
  if (baseCurrency === NO_CURRENCY) return new Map();
  const rates = new Map<string, DatedRate | null>([
    [baseCurrency, { rate: RATE_INTO_ITSELF, rateDate: date }],
    [NO_CURRENCY, null],
  ]);
  for (const base of codes) {
    if (!rates.has(base)) {
      rates.set(base, await lookupRate(db, { base, quote: baseCurrency, date }));
    }
  }
  return rates;
}

/**
 * Lists every Account of the Space, disabled ones included, with its current balance.
 * The rate takes its currency into the Base currency on or before `date`. A missing rate gives null (I10).
 */
export async function netWorthParts(
  db: Db,
  spaceId: string,
  { baseCurrency, date }: { readonly baseCurrency: string; readonly date: string },
): Promise<readonly NetWorthPart[]> {
  const figures = await listAccountFigures(db, spaceId);
  const codes = new Set(figures.map(({ currency }) => currency));
  const rates = await ratesInto(db, baseCurrency, codes, date);
  return figures.map((figure) => ({ ...figure, rate: rates.get(figure.currency) ?? null }));
}
