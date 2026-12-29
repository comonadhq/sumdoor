import { expect, test } from "bun:test";

import { type MatchFacts, rankMatches, scoreMatch } from "./index";
import { classifyMatch } from "./score";

const receipt = {
  type: "receipt",
  document: { name: "Écho Pixel Ltd.", date: "2026-07-01", amountMinor: 10000, currency: "EUR" },
  transaction: {
    id: "a",
    name: "Echo Pixel",
    date: "2026-07-01",
    amountMinor: -10000,
    currency: "EUR",
  },
} as const satisfies MatchFacts;

test("[control:INBOX-SCORE] a signed exact match carries the four signals and stays a proposal", () => {
  expect(scoreMatch(receipt)).toMatchObject({
    id: "a",
    nameScore: 1000,
    amountScore: 1000,
    dateScore: 990,
    currencyScore: 1000,
    confidence: 998,
    matchType: "high_confidence",
    evidence: {
      normalisedNamePair: ["echo pixel", "echo pixel"],
      suggestedFloor: 600,
      thresholdVersion: 1,
      missingRate: false,
      lastDecisionId: null,
    },
  });
});

test.each([
  ["ElevenLabs", "Eleven Labs", false, 1000],
  ["ECHO Pixel Co. Ltd.", "écho-Pixel GmbH", false, 1000],
  ["Quartz Kite", "Card Quartz Kite Terminal", false, 850],
  ["Card Quartz Kite", "Quartz Kite", false, 850],
  ["Orbit Forge", "Orbi Tools", false, 650],
  ["Orb Tools", "Orbit Forge", false, 0],
  ["Art", "Cart", false, 0],
  ["LLC", "Ltd", false, 0],
  [null, "Plume", false, 0],
  ["Plume", "PB Outlet", false, 0],
  ["Plume", "PB Outlet", true, 950],
  ["Plume", "Plume", true, 1000],
] as const)(
  "[control:INBOX-NAME] %s and %s with alias %s",
  (left, right, activeAlias, expected) => {
    expect(
      scoreMatch({
        ...receipt,
        document: { ...receipt.document, name: left },
        transaction: { ...receipt.transaction, name: right, activeAlias },
      }).nameScore,
    ).toBe(expected);
  },
);

function amount(total: number | null, paid: number | null) {
  return scoreMatch({
    ...receipt,
    document: { ...receipt.document, amountMinor: total },
    transaction: { ...receipt.transaction, amountMinor: paid },
  }).amountScore;
}

test.each([
  [10000, 1000],
  [10001, 980],
  [10100, 980],
  [10101, 950],
  [10200, 950],
  [10201, 850],
  [10500, 880],
  [10501, 600],
  [10999, 600],
  [11000, 880],
  [11001, 300],
  [11999, 300],
  [12000, 880],
  [12001, 0],
  [9500, 850],
  [9499, 600],
  [9000, 600],
  [8999, 300],
  [8000, 300],
  [7999, 0],
] as const)(
  "[control:INBOX-AMOUNT] compare %i minor units with the document total",
  (paid, expected) => {
    expect(amount(10000, -paid)).toBe(expected);
  },
);

test.each([
  [10500, 850, 600],
  [10700, 600, 600],
  [11000, 600, 300],
  [11900, 300, 300],
  [12000, 300, 0],
  [12100, 0, 0],
  [12300, 0, 0],
] as const)("VAT at gross %i works in either direction", (gross, below, above) => {
  expect(amount(10000, gross)).toBe(880);
  expect(amount(-gross, 10000)).toBe(880);
  expect(amount(10000, gross - 1)).toBe(below);
  expect(amount(10000, gross + 1)).toBe(above);
});

test("magnitudes stay exact at the safe integer boundary and missing totals are distinct", () => {
  expect(amount(8900000000000000, 8989000000000000)).toBe(980);
  expect(amount(8900000000000000, 8989000000000001)).toBe(950);
  expect(() => amount(9007199254740992, 10000)).toThrow(RangeError);
  expect(amount(0, 0)).toBe(1000);
  expect(amount(0, 1)).toBe(0);
  expect(amount(null, null)).toBe(0);
});

function foreign(total: number, paid: number, exponent = 2): MatchFacts {
  return {
    ...receipt,
    document: { ...receipt.document, base: { currency: "GBP", exponent, amountMinor: total } },
    transaction: {
      ...receipt.transaction,
      currency: "USD",
      base: { currency: "GBP", exponent, amountMinor: -paid },
    },
  };
}

const invalidAmounts = [NaN, Infinity, -Infinity, 100.5, Number.MAX_SAFE_INTEGER + 1];

