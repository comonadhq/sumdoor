import { expect, test } from "bun:test";

import { alias, books, cafe, input, own, resolutions } from "../../goldens/resolutions";
import { type MerchantAlias, type MerchantCandidates, resolveMerchant } from "../index";

const pool: MerchantCandidates = {
  merchants: [cafe, books],
  aliases: [alias],
  trigramCandidates: [],
};

test("[control:B18-ORDER] all synthetic resolutions and their evidence survive candidate reversal", () => {
  expect(resolutions).toHaveLength(19);
  let correct = 0;
  for (const row of resolutions) {
    const { merchants, aliases, trigramCandidates } = row.candidates;
    const reversed = {
      merchants: [...merchants].reverse(),
      aliases: [...aliases].reverse(),
      trigramCandidates: [...trigramCandidates].reverse(),
    };
    const actual = resolveMerchant(row.input, row.candidates);
    expect(actual).toEqual(row.expected);
    expect(resolveMerchant(row.input, reversed)).toEqual(row.expected);
    if (actual.merchantId === row.expected.merchantId && actual.source === row.expected.source)
      correct++;
  }
  expect(correct / resolutions.length).toBe(1);
});

test("[control:B18-SPACE] own aliases outrank equivalent globals at each private tier", () => {
  for (const [kind, pattern] of [
    ["provider_entity", "provider-id"],
    ["exact", input.rawDescriptor],
    ["normalized", "blue tit cafe"],
    ["prefix", "blue"],
  ] as const) {
    const aliases = [
      { ...alias, kind, pattern, weight: 100 },
      { ...own, kind, pattern },
    ];
    const result = resolveMerchant(
      { ...input, providerEntityId: "provider-id" },
      { ...pool, aliases },
    );
    expect(result).toMatchObject({ merchantId: "books", source: kind, matchedAliasId: "private" });
  }
});

test("[control:B18-FILTER] private rules require an own Space and Provider, and globals require a null Space", () => {
  const invalid: MerchantAlias[] = [
    { ...own, provider: null },
    { ...own, provider: "plaid" },
    { ...own, spaceId: null },
    { ...own, kind: "regex", pattern: "^SQ" },
    { ...alias, spaceId: "north" },
    { ...alias, provider: "manual" },
    { ...alias, amountSign: "credit" },
    { ...alias, pattern: " " },
  ];
  expect(resolveMerchant(input, { ...pool, aliases: invalid })).toEqual(
    resolveMerchant(input, { ...pool, aliases: [] }),
  );
  const restricted = { ...alias, country: "GB" };
  const candidates = { ...pool, aliases: [restricted] };
  expect(resolveMerchant({ ...input, countryCode: null }, candidates).resolved).toBe(false);
  expect(
    resolveMerchant({ ...input, countryCode: null, homeCountry: "GB" }, candidates).merchantId,
  ).toBe("blue");
  expect(
    resolveMerchant({ ...input, countryCode: "DE", homeCountry: "GB" }, candidates).resolved,
  ).toBe(false);
});

test("a Space correction can select a foreign Merchant only in its saved context", () => {
  const payment = { ...input, countryCode: null, homeCountry: "GB" };
  const merchant = { ...cafe, countryCodes: ["IE"] };
  const correction = { ...own, merchantId: merchant.id, country: "GB" };
  const globalAlias = { ...alias, country: "GB" };
  const candidates = {
    merchants: [merchant],
    aliases: [correction, globalAlias],
    trigramCandidates: [{ merchantId: merchant.id, similarity: 1 }],
  };
  expect(resolveMerchant(payment, { ...candidates, aliases: [globalAlias] }).resolved).toBe(false);
  expect(resolveMerchant(payment, candidates)).toMatchObject({
    merchantId: merchant.id,
    matchedAliasId: correction.id,
    source: "normalized",
  });
  for (const change of [
    { spaceId: "south" },
    { provider: "manual" },
    { countryCode: "DE" },
    { rawDescriptor: "Different shop" },
    { mcc: "5411" },
  ] as const) {
    expect(resolveMerchant({ ...payment, ...change }, candidates).resolved).toBe(false);
  }
  for (const change of [
    { status: "pending" },
    { status: "rejected" },
    { status: "retired" },
    { mergedInto: books.id },
    { amountSign: "credit" },
  ] as const) {
    expect(
      resolveMerchant(payment, { ...candidates, merchants: [{ ...merchant, ...change }] }).resolved,
    ).toBe(false);
  }
});

