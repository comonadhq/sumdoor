import { describe, expect, spyOn, test } from "bun:test";

import { csvFromZip, parseEcbHistory, readEcbHistory } from "../ecb-history";
import { createFrankfurterClient } from "../frankfurter";
import { type FetchLike, quotableCurrencies } from "../publication-rate";
import { zipOf } from "./fake-ecb";

const quotable = quotableCurrencies(["EUR", "XXX", "GBP", "IDR", "USD"]);
const signal = new AbortController().signal;

function clientOver(body: string) {
  return createFrankfurterClient({ fetch: async () => new Response(body), signal, quotable });
}

function entry(date: string, quote: string, rate: string, base = "EUR"): string {
  return `{"date":"${date}","base":"${base}","quote":"${quote}","rate":${rate}}`;
}

describe("the Frankfurter v2 client (ADR 0003 D3)", () => {
  test("keeps each digit of a JSON rate and leaves out EUR and the codes it does not know", async () => {
    const body = [
      entry("2026-10-30", "EUR", "1.0"),
      entry("2026-10-30", "GBP", "12345678.1234567891"),
      entry("2026-10-30", "HRK", "7.5345"),
      entry("2026-10-30", "USD", "1.25e-5"),
    ].join(",");
    expect(await clientOver(`[${body}]`).latest("2026-10-31")).toEqual({
      date: "2026-10-30",
      rates: new Map([
        ["GBP", "12345678.1234567891"],
        ["USD", "0.0000125"],
      ]),
    });
  });

  test("takes the newest publication and leaves out the older rate of a stopped currency", async () => {
    const body = [
      entry("2026-10-28", "IDR", "19000.5"),
      entry("2026-10-30", "GBP", "0.8338"),
      entry("2026-10-29", "USD", "1.113"),
    ].join(",");
    expect(await clientOver(`[${body}]`).latest("2026-10-31")).toEqual({
      date: "2026-10-30",
      rates: new Map([["GBP", "0.8338"]]),
    });
  });

  test("leaves out of a range the publications before its first date", async () => {
    const body = [
      entry("2026-10-28", "IDR", "19000.5"),
      entry("2026-10-29", "GBP", "0.83578"),
      entry("2026-10-30", "GBP", "0.8338"),
    ].join(",");
    const range = { from: "2026-10-29", to: "2026-10-30" };
    expect(await clientOver(`[${body}]`).between(range)).toEqual([
      { date: "2026-10-29", rates: new Map([["GBP", "0.83578"]]) },
      { date: "2026-10-30", rates: new Map([["GBP", "0.8338"]]) },
    ]);
  });

  test.each([
    ["no publication", "[]", /no EUR rates/],
    [
      "a publication after the date asked",
      `[${entry("2026-11-02", "GBP", "0.8")}]`,
      /after the date asked/,
    ],
    ["a base other than EUR", `[${entry("2026-10-30", "GBP", "0.8", "USD")}]`, /EUR/],
    [
      "a date that is no calendar date",
      `[${entry("2026-02-30", "GBP", "0.8")}]`,
      /Invalid ISO calendar date/,
    ],
    [
      "a rate with eleven decimals",
      `[${entry("2026-10-30", "GBP", "0.12345678901")}]`,
      /Invalid FX rate precision or range for GBP/,
    ],
    ["a rate of zero", `[${entry("2026-10-30", "GBP", "0.0")}]`, /Invalid FX rate for GBP/],
    [
      "a negative rate",
      `[${entry("2026-10-30", "GBP", "-0.8")}]`,
      /Invalid FX rate precision or range for GBP/,
    ],
  ])("refuses an answer with %s", async (_name, body, message) => {
    await expect(clientOver(body).latest("2026-10-31")).rejects.toThrow(message);
  });
});

describe("the limit of each request", () => {
  const range = { from: "2026-10-29", to: "2026-10-30" };
  const unanswered: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });

  test.each([
    [
      "the ECB history",
      (caller: AbortSignal) => readEcbHistory({ fetch: unanswered, signal: caller, quotable }),
    ],
    [
      "Frankfurter's latest publication",
      (caller: AbortSignal) =>
        createFrankfurterClient({ fetch: unanswered, signal: caller, quotable }).latest(range.to),
    ],
    [
      "a range of Frankfurter",
      (caller: AbortSignal) =>
        createFrankfurterClient({ fetch: unanswered, signal: caller, quotable }).between(range),
    ],
  ])("ends %s after 60 s, or when the run stops", async (_name, request) => {
    const limit = new AbortController();
    const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    try {
      const timedOut = request(signal);
      limit.abort(new Error("no answer in time"));
      await expect(timedOut).rejects.toThrow("no answer in time");
      expect(timeout.mock.calls).toEqual([[60_000]]);

      timeout.mockReturnValue(new AbortController().signal);
      const run = new AbortController();
      const stopped = request(run.signal);
      run.abort(new Error("the run stopped"));
      await expect(stopped).rejects.toThrow("the run stopped");
    } finally {
      timeout.mockRestore();
    }
  });
});

describe("the ECB history reader (ADR 0012 D4)", () => {
  const CSV = [
    "Date,USD,BGN,GBP,",
    "2026-10-30,1.1172,N/A,0.8338,",
    "2026-10-29,N/A,1.9558,0.83578,",
    "",
  ].join("\r\n");

  test("reads the zipped file into publications in date order, with each first date and the unknown series", async () => {
    const history = await readEcbHistory({
      fetch: async () => new Response(new Uint8Array(zipOf("eurofxref-hist.csv", CSV))),
      signal,
      quotable,
    });
    expect(history).toEqual({
      publications: [
        { date: "2026-10-29", rates: new Map([["GBP", "0.83578"]]) },
        {
          date: "2026-10-30",
          rates: new Map([
            ["USD", "1.1172"],
            ["GBP", "0.8338"],
          ]),
        },
      ],
      firstDates: new Map([
        ["GBP", "2026-10-29"],
        ["USD", "2026-10-30"],
      ]),
      unknownSeries: ["BGN"],
    });
  });

  test("refuses an archive that is cut, altered or without the file", () => {
    const zip = zipOf("eurofxref-hist.csv", CSV);
    expect(csvFromZip(zip)).toBe(CSV);
    expect(() => csvFromZip(zip.subarray(0, -22))).toThrow(/not a ZIP archive/);
    const altered = Buffer.from(zip);
    altered.writeUInt32LE(1, altered.indexOf("PK\u0001\u0002") + 16);
    expect(() => csvFromZip(altered)).toThrow(/checksum/);
    expect(() => csvFromZip(zipOf("other.csv", CSV))).toThrow(/no readable eurofxref-hist\.csv/);
  });

  test.each([
    ["no Date header", "Day,USD\n2026-10-30,1.1", /no Date header/],
    ["no publication", "Date,USD\n", /no publication/],
    ["a short line", "Date,USD,GBP\n2026-10-30,1.1", /malformed line at "2026-10-30"/],
    ["a repeated date", "Date,USD\n2026-10-30,1.1\n2026-10-30,1.2", /repeats a publication date/],
    ["a rate that is no number", "Date,USD\n2026-10-30,abc", /Invalid FX rate for USD/],
  ])("refuses a file with %s", (_name, csv, message) => {
    expect(() => parseEcbHistory(csv, quotable)).toThrow(message);
  });
});
