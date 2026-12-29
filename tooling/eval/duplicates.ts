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
    currency: z.string(),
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

const profile = z.strictObject({
  windowDays: z.int().nonnegative(),
  maxTipPercent: z.int().nonnegative(),
  minDescriptorSimilarity: z.number().positive().max(1),
  tier4: minima,
  tier5: minima,
});

export function readThresholds(dir = goldens) {
  return profile.parse(readJson(join(dir, "thresholds.json")));
}

export function evaluateDuplicates(dir = goldens) {
  const thresholds = readThresholds(dir);
  const { cases } = z
    .strictObject({ cases: z.array(example).min(1) })
    .parse(readJson(join(dir, "goldens.json")));
  if (!cases.some((pair) => pair.tier === null)) throw new Error("missing negative control pair");
  const histories = readHistories();
  const failures: number[] = [];
  const results = cases.map((c, index) => {
    const source = histories.get(c.bank)?.find((row) => row.line === c.line);
    if (!source) throw new Error("missing source");
    const a: DuplicateRow = {
      id: "a",
      spaceId: "one",
      accountId: "11111111-1111-4111-8111-111111111111",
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
    let effectiveDate = source.bookedDate;
    for (let day = 0; day < (c.days ?? 0); day++) effectiveDate = nextDay(effectiveDate);
    const b: DuplicateRow = {
      ...a,
      id: "b",
      bookedDate: effectiveDate,
      effectiveDate,
      description: c.second ?? source.description,
      amountMinor: source.amountMinor + (c.amountChange ?? 0),
      accountId: c.otherAccount ? "22222222-2222-4222-8222-222222222222" : a.accountId,
      providerBankRef: c.differentRefs ? "ref-b" : null,
      synthetic: c.synthetic ?? false,
    };
    const dismissed = new Set(c.dismissed ? [pairKey(b.id, a.id)] : []);
    const result = scoreDuplicateCandidate(a, b, thresholds, dismissed);
    const actual = result.kind === "proposal" ? result.tier : null;
    if (
      actual !== c.tier ||
      (actual === null && result.kind !== "refusal") ||
      !isDeepStrictEqual(result, scoreDuplicateCandidate(b, a, thresholds, dismissed))
    )
      failures.push(index + 1);
    return { expected: c.tier, actual };
  });
  const metrics = ([4, 5] as const).map((tier) => {
    const target = tier === 4 ? thresholds.tier4 : thresholds.tier5;
    const predicted = results.filter((r) => r.actual === tier);
    const labelled = results.filter((r) => r.expected === tier);
    const tp = predicted.filter((r) => r.expected === tier).length;
    const precision = predicted.length ? tp / predicted.length : 0;
    const recall = labelled.length ? tp / labelled.length : 0;
    return {
      tier,
      tp,
      fp: predicted.length - tp,
      misses: labelled.length - tp,
      precision,
      recall,
      passed: precision >= target.minPrecision && recall >= target.minRecall,
    };
  });
  return { pairs: results.length, metrics, failures };
}

if (import.meta.main) {
  try {
    const { pairs, metrics, failures } = evaluateDuplicates(process.argv[2]);
    console.log(`pairs=${pairs}`);
    for (const { tier, tp, fp, misses, precision, recall, passed } of metrics) {
      console.log(
        `tier=${tier} TP=${tp} FP=${fp} misses=${misses} precision=${precision} recall=${recall}`,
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