for (const side of ["document", "transaction"] as const) {
  const pair = foreign(10000, 10000);
  for (const [basis, facts] of [
    ["base", pair],
    ["missing_rate", { ...pair, transaction: { ...pair.transaction, base: null } }],
    ["missing_amount", { ...pair, [side]: { ...pair[side], currency: null } }],
    ["invalid currency", { ...pair, [side]: { ...pair[side], currency: " " } }],
  ] as const) {
    test.each(invalidAmounts)(`${basis} rejects ${side} minor units of %p`, (amountMinor) => {
      expect(() => scoreMatch({ ...facts, [side]: { ...facts[side], amountMinor } })).toThrow(
        RangeError,
      );
    });
  }
}

test("a missing total cannot hide invalid minor units on the other side", () => {
  expect(() => amount(null, NaN)).toThrow(RangeError);
  expect(() => amount(Infinity, null)).toThrow(RangeError);
});

test("evidence rejects invalid minor units in an unused snapshot", () => {
  const base = { currency: "", exponent: 2, amountMinor: 100.5 };
  expect(() => scoreMatch({ ...receipt, document: { ...receipt.document, base } })).toThrow(
    RangeError,
  );
});

const invalidExponents = [-1, 19, 1.5, NaN, Infinity, -Infinity];

test.each(invalidExponents)(
  "reject exponent %p on both snapshots even without a currency",
  (exponent) => {
    const pair = foreign(10000, 10000, exponent);
    expect(() => scoreMatch(pair)).toThrow(new RangeError("Invalid currency exponent"));
    expect(() => scoreMatch({ ...pair, document: { ...pair.document, currency: null } })).toThrow(
      new RangeError("Invalid currency exponent"),
    );
  },
);

for (const side of ["document", "transaction"] as const) {
  const other = side === "document" ? "transaction" : "document";
  const pair = foreign(10000, 10000);
  const base = { currency: "GBP", amountMinor: 10000 };
  for (const [scenario, facts, snapshot] of [
    ["native amounts", receipt, base],
    ["valid opposite snapshot", pair, base],
    ["absent opposite snapshot", { ...pair, [other]: { ...pair[other], base: null } }, base],
    ["different base currencies", pair, { ...base, currency: "JPY" }],
    ["blank base currency", pair, { ...base, currency: " " }],
    ["missing currency", { ...pair, [side]: { ...pair[side], currency: null } }, base],
    ["missing amount", { ...pair, [side]: { ...pair[side], amountMinor: null } }, base],
    ["missing base amount", pair, { ...base, amountMinor: null }],
  ] as const) {
    test.each(invalidExponents)(`reject ${side} exponent %p (${scenario})`, (exponent) => {
      const input = { ...facts[side], base: { ...snapshot, exponent } };
      expect(() => scoreMatch({ ...facts, [side]: input })).toThrow(
        new RangeError("Invalid currency exponent"),
      );
    });
  }
}

test.each([
  [99999, 100999, 950],
  [99999, 100998, 980],
  [100000, 100000, 1000],
  [100000, 100500, 980],
  [100000, 100501, 950],
  [100000, 101000, 950],
  [100000, 101001, 850],
  [100000, 102500, 850],
  [100000, 102501, 600],
  [100000, 105000, 600],
  [100000, 105001, 300],
  [100000, 110000, 300],
  [100000, 110001, 0],
  [10000, 12000, 300],
] as const)("[control:INBOX-FX] compare %i with %i in a common base", (total, paid, expected) => {
  expect(scoreMatch(foreign(total, paid))).toMatchObject({
    amountScore: expected,
    currencyScore: 700,
    evidence: { missingRate: false },
  });
});

test("the large sum cutoff follows the currency exponent", () => {
  expect(scoreMatch(foreign(1000, 1010, 0)).amountScore).toBe(950);
  expect(scoreMatch(foreign(1000, 1010, 3)).amountScore).toBe(980);
  expect(scoreMatch(foreign(1000, 1010, 18)).amountScore).toBe(980);
});

test("[control:INBOX-MISSING] missing or incompatible snapshots withhold the proposal even above the floor", () => {
  const pair = foreign(10000, 10000);
  for (const base of [
    undefined,
    null,
    { currency: "GBP", exponent: 2, amountMinor: null },
    { currency: "JPY", exponent: 2, amountMinor: 10000 },
    { currency: "GBP", exponent: 0, amountMinor: 10000 },
  ]) {
    const result = scoreMatch({
      ...pair,
      transaction: { ...pair.transaction, knownMerchant: true, base },
    });
    expect(result).toMatchObject({
      amountScore: 0,
      currencyScore: 300,
      confidence: 604,
      matchType: null,
      evidence: { missingRate: true, amountBasis: "missing_rate" },
    });
  }
});

