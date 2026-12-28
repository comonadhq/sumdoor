import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { pairKey } from "@sumdoor/ledger/candidates";
import { nextDay } from "@sumdoor/ledger/fx";
import { z } from "zod";

import {
  DUPLICATE_WINDOW_DAYS,
  type DuplicateRow,
  MIN_DESCRIPTOR_SIMILARITY,
  scoreDuplicateCandidate,
} from "./index";

const first: DuplicateRow = {
  id: "a",
  accountId: "11111111-1111-4111-8111-111111111111",
  spaceId: "one",
  currency: "EUR",
  amountMinor: -500,
  description: "Coffee Shop",
  effectiveDate: "2024-02-27",
  status: "posted",
  synthetic: false,
};
const second = { ...first, id: "b" };
const otherAccount = "22222222-2222-4222-8222-222222222222";

describe("[control:P8-DEDUP] duplicate proposals", () => {
  test("I4 exact overlap has a date-independent fingerprint and an inclusive effective-date window", () => {
    const third = { ...second, description: " COFFEE\tSHOP ", effectiveDate: "2024-03-01" };
    expect(scoreDuplicateCandidate(third, first)).toEqual({
      tier: 4,
      aId: "a",
      bId: "b",
      score: 1,
      evidence: { sameAmount: true, daysApart: 3, descriptorSimilarity: 1 },
    });
    expect(scoreDuplicateCandidate(first, { ...third, effectiveDate: "2024-03-02" })).toBeNull();
  });

  test("an impossible date cannot put a pair inside the duplicate window", () => {
    const a = { ...first, effectiveDate: "2024-02-30" };
    const b = { ...second, effectiveDate: "2024-03-01" };
    expect(scoreDuplicateCandidate(a, b)).toBeNull();
    expect(scoreDuplicateCandidate(b, a)).toBeNull();
  });

  test("tier 5 uses word trigrams, with equality at three of five and no rounding up", () => {
    const a = { ...first, description: "ab" };
    const b = { ...second, description: "AB X", effectiveDate: "2024-03-01" };
    expect(scoreDuplicateCandidate(a, b)).toEqual({
      tier: 5,
      aId: "a",
      bId: "b",
      score: 0.6,
      evidence: { sameAmount: true, daysApart: 3, descriptorSimilarity: 0.6 },
    });
    expect(scoreDuplicateCandidate(a, { ...b, description: "AB XY" })).toBeNull();
    expect(scoreDuplicateCandidate(a, { ...b, effectiveDate: "2024-03-02" })).toBeNull();
  });

  test.each([
    ["   ", "ref-1"],
    ["   ", "  "],
    [" ref-1 ", "ref-1"],
  ])("ignores spaces around bank references %j and %j", (refA, refB) => {
    const a = { ...first, providerBankRef: refA };
    const b = { ...second, providerBankRef: refB };
    expect(scoreDuplicateCandidate(a, b)).toEqual(scoreDuplicateCandidate(first, second));
    expect(scoreDuplicateCandidate(b, a)).toEqual(scoreDuplicateCandidate(first, second));
  });

  test("processor drift never overrides a tip, a different bank reference or a dismissal", () => {
    const a: DuplicateRow = {
      ...first,
      status: "pending",
      providerBankRef: "one",
      description: "PENDING - SQ *COFFEE SHOP",
    };
    const b = { ...second, description: "Coffee Shop London" };
    expect(scoreDuplicateCandidate(a, b)?.score).toBe(12 / 19);
    expect(scoreDuplicateCandidate(a, { ...b, amountMinor: -501 })).toBeNull();
    expect(scoreDuplicateCandidate(a, { ...b, providerBankRef: "two" })).toBeNull();
    expect(scoreDuplicateCandidate(a, b, new Set([pairKey("b", "a")]))).toBeNull();
  });

  test("I4 both tiers require a different, visible, real Transaction in the same Account", () => {
    const changes: Partial<DuplicateRow>[] = [
      { id: first.id },
      { accountId: otherAccount },
      { spaceId: "other" },
      { currency: "USD" },
      { amountMinor: null },
      { amountMinor: 500 },
      { synthetic: true },
      { removedAt: "today" },
      { supersededById: "new" },
      { mergedIntoId: "new" },
      { status: "excluded" },
      { description: null },
      { description: "   " },
    ];
    for (const description of ["Coffee Shop", "PAYPAL *Coffee Shop"]) {
      const row = { ...second, description };
      expect(scoreDuplicateCandidate(first, row)?.tier).toBe(
        description === first.description ? 4 : 5,
      );
      for (const change of changes) {
        expect(scoreDuplicateCandidate(first, { ...row, ...change })).toBeNull();
        expect(scoreDuplicateCandidate({ ...row, ...change }, first)).toBeNull();
      }
    }
    expect(
      scoreDuplicateCandidate({ ...first, description: "" }, { ...second, description: "" }),
    ).toBeNull();
  });
});

