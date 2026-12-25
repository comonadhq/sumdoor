import { expect, test } from "bun:test";

import { convert } from "../money";
import { pairRate } from "./index";

// Source: the ECB's publication of 2026-10-30, as packages/supabase/supabase/seed/lanes/c.sql holds it.
const PUBLISHED = {
  EUR: { rate: "1", exponent: 2 },
  GBP: { rate: "0.8338", exponent: 2 },
  JPY: { rate: "175.68", exponent: 0 },
  USD: { rate: "1.1172", exponent: 2 },
} as const;

type Code = keyof typeof PUBLISHED;

const CASES: readonly (readonly [number, Code, Code])[] = [
  [123_457, "JPY", "GBP"],
  [-123_457, "JPY", "GBP"],
  [10_050, "GBP", "JPY"],
  [-1999, "USD", "GBP"],
  [12_345, "USD", "JPY"],
  [9999, "JPY", "EUR"],
  [2500, "GBP", "EUR"],
  [2500, "EUR", "GBP"],
  [7500, "EUR", "GBP"],
  [-2500, "EUR", "GBP"],
  [-7500, "EUR", "GBP"],
  [1, "JPY", "GBP"],
  [987_654_321_098, "JPY", "GBP"],
  [0, "GBP", "JPY"],
];

const GOLDENS = `123457 JPY at 0.0047461293 is 58594 GBP
-123457 JPY at 0.0047461293 is -58594 GBP
10050 GBP at 210.6980091149 is 21175 JPY
-1999 USD at 0.7463301110 is -1492 GBP
12345 USD at 157.2502685285 is 19413 JPY
9999 JPY at 0.0056921676 is 5692 EUR
2500 GBP at 1.1993283761 is 2998 EUR
2500 EUR at 0.8338000000 is 2084 GBP
7500 EUR at 0.8338000000 is 6254 GBP
-2500 EUR at 0.8338000000 is -2084 GBP
-7500 EUR at 0.8338000000 is -6254 GBP
1 JPY at 0.0047461293 is 0 GBP
987654321098 JPY at 0.0047461293 is 468753511163 GBP
0 GBP at 210.6980091149 is 0 JPY`;

test("[control:B12-S4-ROUNDING] the rounding spec: a published rate and one half-even rounding give the goldens (ADR 0003 D4)", () => {
  const lines = CASES.map(([amountMinor, from, to]) => {
    const rate = pairRate({ baseRate: PUBLISHED[from].rate, quoteRate: PUBLISHED[to].rate });
    if (rate === null) throw new Error(`the publication holds no rate of ${from} in ${to}`);
    const converted = convert(amountMinor, rate, PUBLISHED[from].exponent, PUBLISHED[to].exponent);
    return `${amountMinor} ${from} at ${rate} is ${converted} ${to}`;
  });
  expect(lines.join("\n")).toBe(GOLDENS);
});