test.each(["", "   ", "EU", "E1R", "EURO"])(
  "invalid native currency '%s' supplies no currency match",
  (currency) => {
    expect(
      scoreMatch({
        ...receipt,
        document: { ...receipt.document, currency },
        transaction: { ...receipt.transaction, currency },
      }),
    ).toMatchObject({
      currencyScore: 300,
      amountScore: 0,
      matchType: null,
      evidence: {
        amountBasis: "missing_amount",
        document: { currency: null },
        transaction: { currency: null },
      },
    });
  },
);

test.each(["", "   ", "GB1"])("invalid base currency '%s' cannot supply a rate", (currency) => {
  const base = { currency, exponent: 2, amountMinor: 10000 };
  expect(
    scoreMatch({
      ...receipt,
      document: { ...receipt.document, base },
      transaction: { ...receipt.transaction, currency: "USD", base },
    }),
  ).toMatchObject({
    currencyScore: 300,
    amountScore: 0,
    matchType: null,
    evidence: {
      amountBasis: "missing_rate",
      missingRate: true,
      document: { base: { currency: null } },
      transaction: { base: { currency: null } },
    },
  });
});

test.each([
  ["eur", "EUR"],
  ["EUR", " eur "],
] as const)("native codes '%s' and '%s' agree in scoring and evidence", (left, right) => {
  expect(
    scoreMatch({
      ...receipt,
      document: { ...receipt.document, currency: left },
      transaction: { ...receipt.transaction, currency: right, knownMerchant: true },
    }),
  ).toMatchObject({
    currencyScore: 1000,
    confidence: 998,
    evidence: {
      amountBasis: "native",
      document: { currency: "EUR" },
      transaction: { currency: "EUR" },
    },
  });
});

test("a common base accepts mixed case and surrounding spaces", () => {
  const pair = foreign(10000, 10000);
  const base = { currency: " gbP ", exponent: 2, amountMinor: -10000 };
  expect(scoreMatch({ ...pair, transaction: { ...pair.transaction, base } })).toMatchObject({
    currencyScore: 700,
    amountScore: 1000,
    evidence: { amountBasis: "base", transaction: { base: { currency: "GBP" } } },
  });
});

test.each([
  [null, "EUR"],
  ["EUR", null],
  [" ", "EUR"],
] as const)("a known Merchant uses ordinary weights for %s and %s", (left, right) => {
  expect(
    scoreMatch({
      ...receipt,
      document: { ...receipt.document, currency: left },
      transaction: { ...receipt.transaction, currency: right, knownMerchant: true },
    }),
  ).toMatchObject({
    currencyScore: 300,
    confidence: 439,
    matchType: null,
    evidence: { amountBasis: "missing_amount" },
  });
});

test.each([
  ["2026-07-01", 990],
  ["2026-06-28", 990],
  ["2026-06-24", 990],
  ["2026-06-23", 950],
  ["2026-06-18", 950],
  ["2026-06-17", 900],
  ["2026-05-26", 900],
  ["2026-05-25", 800],
  ["2026-04-26", 800],
  ["2026-04-25", 700],
  ["2026-03-27", 700],
  ["2026-03-26", 100],
  ["2026-07-02", 850],
  ["2026-07-11", 850],
  ["2026-07-12", 100],
  [null, 100],
] as const)("[control:INBOX-RECEIPT] payment on %s against 1 July", (date, expected) => {
  expect(scoreMatch({ ...receipt, transaction: { ...receipt.transaction, date } }).dateScore).toBe(
    expected,
  );
});

test.each([
  ["2026-04-02", -90, 850, 962, "high_confidence"],
  ["2026-04-01", -91, 100, 507, null],
  ["2020-01-01", -2373, 100, 507, null],
] as const)(
  "invoice advance on %s uses the 90-day boundary for the stale factor",
  (date, days, dateScore, confidence, matchType) => {
    expect(
      scoreMatch({ ...receipt, type: "invoice", transaction: { ...receipt.transaction, date } }),
    ).toMatchObject({ dateScore, confidence, matchType, evidence: { days } });
  },
);

test.each([
  ["2026-06-30", 850],
  ["2026-07-01", 990],
  ["2026-07-11", 990],
  ["2026-07-12", 950],
  ["2026-07-19", 950],
  ["2026-07-20", 900],
  ["2026-08-03", 900],
  ["2026-08-04", 800],
  ["2026-09-02", 800],
  ["2026-09-03", 700],
  ["2026-10-02", 700],
  ["2026-10-03", 100],
] as const)("[control:INBOX-INVOICE] payment on %s against 1 July", (date, expected) => {
  expect(
    scoreMatch({ ...receipt, type: "invoice", transaction: { ...receipt.transaction, date } })
      .dateScore,
  ).toBe(expected);
});

