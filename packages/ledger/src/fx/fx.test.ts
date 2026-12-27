import { describe, expect, test } from "bun:test";

import { nextDay, pairRate, type Publication, rateDaysToWrite } from "./index";

type Rates = Readonly<Record<string, string>>;

function publications(byDate: Readonly<Record<string, Rates>>): readonly Publication[] {
  return Object.entries(byDate).map(([date, rates]) => ({
    date,
    rates: new Map(Object.entries(rates)),
  }));
}

function written(
  byDate: Readonly<Record<string, Rates>>,
  runDate: string,
  startDates: Rates,
): readonly string[] {
  return rateDaysToWrite({
    publications: publications(byDate),
    runDate,
    startDates: new Map(Object.entries(startDates)),
  }).map(
    ({ date, provider, rates }) =>
      `${date} ${provider} ${[...rates].map(([quote, rate]) => `${quote}=${rate}`).join(" ")}`,
  );
}

const EASTER = {
  "2026-04-01": { GBP: "0.87113", ISK: "144" },
  "2026-04-02": { GBP: "0.87253", ISK: "144.4" },
  "2026-04-07": { GBP: "0.87258", ISK: "143.8" },
};
const FROM_THURSDAY = { GBP: "2026-04-02" };

describe("rateDaysToWrite (ADR 0012 D4)", () => {
  test.each([
    [
      "a Saturday run",
      "2026-10-31",
      ["2026-10-30 ecb GBP=0.8338", "2026-10-31 ecb-carry GBP=0.8338"],
    ],
    [
      "a Sunday run",
      "2026-11-01",
      [
        "2026-10-30 ecb GBP=0.8338",
        "2026-10-31 ecb-carry GBP=0.8338",
        "2026-11-01 ecb-carry GBP=0.8338",
      ],
    ],
    [
      "a Monday run before the ECB publishes",
      "2026-11-02",
      [
        "2026-10-30 ecb GBP=0.8338",
        "2026-10-31 ecb-carry GBP=0.8338",
        "2026-11-01 ecb-carry GBP=0.8338",
      ],
    ],
  ])(
    "I10_missing_rate_blocks: %s carries only the weekend days up to its own date",
    (_run, runDate, days) => {
      expect(written({ "2026-10-30": { GBP: "0.8338" } }, runDate, { GBP: "2026-10-30" })).toEqual(
        days,
      );
    },
  );

  test("I10_missing_rate_blocks: a weekend whose Friday has no publication waits for the next one", () => {
    const { "2026-04-07": _tuesday, ...beforeEaster } = EASTER;
    expect(written(beforeEaster, "2026-04-06", FROM_THURSDAY)).toEqual([
      "2026-04-02 ecb GBP=0.87253",
    ]);
    expect(written(EASTER, "2026-04-07", FROM_THURSDAY)).toEqual([
      "2026-04-02 ecb GBP=0.87253",
      "2026-04-03 ecb-carry GBP=0.87253",
      "2026-04-04 ecb-carry GBP=0.87253",
      "2026-04-05 ecb-carry GBP=0.87253",
      "2026-04-06 ecb-carry GBP=0.87253",
      "2026-04-07 ecb GBP=0.87258",
    ]);
  });

  test("I10_missing_rate_blocks: a currency that a publication leaves out has no row until it returns", () => {
    const leftOut = {
      "2026-10-29": { GBP: "0.83578", ISK: "135.8" },
      "2026-10-30": { GBP: "0.8338" },
      "2026-11-02": { GBP: "0.8358", ISK: "136.2" },
    };
    expect(written(leftOut, "2026-11-02", { ISK: "2026-10-29" })).toEqual([
      "2026-10-29 ecb ISK=135.8",
      "2026-11-02 ecb ISK=136.2",
    ]);
  });

  test("I10_missing_rate_blocks: each currency takes the days from its own start date, and no publication after the run", () => {
    expect(
      written(EASTER, "2026-04-02", { ISK: "2026-04-02", GBP: "2026-04-01", USD: "2026-04-01" }),
    ).toEqual(["2026-04-01 ecb GBP=0.87113", "2026-04-02 ecb GBP=0.87253 ISK=144.4"]);
  });

  test("[control:B12-S1-CARRY] I10_missing_rate_blocks: runs on each day of a range write what one run at its end writes", () => {
    const start = { GBP: "2026-04-01", ISK: "2026-04-01" };
    const daily: string[] = [];
    let nextStart = "2026-04-01";
    for (let runDate = "2026-04-01"; runDate <= "2026-04-07"; runDate = nextDay(runDate)) {
      const days = written(EASTER, runDate, { GBP: nextStart, ISK: nextStart });
      daily.push(...days);
      const last = days.at(-1);
      if (last !== undefined) nextStart = nextDay(last.slice(0, 10));
    }
    expect(daily).toEqual([...written(EASTER, "2026-04-07", start)]);
    expect(daily).toHaveLength(7);
  });
});

describe("nextDay", () => {
  test.each([
    ["2026-12-31", "2027-01-01"],
    ["2024-02-28", "2024-02-29"],
    ["2026-02-28", "2026-03-01"],
    ["2100-02-28", "2100-03-01"],
    ["2000-02-29", "2000-03-01"],
  ])("the day after %s is %s", (day, next) => {
    expect(nextDay(day)).toBe(next);
  });

  test("agrees with the platform calendar on each day from 1999 to 2036", () => {
    const start = Date.UTC(1999, 0, 1);
    const isoAt = (offset: number) =>
      new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
    const wrong = Array.from({ length: 13_880 }, (_, offset) => offset).filter(
      (offset) => nextDay(isoAt(offset)) !== isoAt(offset + 1),
    );
    expect(wrong).toEqual([]);
    expect(isoAt(13_880)).toBe("2037-01-01");
  });
});

describe("pairRate (ADR 0003 D3, DS-176)", () => {
  test.each([
    ["a stored pair keeps its rate", "1.0000000000", "0.8338000000", "0.8338000000"],
    ["an inverse", "0.8338000000", "1.0000000000", "1.1993283761"],
    ["a cross pair", "175.6800000000", "0.8338000000", "0.0047461293"],
    ["a quotient that rounds to 0 is none", "8.0000000000", "0.0000000004", null],
    ["a tie rounds up to an even digit", "8.0000000000", "0.0000000012", "0.0000000002"],
    [
      "a tie above one rounds down to an even digit",
      "2.0000000000",
      "3.0000000001",
      "1.5000000000",
    ],
    ["a tie above one rounds up to an even digit", "2.0000000000", "3.0000000003", "1.5000000002"],
    ["the largest rate", "1.0000000000", "9999999999.9999999999", "9999999999.9999999999"],
  ])("%s", (_name, baseRate, quoteRate, rate) => {
    expect(pairRate({ baseRate, quoteRate })).toBe(rate);
  });

  test("I10_missing_rate_blocks: a rate above the range of numeric(20,10) is none", () => {
    expect(pairRate({ baseRate: "0.5", quoteRate: "9999999999.9999999999" })).toBeNull();
  });

  test.each(["0", "-1", "1e3", "1.12345678901", "", "12345678901"])(
    "refuses the malformed rate %p on either side",
    (malformed) => {
      expect(() => pairRate({ baseRate: malformed, quoteRate: "1" })).toThrow(RangeError);
      expect(() => pairRate({ baseRate: "1", quoteRate: malformed })).toThrow(RangeError);
    },
  );
});