test("a protected choice never falls through to an automatic match", () => {
  expect(resolveMerchant({ ...input, locked: true }, pool)).toMatchObject({
    merchantId: null,
    reason: "locked",
  });
  for (const existingUserMerchantId of ["unknown", "books"]) {
    const candidates = { ...pool, merchants: [cafe, { ...books, status: "retired" as const }] };
    expect(resolveMerchant({ ...input, existingUserMerchantId }, candidates)).toMatchObject({
      merchantId: null,
      reason: "filtered_out",
    });
  }
  expect(
    resolveMerchant({ ...input, locked: true, existingUserMerchantId: "books" }, pool),
  ).toMatchObject({ merchantId: "books", source: "user" });
});

test("a counterparty can supply evidence without changing the fallback descriptor", () => {
  const row = { ...input, rawDescriptor: "PAYMENT", counterpartyName: "Blue Tit Café" };
  expect(resolveMerchant(row, pool).source).toBe("normalized");
  expect(resolveMerchant(row, { ...pool, aliases: [] })).toMatchObject({
    tidyDescriptor: "PAYMENT",
    monogram: "P",
  });
});

test("longer prefixes win before weight, then alias ID settles equal weights", () => {
  const prefix: MerchantAlias = { ...alias, kind: "prefix", pattern: "blue tit" };
  const aliases = [
    { ...prefix, pattern: "blue", weight: 99 },
    { ...prefix, id: "a", weight: 1 },
    { ...prefix, id: "c", weight: 2 },
    { ...prefix, id: "b", weight: 2 },
  ];
  expect(resolveMerchant(input, { ...pool, aliases }).matchedAliasId).toBe("b");
});

test("[control:B18-REGEX] global rules accept a flat expression and refuse malformed, nested or excessive patterns", () => {
  const row = { ...input, rawDescriptor: "BLUE TIT 42" };
  const match = (pattern: string, rawDescriptor = row.rawDescriptor) =>
    resolveMerchant(
      { ...row, rawDescriptor },
      { ...pool, aliases: [{ ...alias, kind: "regex", pattern }] },
    );
  expect(match("^blue tit [0-9]{2}$").source).toBe("regex");
  expect(match("^BLUE\\s+TIT").source).toBe("regex");
  expect(match("^CASH\\$APP$", "CASH$APP").source).toBe("regex");
  expect(match("^CASH\\$APP$", "CASH APP").resolved).toBe(false);
  for (const pattern of [
    "[",
    "(a+)+$",
    "^(a|aa)+$",
    "^a*a*a*b",
    "^a{1000000}",
    "^a(?=a)",
    "^a\\1",
    "^",
    "a".repeat(129),
  ]) {
    expect(match(pattern, "a".repeat(200) + "!").resolved).toBe(false);
  }
  expect(match("^a", "a".repeat(257)).resolved).toBe(false);
});

test("[control:B18-TRIGRAM] rank only distinct eligible Merchants and keep the exact score and gap boundaries", () => {
  const rank = (similarity: number, other: number) =>
    resolveMerchant(input, {
      merchants: [
        cafe,
        books,
        { ...cafe, id: "retired", status: "retired" },
        { ...cafe, id: "merged", mergedInto: "books" },
        { ...cafe, id: "foreign", countryCodes: ["DE"] },
        { ...cafe, id: "other", mcc: ["5411"] },
      ],
      aliases: [],
      trigramCandidates: [
        ...["retired", "merged", "foreign", "other", "missing"].map((merchantId) => ({
          merchantId,
          similarity: 1,
        })),
        { merchantId: "books", similarity: 1, amountSign: "credit" },
        { merchantId: "blue", similarity },
        { merchantId: "books", similarity: other },
        { merchantId: "blue", similarity: similarity - 0.001 },
      ],
    });
  expect(rank(0.6, 0.55)).toEqual({
    merchantId: "blue",
    confidence: 60,
    source: "trigram",
    matchedAliasId: null,
    resolved: true,
  });
  expect(rank(0.856, 0.8)).toMatchObject({ merchantId: "blue", confidence: 86 });
  expect(rank(0.8, 0.8)).toMatchObject({ reason: "ambiguous" });
  expect(rank(0.8, 0.751)).toMatchObject({ reason: "ambiguous" });
  expect(rank(0.599, 0.4)).toMatchObject({ reason: "no_match" });
  expect(rank(Number.NaN, 1.1)).toMatchObject({ reason: "no_match" });
});