function golden(name: string): unknown {
  return JSON.parse(readFileSync(join(import.meta.dir, "../goldens/dedup", name), "utf8"));
}
const bank = z.enum([
  "monzo",
  "barclays",
  "amex-uk",
  "chase",
  "n26",
  "starling",
  "wise",
  "revolut",
]);
const rows = z.array(
  z.object({
    line: z.int(),
    amountMinor: z.int(),
    currency: z.string(),
    bookedDate: z.iso.date(),
    description: z.string(),
  }),
);
function history(source: z.infer<typeof bank>) {
  return rows.parse(
    JSON.parse(
      readFileSync(join(import.meta.dir, "../../import/goldens", source + ".rows.json"), "utf8"),
    ),
  );
}
const histories = new Map(bank.options.map((source) => [source, history(source)]));
const example = z.strictObject({
  name: z.string(),
  bank,
  line: z.int(),
  tier: z.union([z.literal(4), z.literal(5)]).nullable(),
  first: z.string().optional(),
  second: z.string().optional(),
  days: z.int().nonnegative().optional(),
  amountChange: z.int().optional(),
  differentRefs: z.boolean().optional(),
  dismissed: z.boolean().optional(),
  otherAccount: z.boolean().optional(),
  synthetic: z.boolean().optional(),
});
const minima = z.strictObject({
  minPrecision: z.number().positive().max(1),
  minRecall: z.number().positive().max(1),
});

test("[control:P8-DUPLICATES] P8 measures precision and recall for each tier independently", () => {
  const { cases } = z.strictObject({ cases: z.array(example) }).parse(golden("goldens.json"));
  const thresholds = z
    .strictObject({
      windowDays: z.int(),
      minDescriptorSimilarity: z.number(),
      tier4: minima,
      tier5: minima,
    })
    .parse(golden("thresholds.json"));
  expect(DUPLICATE_WINDOW_DAYS).toBe(thresholds.windowDays);
  expect(MIN_DESCRIPTOR_SIMILARITY).toBe(thresholds.minDescriptorSimilarity);
  const results = cases.map((c) => {
    const source = histories.get(c.bank)?.find((row) => row.line === c.line);
    if (!source) throw new Error(c.name);
    const a = {
      ...first,
      amountMinor: source.amountMinor,
      currency: source.currency,
      effectiveDate: source.bookedDate,
      description: c.first ?? source.description,
      providerBankRef: c.differentRefs ? "ref-a" : null,
    };
    let effectiveDate = source.bookedDate;
    for (let day = 0; day < (c.days ?? 0); day++) effectiveDate = nextDay(effectiveDate);
    const b = {
      ...a,
      id: "b",
      effectiveDate,
      description: c.second ?? source.description,
      amountMinor: a.amountMinor + (c.amountChange ?? 0),
      accountId: c.otherAccount ? otherAccount : a.accountId,
      providerBankRef: c.differentRefs ? "ref-b" : null,
      synthetic: c.synthetic ?? false,
    };
    const memory = new Set(c.dismissed ? [pairKey(b.id, a.id)] : []);
    const result = scoreDuplicateCandidate(a, b, memory);
    expect(scoreDuplicateCandidate(b, a, memory)).toEqual(result);
    return { name: c.name, expected: c.tier, actual: result?.tier ?? null };
  });
  for (const tier of [4, 5]) {
    const target = tier === 4 ? thresholds.tier4 : thresholds.tier5;
    const predicted = results.filter((r) => r.actual === tier);
    const correct = predicted.filter((r) => r.expected === tier).length;
    expect(correct / predicted.length).toBeGreaterThanOrEqual(target.minPrecision);
    expect(correct / results.filter((r) => r.expected === tier).length).toBeGreaterThanOrEqual(
      target.minRecall,
    );
  }
  expect(results.filter((r) => r.expected !== r.actual)).toEqual([]);
});

test("I18 replays all eight T10 histories and abstains when the descriptor is empty", () => {
  let matched = 0;
  let missing = 0;
  for (const source of histories.values()) {
    for (const row of source) {
      const a = { ...first, ...row, effectiveDate: row.bookedDate };
      const result = scoreDuplicateCandidate(a, { ...a, id: "replay" });
      if (row.description === "") {
        expect(result).toBeNull();
        missing++;
      } else {
        expect(result?.tier).toBe(4);
        matched++;
      }
    }
  }
  expect({ matched, missing }).toEqual({ matched: 1595, missing: 377 });
});
