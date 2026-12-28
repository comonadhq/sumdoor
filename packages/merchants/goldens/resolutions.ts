import type {
  Merchant,
  MerchantAlias,
  MerchantCandidates,
  MerchantInput,
  MerchantResolution,
} from "../src";

export const input = {
  rawDescriptor: "SQ *BLUE TIT CAFE",
  spaceId: "north",
  provider: "csv",
  countryCode: "GB",
  mcc: "5812",
  amountSign: "debit",
} satisfies MerchantInput;

export const cafe: Merchant = {
  id: "blue",
  status: "approved",
  countryCodes: ["GB", "DE"],
  mcc: ["5812"],
};

export const books: Merchant = { ...cafe, id: "books", countryCodes: [], mcc: [] };

export const alias: MerchantAlias = {
  id: "blue-cafe",
  merchantId: "blue",
  kind: "normalized",
  pattern: "BLUE TIT CAFE",
  weight: 1,
  scope: "global",
  spaceId: null,
  country: null,
  provider: null,
  status: "active",
};

export const own: MerchantAlias = {
  ...alias,
  id: "private",
  merchantId: "books",
  scope: "space",
  spaceId: "north",
  provider: "csv",
};

const provider: MerchantAlias = {
  ...alias,
  id: "entity",
  kind: "provider_entity",
  pattern: "cafe-id",
};
const exact: MerchantAlias = {
  ...alias,
  id: "literal",
  kind: "exact",
  pattern: input.rawDescriptor,
};
const regex: MerchantAlias = { ...alias, id: "rule", kind: "regex", pattern: "^sq \\*blue\\b" };
const prefix: MerchantAlias = { ...alias, id: "first", kind: "prefix", pattern: "Blue Tit" };

const fuzzy = { merchantId: "books", similarity: 0.91 };
const pool: MerchantCandidates = { merchants: [cafe, books], aliases: [], trigramCandidates: [] };

interface Golden {
  readonly input: MerchantInput;
  readonly candidates: MerchantCandidates;
  readonly expected: MerchantResolution;
}

const miss: MerchantResolution = {
  resolved: false,
  source: "descriptor",
  merchantId: null,
  matchedAliasId: null,
  confidence: null,
  reason: "no_match",
  tidyDescriptor: "BLUE TIT CAFE",
  monogram: "BT",
};

function refused(candidate: MerchantAlias, merchant: Merchant = cafe): Golden {
  return {
    input,
    candidates: { ...pool, merchants: [merchant, books], aliases: [candidate] },
    expected: miss,
  };
}

export const resolutions: readonly Golden[] = [
  {
    input: { ...input, providerEntityId: "cafe-id", existingUserMerchantId: "books" },
    candidates: { ...pool, aliases: [provider] },
    expected: {
      resolved: true,
      source: "user",
      merchantId: "books",
      matchedAliasId: null,
      confidence: 100,
    },
  },
  {
    input: { ...input, providerEntityId: "cafe-id" },
    candidates: {
      ...pool,
      aliases: [{ ...own, kind: "exact", pattern: input.rawDescriptor }, provider],
    },
    expected: {
      resolved: true,
      source: "provider_entity",
      merchantId: "blue",
      matchedAliasId: "entity",
      confidence: 100,
    },
  },
  {
    input,
    candidates: { ...pool, aliases: [own, exact] },
    expected: {
      resolved: true,
      source: "exact",
      merchantId: "blue",
      matchedAliasId: "literal",
      confidence: 95,
    },
  },
  {
    input,
    candidates: { ...pool, aliases: [regex, alias] },
    expected: {
      resolved: true,
      source: "normalized",
      merchantId: "blue",
      matchedAliasId: "blue-cafe",
      confidence: 90,
    },
  },
  {
    input,
    candidates: { ...pool, aliases: [{ ...alias, weight: 100 }, own] },
    expected: {
      resolved: true,
      source: "normalized",
      merchantId: "books",
      matchedAliasId: "private",
      confidence: 90,
    },
  },
  {
    input,
    candidates: { ...pool, aliases: [prefix, regex] },
    expected: {
      resolved: true,
      source: "regex",
      merchantId: "blue",
      matchedAliasId: "rule",
      confidence: 85,
    },
  },
  {
    input,
    candidates: { ...pool, aliases: [prefix], trigramCandidates: [fuzzy] },
    expected: {
      resolved: true,
      source: "prefix",
      merchantId: "blue",
      matchedAliasId: "first",
      confidence: 80,
    },
  },
  {
    input: { ...input, rawDescriptor: "BAY BOKS" },
    candidates: { ...pool, trigramCandidates: [fuzzy, { merchantId: "blue", similarity: 0.7 }] },
    expected: {
      resolved: true,
      source: "trigram",
      merchantId: "books",
      matchedAliasId: null,
      confidence: 91,
    },
  },
  {
    input: { ...input, rawDescriptor: "SP BAY 0142 LONDON GB" },
    candidates: { ...pool, trigramCandidates: [fuzzy, { merchantId: "blue", similarity: 0.9 }] },
    expected: { ...miss, reason: "ambiguous", tidyDescriptor: "BAY", monogram: "B" },
  },
  {
    input: { ...input, rawDescriptor: "TST* CAFÉ VERT LTD DUBLIN IE" },
    candidates: pool,
    expected: { ...miss, tidyDescriptor: "CAFÉ VERT", monogram: "CV" },
  },
  refused({ ...own, spaceId: "south" }),
  refused({ ...alias, status: "rejected" }),
  refused({ ...alias, country: "DE" }),
  refused(alias, { ...cafe, countryCodes: ["IE"] }),
  refused(alias, { ...cafe, mcc: ["5411"] }),
  refused(alias, { ...cafe, amountSign: "credit" }),
  refused(alias, { ...cafe, status: "pending" }),
  refused(alias, { ...cafe, status: "rejected" }),
  refused(alias, { ...cafe, status: "retired", mergedInto: "books" }),
];
