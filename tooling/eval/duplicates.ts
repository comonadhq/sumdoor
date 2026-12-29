import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { pairKey } from "@sumdoor/ledger/candidates";
import { nextDay } from "@sumdoor/ledger/fx";
import { z } from "zod";

import { type DuplicateRow, scoreDuplicateCandidate } from "../../packages/matching/src";

const goldens = join(import.meta.dir, "../../packages/matching/goldens/dedup");

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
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
    currency: z.string().regex(/^[A-Z]{3}$/),
    bookedDate: z.iso.date(),
    description: z.string(),
  }),
);

export function readHistories() {
  return new Map(
    bank.options.map((source) => [
      source,
      rows.parse(
        readJson(join(import.meta.dir, "../../packages/import/goldens", source + ".rows.json")),
      ),
    ]),
  );
}

const tierLabel = z.union([z.literal(4), z.literal(5)]).nullable();
const example = z.strictObject({
  name: z.string().trim().min(1),
  bank,
  line: z.int().positive(),
  tier: tierLabel,
  first: z.string().optional(),
  second: z.string().optional(),
  days: z.int().nonnegative().max(4).optional(),
  amountChange: z.int().optional(),
  differentRefs: z.boolean().optional(),
  dismissed: z.boolean().optional(),
  otherAccount: z.boolean().optional(),
  synthetic: z.boolean().optional(),
});
const fixtureDate = z.iso.date().refine((date) => date <= "2026-10-31");
const side = z.strictObject({
  bookedDate: fixtureDate,
  effectiveDate: fixtureDate.optional(),
  description: z.enum(["AB", "AB X", "ABC", "ABC X", "AB XY", "XY", "  "]).nullable(),
});
const control = z.strictObject({
  id: z.string().regex(/^s2-[0-9]{2}$/),
  tier: tierLabel,
  first: side,
  second: side,
  otherAccount: z.boolean().optional(),
});

const qualityFloor = z.number().min(0.95).max(1);
const minima = z.strictObject({
  minPrecision: qualityFloor,
  minRecall: qualityFloor,
});

const profile = z.strictObject({
  windowDays: z.int().positive(),
  maxTipPercent: z.int().nonnegative().max(100),
  minDescriptorSimilarity: z.number().positive().max(1),
  tier4: minima,
  tier5: minima,
});

export function readThresholds(dir = goldens) {
  return profile.parse(readJson(join(dir, "thresholds.json")));
}

const account = "11111111-1111-4111-8111-111111111111";
const otherAccount = "22222222-2222-4222-8222-222222222222";

interface Pair {
  id: string;
  tier: z.infer<typeof tierLabel>;
  a: DuplicateRow;
  b: DuplicateRow;
  dismissed?: ReadonlySet<string>;
}

function validateLabels(cases: readonly (z.infer<typeof example> | z.infer<typeof control>)[]) {
  const ids = new Set(cases.map((c) => ("id" in c ? c.id : c.name)));
  if (ids.size !== cases.length) throw new Error("duplicate case ID");
  const labels = new Set(cases.map((c) => c.tier));
  if (!labels.has(null)) throw new Error("missing negative control pair");
  if (!labels.has(4) || !labels.has(5)) throw new Error("missing tier");
}

function readP8(dir: string): Pair[] {
  const { cases } = z
    .strictObject({ cases: z.array(example).min(1) })
    .parse(readJson(join(dir, "goldens.json")));
  validateLabels(cases);
  const histories = readHistories();
  return cases.map((c, index) => {
    const source = histories.get(c.bank)?.find((row) => row.line === c.line);
    if (!source) throw new Error("missing source");
    const a: DuplicateRow = {
      id: "a",
      spaceId: "one",
      accountId: account,
      status: "posted",
      synthetic: false,
      provider: "saltedge",
      bankRefSupported: true,
      amountMinor: source.amountMinor,
      currency: source.currency,
      bookedDate: source.bookedDate,
      effectiveDate: source.bookedDate,
      description: c.first ?? source.description,
      providerBankRef: c.differentRefs ? "ref-a" : null,
    };
    let bookedDate = source.bookedDate;
    for (let day = 0; day < (c.days ?? 0); day++) bookedDate = nextDay(bookedDate);
    const b: DuplicateRow = {
      ...a,
      id: "b",
      bookedDate,
      effectiveDate: bookedDate,
      description: c.second ?? source.description,
      amountMinor: z.int().parse(source.amountMinor + (c.amountChange ?? 0)),
      accountId: c.otherAccount ? otherAccount : account,
      providerBankRef: c.differentRefs ? "ref-b" : null,
      synthetic: c.synthetic ?? false,
    };
    const dismissed = new Set(c.dismissed ? [pairKey(b.id, a.id)] : []);
    return { id: `p8-${index + 1}`, tier: c.tier, a, b, dismissed };
  });
}

