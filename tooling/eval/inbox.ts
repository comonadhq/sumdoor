import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { rankMatches, THRESHOLD_VERSION } from "@sumdoor/inbox";
import { z } from "zod";

const id = z.string().trim().min(1);
const currency = z.string().regex(/^[A-Z]{3}$/);
const side = z.strictObject({
  name: id.nullable(),
  date: z.iso.date().refine((day) => day <= "2026-10-31"),
  amountMinor: z.int(),
  currency,
  base: z
    .strictObject({ currency, exponent: z.int().nonnegative(), amountMinor: z.int() })
    .optional(),
});
const candidate = side.extend({
  id,
  match: z.boolean(),
  activeAlias: z.boolean().optional(),
  knownMerchant: z.boolean().optional(),
  memory: z
    .strictObject({
      daysSinceDecline: z.int().nonnegative(),
      confirmationsSince: z.int().nonnegative(),
    })
    .optional(),
});
function distinctIds(rows: readonly { id: string }[]) {
  return new Set(rows.map((row) => row.id)).size === rows.length;
}
const corpus = z
  .array(
    z.strictObject({
      id,
      type: z.enum(["receipt", "invoice"]),
      document: side,
      candidates: z.array(candidate).min(1).refine(distinctIds),
    }),
  )
  .min(1)
  .refine(distinctIds);

const prediction = z.strictObject({
  documentId: id,
  transactionId: id,
  confidence: z.int().min(0).max(1000),
  matchType: z.enum(["suggested", "high_confidence"]).nullable(),
});
const perfect = z.literal(1000);
const profile = z.strictObject({
  kind: z.literal("synthetic-matching"),
  thresholdVersion: z.literal(THRESHOLD_VERSION),
  reviewer: z.literal("independent-reviewer:orchestrator-2026-12-29"),
  corpusSha256: z.string().regex(/^[a-f0-9]{64}$/),
  minima: z.strictObject({ precision: perfect, recall: perfect, f1: perfect }),
  predictions: z.array(prediction).min(1),
});

function thousandths(numerator: number, denominator: number) {
  return denominator === 0 ? 0 : Number((BigInt(numerator) * 1000n) / BigInt(denominator));
}

export function evaluate(input: unknown) {
  const cases = corpus.parse(input);
  let tp = 0,
    tn = 0,
    fp = 0,
    fn = 0;
  const predictions: z.infer<typeof prediction>[] = [];
  for (const { id: documentId, type, document, candidates } of cases) {
    const labels = new Map(candidates.map((row) => [row.id, row.match]));
    for (const { id: transactionId, confidence, matchType } of rankMatches(
      type,
      document,
      candidates,
    )) {
      const expected = labels.get(transactionId);
      if (expected === undefined) throw new Error("unknown candidate");
      if (matchType !== null) {
        if (expected) tp++;
        else fp++;
      } else if (expected) fn++;
      else tn++;
      predictions.push({ documentId, transactionId, confidence, matchType });
    }
  }
  const metrics = {
    precision: thousandths(tp, tp + fp),
    recall: thousandths(tp, tp + fn),
    f1: thousandths(2 * tp, 2 * tp + fp + fn),
  };
  return { tp, tn, fp, fn, predictions, metrics };
}

function check(dir: string) {
  const path = join(dir, "profile.json");
  if (!existsSync(path)) throw new Error("missing profile");
  const parsed = profile.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error("invalid profile");
  const baseline = parsed.data;
  const raw = readFileSync(join(dir, "labels.json"));
  if (createHash("sha256").update(raw).digest("hex") !== baseline.corpusSha256)
    throw new Error("corpus digest mismatch");
  const { tp, tn, fp, fn, predictions, metrics } = evaluate(JSON.parse(raw.toString()));
  console.log(`pairs=${predictions.length} TP=${tp} TN=${tn} FP=${fp} FN=${fn}`);
  console.log(
    `precision=${metrics.precision} recall=${metrics.recall} F1=${metrics.f1} (thousandths)`,
  );
  const failures = [];
  if (!isDeepStrictEqual(predictions, baseline.predictions)) failures.push("prediction mismatch");
  if (fp) failures.push("false match");
  if (fn) failures.push("missed match");
  if (!tp || !tn) failures.push("require positive and negative controls");
  for (const key of ["precision", "recall", "f1"] as const) {
    if (metrics[key] < baseline.minima[key]) failures.push(key + " below frozen minimum");
  }
  if (failures.length) throw new Error(failures.join(", "));
}

if (import.meta.main) {
  try {
    check(process.argv[2] ?? join(import.meta.dir, "../../packages/inbox/goldens"));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "invalid evaluation");
    process.exitCode = 1;
  }
}
