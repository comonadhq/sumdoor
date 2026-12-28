import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { normaliseDescriptor } from "../index";
import { monogram } from "../normalise";

test("[control:B18-NAMES] synthetic CSV keeps raw text, display spelling and matching keys", () => {
  const csv = readFileSync(new URL("../../goldens/descriptors.csv", import.meta.url), "utf8");
  const rows = csv.trim().split(/\r?\n/).slice(1);
  expect(rows).toHaveLength(30);
  for (const row of rows) {
    const [rawDescriptor, tidyDescriptor, normalized] = row.split(",");
    if (!rawDescriptor || !tidyDescriptor || !normalized) throw new Error(row);
    expect(normaliseDescriptor(rawDescriptor)).toEqual({
      rawDescriptor,
      tidyDescriptor,
      normalized,
    });
  }
});

test("space and case folding leave the original code points alone", () => {
  const rawDescriptor = " \tSQ  *Cafe\u0301\u00a0Vert\n#1234  ";
  expect(normaliseDescriptor(rawDescriptor)).toEqual({
    rawDescriptor,
    tidyDescriptor: "Café Vert",
    normalized: "cafe vert",
  });
});

for (const [label, raw] of [
  ["spaces", "A" + " ".repeat(20_000) + "!"],
  ["numbers", "A" + " 1234".repeat(10_000)],
  ["places", "A" + " london".repeat(10_000)],
  ["legal forms", "A" + " LTD".repeat(10_000)],
  ["branches", "A" + " #1".repeat(10_000)],
  ["references", "A" + " *1a2b3c4d".repeat(5_000)],
  ["processors", "SQ *".repeat(10_000) + "A"],
] as const) {
  test(`[control:B18-BOUNDS] repeated ${label} take less than 50 ms`, () => {
    const start = performance.now();
    const result = normaliseDescriptor(raw);
    expect(performance.now() - start).toBeLessThan(50);
    expect(result.rawDescriptor).toBe(raw);
  });
}

for (const market of ["US", "DE", "FR", "CA", "NL", "ES", "IT", "IE"]) {
  test(`[control:B18-MARKET] Amazon accepts the ${market} marketplace code`, () => {
    expect(normaliseDescriptor(`AMZN Mktp ${market}*1A2B3C4D5`).tidyDescriptor).toBe("Amazon");
  });
}

test("a marketplace keeps the seller name when present", () => {
  expect(normaliseDescriptor("AMZN Mktp US").tidyDescriptor).toBe("Amazon");
  expect(normaliseDescriptor("AMZN Mktp US *BAY BOOKS").tidyDescriptor).toBe("BAY BOOKS");
  expect(normaliseDescriptor("AMAZON MKTPLACE FR *BAY BOOKS").tidyDescriptor).toBe("BAY BOOKS");
  expect(normaliseDescriptor("AMZN Mktp BOOKS").tidyDescriptor).toBe("BOOKS");
});

test("[control:B18-TEXT] preserve format characters only in raw evidence", () => {
  for (const rawDescriptor of [
    "SQ *\u202EBLUE TIT",
    "\u202ESQ *BLUE TIT",
    "BLUE\u200BTIT",
    "BL\u00ADUE TIT",
    "\u2066BLUE\u2069 \u2067T\u2069\u2068IT\u2069",
  ]) {
    expect(normaliseDescriptor(rawDescriptor)).toEqual({
      rawDescriptor,
      tidyDescriptor: "BLUE TIT",
      normalized: "blue tit",
    });
  }
});

for (const [raw, expected] of [
  ["UBER *TRIP HELP.UBER.COM LONDON GB", "Uber"],
  ["UBER *TRIP LONDON GB", "Uber"],
  ["UBER *TRIP 123456", "Uber"],
  ["UBER *TRIP REF: 1A2B3C4D", "Uber"],
  ["UBER *EATS", "Uber Eats"],
  ["UBER *EATS LONDON GB", "Uber Eats"],
  ["UBER *EATS #1234", "Uber Eats"],
  ["UBER *TRIP CAFE", "TRIP CAFE"],
  ["UBER *EATSIDE", "EATSIDE"],
] as const) {
  test(`[control:B18-UBER] distinguish a service from a seller in ${raw}`, () => {
    expect(normaliseDescriptor(raw).tidyDescriptor).toBe(expected);
  });
}

for (const [raw, expected] of [
  ["Blue Tit, London", "Blue Tit"],
  ["Blue Tit Ltd, London", "Blue Tit"],
  ["The London", "The London"],
  ["SQ *BLUE TIT DALSTON LONDON GB", "BLUE TIT"],
  ["Bay Books Soho London GB", "Bay Books"],
  ["Bay Books Cafe London GB", "Bay Books Cafe"],
  ["Bay Books Dalston", "Bay Books Dalston"],
  ["Bay Books Dalston, Dublin IE", "Bay Books Dalston"],
] as const) {
  test(`[control:B18-PLACE] keep the Merchant name in ${raw}`, () => {
    expect(normaliseDescriptor(raw).tidyDescriptor).toBe(expected);
  });
}

for (const [name, expected] of [
  ["ßeta Alpha", "SA"],
  ["ﬃce Shop", "FS"],
  ["McDonald's", "M"],
  ["McDonald’s Cafe", "MC"],
  ["𐐨 Cafe", "𐐀C"],
] as const) {
  test(`[control:B18-INITIALS] take at most two initials from ${name}`, () => {
    expect(monogram(name)).toBe(expected);
    expect(Array.from(monogram(name)).length).toBeLessThanOrEqual(2);
  });
}