export function readControls(dir = goldens): Pair[] {
  const { cases } = z
    .strictObject({ cases: z.array(control).min(1) })
    .parse(readJson(join(dir, "controls.json")));
  validateLabels(cases);
  return cases.map((c) => {
    const a: DuplicateRow = {
      id: "a",
      spaceId: "one",
      accountId: account,
      status: "posted",
      synthetic: false,
      provider: "csv",
      amountMinor: -100,
      currency: "EUR",
      ...c.first,
      effectiveDate: c.first.effectiveDate ?? c.first.bookedDate,
    };
    const b: DuplicateRow = {
      ...a,
      ...c.second,
      id: "b",
      accountId: c.otherAccount ? otherAccount : account,
      effectiveDate: c.second.effectiveDate ?? c.second.bookedDate,
    };
    return { id: c.id, tier: c.tier, a, b };
  });
}

interface Prediction {
  expected: Pair["tier"];
  actual: 3 | Pair["tier"];
}

export function measureTier(
  tier: 4 | 5,
  results: readonly Prediction[],
  target: z.infer<typeof minima>,
) {
  const predicted = results.filter((r) => r.actual === tier);
  const labelled = results.filter((r) => r.expected === tier);
  const tp = predicted.filter((r) => r.expected === tier).length;
  const precision = predicted.length ? tp / predicted.length : 0;
  const recall = labelled.length ? tp / labelled.length : 0;
  return {
    tier,
    pairs: results.length,
    tp,
    fp: predicted.length - tp,
    misses: labelled.length - tp,
    precision,
    recall,
    ...target,
    passed: precision >= target.minPrecision && recall >= target.minRecall,
  };
}

export function evaluateDuplicates(dir = goldens) {
  const thresholds = readThresholds(dir);
  const cases = [...readP8(dir), ...readControls(dir)];
  const failures: string[] = [];
  const results = cases.map(({ id, tier: expected, a, b, dismissed }) => {
    const result = scoreDuplicateCandidate(a, b, thresholds, dismissed);
    const reverse = scoreDuplicateCandidate(b, a, thresholds, dismissed);
    const actual = result.kind === "proposal" ? result.tier : null;
    if (
      actual !== expected ||
      (actual === null && result.kind !== "refusal") ||
      !isDeepStrictEqual(result, reverse)
    ) {
      failures.push(id);
    }
    return { expected, actual };
  });
  const metrics = ([4, 5] as const).map((tier) => {
    const target = tier === 4 ? thresholds.tier4 : thresholds.tier5;
    return measureTier(tier, results, target);
  });
  return { pairs: results.length, metrics, failures };
}

if (import.meta.main) {
  try {
    const { pairs, metrics, failures } = evaluateDuplicates(process.argv[2]);
    console.log(`pairs=${pairs}`);
    for (const metric of metrics) {
      const { tier, tp, fp, misses, precision, recall, minPrecision, minRecall, passed } = metric;
      console.log(
        `tier=${tier} pairs=${pairs} TP=${tp} FP=${fp} FN=${misses} ` +
          `precision=${precision} recall=${recall} minPrecision=${minPrecision} minRecall=${minRecall} ` +
          (passed ? "PASS" : "FAIL"),
      );
      if (!passed) process.exitCode = 1;
    }
    if (failures.length) {
      console.error(`failed cases=${failures.join(",")}`);
      process.exitCode = 1;
    }
  } catch {
    console.error("Invalid duplicate evaluation data");
    process.exitCode = 1;
  }
}