test("a missing description uses the tidy counterparty or an empty fallback", () => {
  const row = { ...input, rawDescriptor: null };
  expect(resolveMerchant({ ...row, counterpartyName: "SQ *BOOKS LTD" }, pool)).toMatchObject({
    tidyDescriptor: "BOOKS",
    monogram: "B",
    reason: "no_match",
  });
  expect(resolveMerchant(row, pool)).toMatchObject({
    tidyDescriptor: "",
    monogram: "?",
    reason: "no_match",
  });
});

for (const fields of [
  { countryCode: "gb" },
  { countryCode: " GB " },
  { countryCode: "", homeCountry: "GB" },
  { countryCode: " ", homeCountry: " gb " },
  { mcc: " 5812 " },
  { mcc: "" },
]) {
  test(`[control:B18-CODES] filters accept ${JSON.stringify(fields)}`, () => {
    const candidates = { ...pool, aliases: [{ ...alias, country: "GB" }] };
    expect(resolveMerchant({ ...input, ...fields }, candidates).merchantId).toBe("blue");
  });
}

test("country and MCC filters compare both sides without padding", () => {
  const candidates = {
    ...pool,
    merchants: [{ ...cafe, countryCodes: [" gb "], mcc: [" 5812 "] }],
    aliases: [{ ...alias, country: "gb" }],
  };
  expect(resolveMerchant(input, candidates).merchantId).toBe("blue");
  expect(resolveMerchant({ ...input, countryCode: " DE " }, candidates).resolved).toBe(false);
  expect(resolveMerchant({ ...input, mcc: " 5411 " }, candidates).resolved).toBe(false);
  expect(resolveMerchant(input, { ...pool, aliases: [{ ...alias, country: " " }] }).resolved).toBe(
    true,
  );
});

test("the alias and descriptor omit the same format characters", () => {
  const aliases = [{ ...alias, pattern: "BL\u00ADUE TIT CAFE" }];
  expect(resolveMerchant(input, { ...pool, aliases }).merchantId).toBe("blue");
});

for (const weight of [Number.NaN, Infinity, -Infinity]) {
  test(`[control:B18-WEIGHT] ignore weight ${weight} in either alias order`, () => {
    const invalid = { ...alias, merchantId: "books", id: "invalid", weight };
    const expected = resolveMerchant(input, pool);
    for (const aliases of [
      [invalid, alias],
      [alias, invalid],
    ]) {
      expect(resolveMerchant(input, { ...pool, aliases })).toEqual(expected);
    }
    expect(resolveMerchant(input, { ...pool, aliases: [invalid] }).resolved).toBe(false);
  });
}

test("[control:B18-SPACE-ID] two blank Space IDs cannot establish ownership", () => {
  for (const spaceId of ["", "   "]) {
    const candidates = { ...pool, aliases: [{ ...own, spaceId }, alias] };
    expect(resolveMerchant({ ...input, spaceId }, candidates).matchedAliasId).toBe(alias.id);
  }
});

for (const [pattern, rawDescriptor, resolved] of [
  ["Blue", "BLUEBIRD CAFE", false],
  ["Bar", "BARCLAYS", false],
  ["Blue", "Blue", true],
  ["Blue", "Blue Tit", true],
  ["Blue", "BLUE-TIT", true],
] as const) {
  test(`[control:B18-PREFIX] compare whole words for ${pattern} in ${rawDescriptor}`, () => {
    const aliases: MerchantAlias[] = [{ ...alias, kind: "prefix", pattern }];
    expect(resolveMerchant({ ...input, rawDescriptor }, { ...pool, aliases }).resolved).toBe(
      resolved,
    );
  });
}

test("[control:B18-ASSIGNMENT] blank Merchant IDs leave automatic matches available", () => {
  for (const existingUserMerchantId of ["", "   "]) {
    expect(resolveMerchant({ ...input, existingUserMerchantId }, pool)).toEqual(
      resolveMerchant(input, pool),
    );
  }
  expect(resolveMerchant({ ...input, existingUserMerchantId: " books " }, pool)).toMatchObject({
    source: "user",
    merchantId: "books",
  });
});
