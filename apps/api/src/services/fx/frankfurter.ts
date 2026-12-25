import { isValidIsoCalendarDate } from "@sumdoor/jobs";
import type { Publication } from "@sumdoor/ledger/fx";
import { z } from "zod";

import { type FetchLike, FX_BASE_CURRENCY, publishedRate, requestSignal } from "./publication-rate";

// Source: https://api.frankfurter.dev/v2 (rates of the ECB, no key); docs/DEPLOYMENT.md §1.
export const FRANKFURTER_V2_RATES_URL = "https://api.frankfurter.dev/v2/rates";

const isoDate = z.string().refine(isValidIsoCalendarDate, "Invalid ISO calendar date");

const frankfurterEntries = z.array(
  z.object({
    date: isoDate,
    base: z.literal(FX_BASE_CURRENCY),
    quote: z.string(),
    rate: z.string(),
  }),
);

export type FrankfurterClient = {
  readonly latest: (date: string) => Promise<Publication>;
  readonly between: (range: {
    readonly from: string;
    readonly to: string;
    readonly quotes?: readonly string[];
  }) => Promise<readonly Publication[]>;
};

function quoteRateNumbers(rawJson: string): string {
  return rawJson.replace(/("rate"\s*:\s*)(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, '$1"$2"');
}

/** Reads the ECB's publications through Frankfurter v2, keeping only the currencies of `quotable`. */
export function createFrankfurterClient(deps: {
  readonly fetch: FetchLike;
  readonly signal: AbortSignal;
  readonly quotable: ReadonlySet<string>;
}): FrankfurterClient {
  async function read(params: Readonly<Record<string, string>>): Promise<readonly Publication[]> {
    const query = new URLSearchParams({ base: FX_BASE_CURRENCY, providers: "ecb", ...params });
    const response = await deps.fetch(`${FRANKFURTER_V2_RATES_URL}?${query}`, {
      signal: requestSignal(deps.signal),
    });
    if (!response.ok) {
      throw new Error(`Frankfurter v2 request failed with status ${response.status}`);
    }
    const json: unknown = JSON.parse(quoteRateNumbers(await response.text()));
    const byDate = new Map<string, Map<string, string>>();
    for (const entry of frankfurterEntries.parse(json)) {
      const rates = byDate.get(entry.date) ?? new Map<string, string>();
      byDate.set(entry.date, rates);
      if (deps.quotable.has(entry.quote)) {
        rates.set(entry.quote, publishedRate(entry.rate, entry.quote));
      }
    }
    return [...byDate].map(([date, rates]) => ({ date, rates }));
  }

  return {
    latest: async (date) => {
      const [newest] = [...(await read({ date }))].sort((a, b) => (a.date < b.date ? 1 : -1));
      if (newest === undefined) {
        throw new Error("Frankfurter v2 response contained no EUR rates");
      }
      if (newest.date > date) {
        throw new Error("Frankfurter v2 answered a publication after the date asked");
      }
      return newest;
    },
    between: async ({ from, to, quotes }) => {
      const publications = await read({
        from,
        to,
        ...(quotes === undefined ? {} : { quotes: quotes.join(",") }),
      });
      return publications.filter((publication) => publication.date >= from);
    },
  };
}
