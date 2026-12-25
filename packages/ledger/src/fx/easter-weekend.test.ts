import { describe, expect, test } from "bun:test";

import { convert } from "../money";
import { pairRate, type Publication, rateDaysToWrite } from "./index";

// Source: the ECB's publications of 2026-04-02 and 2026-04-07, as packages/supabase/supabase/seed/lanes/c.sql holds them.
const MAUNDY_THURSDAY: Publication = {
  date: "2026-04-02",
  rates: new Map([
    ["GBP", "0.87253"],
    ["JPY", "183.94"],
    ["USD", "1.1525"],
  ]),
};
const TUESDAY: Publication = {
  date: "2026-04-07",
  rates: new Map([
    ["GBP", "0.87258"],
    ["JPY", "184.73"],
    ["USD", "1.1557"],
  ]),
};

const daysOfTuesdaysRun = () =>
  rateDaysToWrite({
    publications: [MAUNDY_THURSDAY, TUESDAY],
    runDate: TUESDAY.date,
    startDates: new Map(["GBP", "JPY", "USD"].map((quote) => [quote, "2026-04-03"])),
  });

describe("[control:B12-S4-EASTER] the Easter weekend of 2026 (ADR 0012 D4)", () => {
  test("I10_missing_rate_blocks: the run of Easter Tuesday carries Thursday's rates over the four closed days", () => {
    expect(daysOfTuesdaysRun()).toEqual([
      { date: "2026-04-03", provider: "ecb-carry", rates: MAUNDY_THURSDAY.rates },
      { date: "2026-04-04", provider: "ecb-carry", rates: MAUNDY_THURSDAY.rates },
      { date: "2026-04-05", provider: "ecb-carry", rates: MAUNDY_THURSDAY.rates },
      { date: "2026-04-06", provider: "ecb-carry", rates: MAUNDY_THURSDAY.rates },
      { date: "2026-04-07", provider: "ecb", rates: TUESDAY.rates },
    ]);
  });

  test("I10_missing_rate_blocks: an amount spent on a closed day converts at Thursday's cross rate", () => {
    const converted = daysOfTuesdaysRun().map(({ date, rates }) => {
      const [baseRate, quoteRate] = [rates.get("JPY"), rates.get("GBP")];
      if (baseRate === undefined || quoteRate === undefined) return `${date} no rate`;
      const rate = pairRate({ baseRate, quoteRate });
      return rate === null ? `${date} no rate` : `${date} ${rate} ${convert(123_457, rate, 0, 2)}`;
    });
    expect(converted).toEqual([
      "2026-04-03 0.0047435577 58563",
      "2026-04-04 0.0047435577 58563",
      "2026-04-05 0.0047435577 58563",
      "2026-04-06 0.0047435577 58563",
      "2026-04-07 0.0047235425 58315",
    ]);
  });
});
