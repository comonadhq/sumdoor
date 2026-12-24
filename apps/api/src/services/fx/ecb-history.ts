import { crc32, inflateRawSync } from "node:zlib";

import { isValidIsoCalendarDate } from "@sumdoor/jobs";
import type { Publication } from "@sumdoor/ledger/fx";

import { type FetchLike, publishedRate, requestSignal } from "./publication-rate";

// Source: https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/
export const ECB_HISTORY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip";
const ECB_HISTORY_FILE = "eurofxref-hist.csv";
const MAX_CSV_BYTES = 32 * 1024 * 1024;
const NOT_PUBLISHED = new Set(["", "N/A"]);

// Source: PKWARE APPNOTE.TXT §4.3 (the ZIP end record, central directory and local headers).
const END_RECORD = 0x06054b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD_BYTES = 22;
const DEFLATED = 8;

export type EcbHistory = {
  readonly publications: readonly Publication[];
  readonly firstDates: ReadonlyMap<string, string>;
  readonly unknownSeries: readonly string[];
};

function centralDirectoryOf(zip: Buffer): { readonly offset: number; readonly entries: number } {
  for (let at = zip.length - END_RECORD_BYTES; at >= 0; at -= 1) {
    if (zip.readUInt32LE(at) === END_RECORD) {
      return { offset: zip.readUInt32LE(at + 16), entries: zip.readUInt16LE(at + 10) };
    }
  }
  throw new Error("The ECB history file is not a ZIP archive");
}

export function csvFromZip(zip: Buffer): string {
  const directory = centralDirectoryOf(zip);
  let at = directory.offset;
  for (let entry = 0; entry < directory.entries; entry += 1) {
    if (zip.readUInt32LE(at) !== CENTRAL_HEADER) break;
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (name === ECB_HISTORY_FILE) {
      const local = zip.readUInt32LE(at + 42);
      if (zip.readUInt32LE(local) !== LOCAL_HEADER || zip.readUInt16LE(at + 10) !== DEFLATED) break;
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const csv = inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(at + 20)), {
        maxOutputLength: MAX_CSV_BYTES,
      });
      if (crc32(csv) !== zip.readUInt32LE(at + 16)) {
        throw new Error("The ECB history file does not match its checksum");
      }
      return csv.toString("utf8");
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`The ECB history archive holds no readable ${ECB_HISTORY_FILE}`);
}

/** Parses the ECB's history file into publications in date order, keeping only the currencies of `quotable`. */
export function parseEcbHistory(csv: string, quotable: ReadonlySet<string>): EcbHistory {
  const [header = "", ...lines] = csv.split(/\r?\n/).filter((line) => line.trim() !== "");
  const [dateTitle, ...columns] = header.split(",").map((title) => title.trim());
  if (dateTitle !== "Date" || lines.length === 0) {
    throw new Error("The ECB history file has no Date header or no publication");
  }
  const publications = lines
    .map((line): Publication => {
      const [date = "", ...cells] = line.split(",").map((cell) => cell.trim());
      if (!isValidIsoCalendarDate(date) || cells.length !== columns.length) {
        throw new Error(`The ECB history file has a malformed line at "${date}"`);
      }
      const rates = new Map<string, string>();
      for (const [index, quote] of columns.entries()) {
        const cell = cells[index] ?? "";
        if (quotable.has(quote) && !NOT_PUBLISHED.has(cell)) {
          rates.set(quote, publishedRate(cell, quote));
        }
      }
      return { date, rates };
    })
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (new Set(publications.map(({ date }) => date)).size !== publications.length) {
    throw new Error("The ECB history file repeats a publication date");
  }
  const firstDates = new Map<string, string>();
  for (const { date, rates } of publications) {
    for (const quote of rates.keys()) {
      if (!firstDates.has(quote)) firstDates.set(quote, date);
    }
  }
  return {
    publications,
    firstDates,
    unknownSeries: columns.filter((quote) => quote !== "" && !quotable.has(quote)),
  };
}

/** Downloads and parses the ECB's full history of euro reference rates (ADR 0012 D4). */
export async function readEcbHistory(deps: {
  readonly fetch: FetchLike;
  readonly signal: AbortSignal;
  readonly quotable: ReadonlySet<string>;
}): Promise<EcbHistory> {
  const response = await deps.fetch(ECB_HISTORY_URL, { signal: requestSignal(deps.signal) });
  if (!response.ok) {
    throw new Error(`ECB history request failed with status ${response.status}`);
  }
  return parseEcbHistory(csvFromZip(Buffer.from(await response.arrayBuffer())), deps.quotable);
}