test.each([
  ["2026-07-02", "Echo Studios", 920, 920],
  ["2026-04-26", "Echo Studios", 850, 850],
  ["2026-04-25", "Echo Studios", 850, 850],
  ["2026-03-26", "Echo Studios", 780, 507],
  ["2026-07-02", "Mint Loom", 780, 429],
  ["2026-03-26", "Mint Loom", 780, 279],
] as const)(
  "[control:INBOX-BOOST] %s for %s raises exact base amounts before factors",
  (date, name, boostFloor, confidence) => {
    const pair = foreign(10000, 10000);
    expect(
      scoreMatch({
        ...pair,
        transaction: { ...pair.transaction, name, date, knownMerchant: true },
      }),
    ).toMatchObject({ confidence, evidence: { boostFloor } });
  },
);

test("known Merchant weights apply only across currencies and a near amount earns no boost", () => {
  const pair = foreign(10000, 10001);
  expect(
    scoreMatch({
      ...pair,
      transaction: {
        ...pair.transaction,
        name: "Echo Studios",
        date: "2026-07-02",
        knownMerchant: true,
      },
    }),
  ).toMatchObject({ confidence: 848, evidence: { boostFloor: 0 } });
  expect(
    scoreMatch({
      ...pair,
      transaction: { ...pair.transaction, name: "Echo Studios", date: "2026-07-02" },
    }).confidence,
  ).toBe(869);
  expect(
    scoreMatch({ ...receipt, transaction: { ...receipt.transaction, knownMerchant: true } })
      .confidence,
  ).toBe(998);
});

test.each([
  [0, 0, 350],
  [1, 0, 342],
  [40, 0, 39],
  [44, 0, 8],
  [45, 0, 0],
  [46, 0, 0],
  [0, 1, 350],
  [0, 2, 0],
] as const)(
  "[control:INBOX-DECLINE] %i days since decline with %i later confirmations",
  (daysSinceDecline, confirmationsSince, penalty) => {
    expect(
      scoreMatch({
        ...receipt,
        transaction: { ...receipt.transaction, memory: { daysSinceDecline, confirmationsSince } },
      }).evidence.declinePenalty,
    ).toBe(penalty);
  },
);

test("a decline cannot produce negative confidence", () => {
  expect(
    scoreMatch({
      ...receipt,
      transaction: {
        ...receipt.transaction,
        name: null,
        amountMinor: 1,
        date: null,
        memory: { daysSinceDecline: 0, confirmationsSince: 0 },
      },
    }),
  ).toMatchObject({ confidence: 0, matchType: null });
});

test("[control:INBOX-ORDER] equal confidence sorts by stable ID and leaves input untouched", () => {
  const candidates = [
    { ...receipt.transaction, id: "z" },
    { ...receipt.transaction, id: "a" },
    { ...receipt.transaction, id: "A", amountMinor: 1 },
  ];
  expect(
    rankMatches(receipt.type, receipt.document, candidates).map((result) => result.id),
  ).toEqual(["a", "z", "A"]);
  expect(candidates.map((row) => row.id)).toEqual(["z", "a", "A"]);
});

test.each([
  [0, null],
  [599, null],
  [600, "suggested"],
  [719, "suggested"],
  [720, "high_confidence"],
  [899, "high_confidence"],
  [900, "high_confidence"],
  [1000, "high_confidence"],
] as const)("confidence %i classifies without attachment", (score, expected) => {
  expect(classifyMatch(score)).toBe(expected);
});

test("the caller supplies the calibrated floor and last decision for replay", () => {
  const pair = foreign(10000, 10600);
  const calibration = { suggestedFloor: 800, lastDecisionId: "decision-a" };
  expect(scoreMatch(pair)).toMatchObject({ confidence: 772, matchType: "high_confidence" });
  expect(scoreMatch({ ...pair, calibration })).toMatchObject({
    confidence: 772,
    matchType: null,
    evidence: calibration,
  });
  for (const suggestedFloor of [549, 851])
    expect(() => scoreMatch({ ...pair, calibration: { ...calibration, suggestedFloor } })).toThrow(
      RangeError,
    );
});

test("missing totals stay unavailable and invalid memory cannot raise a score", () => {
  expect(
    scoreMatch({ ...receipt, document: { ...receipt.document, amountMinor: null } }),
  ).toMatchObject({
    amountScore: 0,
    matchType: null,
    evidence: { amountBasis: "missing_amount", missingRate: false },
  });
  expect(() =>
    scoreMatch({
      ...receipt,
      transaction: {
        ...receipt.transaction,
        memory: { daysSinceDecline: -1, confirmationsSince: 0 },
      },
    }),
  ).toThrow(RangeError);
});

test("a fresh decline reduces an exact match to a suggestion", () => {
  expect(
    scoreMatch({
      ...receipt,
      transaction: {
        ...receipt.transaction,
        memory: { daysSinceDecline: 0, confirmationsSince: 1 },
      },
    }),
  ).toMatchObject({ confidence: 648, matchType: "suggested", evidence: { declinePenalty: 350 } });
});
