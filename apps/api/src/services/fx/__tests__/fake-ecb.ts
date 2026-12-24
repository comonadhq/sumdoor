import { crc32, deflateRawSync } from "node:zlib";

import { ECB_HISTORY_URL } from "../ecb-history";
import type { FetchLike } from "../publication-rate";

export type PublishedRates = Readonly<Record<string, Readonly<Record<string, string>>>>;

export function ecbCsv(published: PublishedRates): string {
  const quotes = [...new Set(Object.values(published).flatMap((rates) => Object.keys(rates)))];
  const lines = Object.entries(published)
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(
      ([date, rates]) => `${[date, ...quotes.map((quote) => rates[quote] ?? "N/A")].join(",")},`,
    );
  return `${[`Date,${quotes.join(",")},`, ...lines].join("\n")}\n`;
}

export function zipOf(name: string, text: string): Buffer {
  const content = Buffer.from(text);
  const packed = deflateRawSync(content);
  const nameBytes = Buffer.from(name);
  const sizes = Buffer.alloc(16);
  sizes.writeUInt32LE(crc32(content), 0);
  sizes.writeUInt32LE(packed.length, 4);
  sizes.writeUInt32LE(content.length, 8);
  sizes.writeUInt16LE(nameBytes.length, 12);
  const local = Buffer.alloc(14);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  const central = Buffer.alloc(16);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  const files = Buffer.concat([local, sizes, nameBytes, packed]);
  const directory = Buffer.concat([central, sizes, Buffer.alloc(14), nameBytes]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(files.length, 16);
  return Buffer.concat([files, directory, end]);
}

function frankfurterJson(published: PublishedRates, query: URLSearchParams): string {
  const to = query.get("date") ?? query.get("to") ?? "";
  const from = query.get("from") ?? to;
  const quotes = query.get("quotes")?.split(",");
  const dates = Object.keys(published).sort();
  const first = dates.filter((date) => date <= from).at(-1) ?? from;
  const entries = dates
    .filter((date) => date >= first && date <= to && from <= to)
    .flatMap((date) =>
      Object.entries(published[date] ?? {})
        .filter(([quote]) => quotes === undefined || quotes.includes(quote))
        .map(
          ([quote, rate]) => `{"date":"${date}","base":"EUR","quote":"${quote}","rate":${rate}}`,
        ),
    );
  return `[${entries.join(",")}]`;
}

export function fakeEcb(source: {
  readonly history: PublishedRates;
  readonly frankfurter: PublishedRates;
}): { readonly fetch: FetchLike; readonly queries: URLSearchParams[] } {
  const queries: URLSearchParams[] = [];
  return {
    queries,
    fetch: async (input) => {
      const url = String(input);
      if (url === ECB_HISTORY_URL) {
        return new Response(new Uint8Array(zipOf("eurofxref-hist.csv", ecbCsv(source.history))));
      }
      const query = new URL(url).searchParams;
      queries.push(query);
      return new Response(frankfurterJson(source.frankfurter, query));
    },
  };
}
