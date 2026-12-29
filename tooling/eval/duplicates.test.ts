import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import controls from "../../packages/matching/goldens/dedup/controls.json";
import p8 from "../../packages/matching/goldens/dedup/goldens.json";
import thresholds from "../../packages/matching/goldens/dedup/thresholds.json";
import { measureTier } from "./duplicates";

function run(...args: string[]) {
  const child = Bun.spawnSync([process.execPath, "run", "eval:duplicates", ...args], {
    cwd: join(import.meta.dir, "../.."),
  });
  const error = child.stderr
    .toString()
    .replace(/^\$ bun tooling\/eval\/duplicates\.ts.*\n/, "")
    .replace(/error: script "eval:duplicates" exited with code 1\n$/, "");
  return { exit: child.exitCode, output: child.stdout.toString(), error };
}

test("[control:B21-REPLAY] two runs report the same counts and floors for each tier", () => {
  const first = run();
  expect(run()).toEqual(first);
  expect(first).toEqual({
    error: "",
    exit: 0,
    output:
      "pairs=35\n" +
      "tier=4 pairs=35 TP=6 FP=0 FN=0 precision=1 recall=1 minPrecision=0.95 minRecall=0.95 PASS\n" +
      "tier=5 pairs=35 TP=8 FP=0 FN=0 precision=1 recall=1 minPrecision=0.95 minRecall=0.95 PASS\n",
  });
});

test("[control:B21-DIGEST] the 22 anonymised labels retain the DS-320 digest", () => {
  const data = readFileSync(
    join(import.meta.dir, "../../packages/matching/goldens/dedup/goldens.json"),
  );
  expect(createHash("sha256").update(data).digest("hex")).toBe(
    "888d1ec497e3fc28f90a64c603e645f13d9f1b47f0280c3cf54d53a8f751f6ca",
  );
});

test("[control:B21-RATIOS] compare each ratio to its own inclusive floor before rounding", () => {
  const results = [
    ...Array.from({ length: 19 }, () => ({ expected: 4, actual: 4 }) as const),
    { expected: null, actual: 4 },
  ] as const;
  expect(measureTier(4, results, thresholds.tier4)).toMatchObject({
    precision: 0.95,
    recall: 1,
    passed: true,
  });
  expect(measureTier(4, results, { minPrecision: 0.951, minRecall: 1 }).passed).toBe(false);
  expect(measureTier(4, results, { minPrecision: 0.95, minRecall: 1 }).passed).toBe(true);
  const misses = results.map(({ expected, actual }) => ({ expected: actual, actual: expected }));
  expect(measureTier(4, misses, { minPrecision: 1, minRecall: 0.951 })).toMatchObject({
    precision: 1,
    recall: 0.95,
    passed: false,
  });
});

interface Fixture {
  labels?: unknown;
  pairs?: unknown;
  profile?: unknown;
}

function planted({ labels = p8.cases, pairs = controls.cases, profile = thresholds }: Fixture) {
  const dir = mkdtempSync(join(tmpdir(), "sumdoor-duplicates-"));
  try {
    writeFileSync(join(dir, "goldens.json"), JSON.stringify({ cases: labels }));
    writeFileSync(join(dir, "controls.json"), JSON.stringify({ cases: pairs }));
    writeFileSync(join(dir, "thresholds.json"), JSON.stringify(profile));
    return run(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

test.each([
  ["s2-01", null, 4, "TP=5 FP=1 FN=0 precision=0.8333333333333334 recall=1"],
  ["s2-03", 4, 4, "TP=6 FP=0 FN=1 precision=1 recall=0.8571428571428571"],
  ["s2-05", null, 5, "TP=7 FP=1 FN=0 precision=0.875 recall=1"],
  ["s2-07", 5, 5, "TP=8 FP=0 FN=1 precision=1 recall=0.8888888888888888"],
] as const)(
  "[control:B21-FLOORS] a wrong label on %s fails only its tier",
  (id, label, tier, metrics) => {
    const pairs = controls.cases.map((c) => (c.id === id ? { ...c, tier: label } : c));
    const { exit, output, error } = planted({ pairs });
    expect(exit).toBe(1);
    expect(error).toBe(`failed cases=${id}\n`);
    const lines = output.trim().split("\n");
    expect(lines[tier === 4 ? 1 : 2]).toBe(
      `tier=${tier} pairs=35 ${metrics} minPrecision=0.95 minRecall=0.95 FAIL`,
    );
    expect(lines[tier === 4 ? 2 : 1]).toMatch(/ PASS$/);
  },
);

test("[control:B21-SWAP] a P8 tier swap counts a miss and a false positive under one ID", () => {
  const labels = p8.cases.map((c, index) => (index === 0 ? { ...c, tier: 5 } : c));
  const { exit, output, error } = planted({ labels });
  expect(exit).toBe(1);
  expect(error).toBe("failed cases=p8-1\n");
  expect(output).toContain("tier=4 pairs=35 TP=5 FP=1 FN=0");
  expect(output).toContain("tier=5 pairs=35 TP=8 FP=0 FN=1");
});

const first = controls.cases[0];
if (!first) throw new Error("missing control");

test.each([
  ["empty controls", { pairs: [] }],
  ["missing source", { labels: p8.cases.map((c) => ({ ...c, line: 999999 })) }],
  ["duplicate ID", { pairs: [...controls.cases, first] }],
  ["duplicate P8 label", { labels: [...p8.cases, p8.cases[0]] }],
  ["no negative P8 control", { labels: p8.cases.filter((c) => c.tier !== null) }],
  ["no negative synthetic control", { pairs: controls.cases.filter((c) => c.tier !== null) }],
  ["no tier 4", { labels: p8.cases.filter((c) => c.tier !== 4) }],
  ["no tier 5", { pairs: controls.cases.filter((c) => c.tier !== 5) }],
  ["missing P8 label", { labels: p8.cases.map((c) => ({ ...c, tier: undefined })) }],
  ["unknown tier", { pairs: [{ ...first, tier: 3 }, ...controls.cases.slice(1)] }],
  ["invalid ID", { pairs: [{ ...first, id: "unsafe value" }, ...controls.cases.slice(1)] }],
  ["extra field", { pairs: [{ ...first, name: "unsafe value" }, ...controls.cases.slice(1)] }],
  ["invalid minimum", { profile: { ...thresholds, tier4: { minPrecision: 1.1, minRecall: 1 } } }],
  ["weakened floor", { profile: { ...thresholds, tier5: { minPrecision: 1, minRecall: 0.94 } } }],
  ["missing floor", { profile: { ...thresholds, tier5: { minRecall: 1 } } }],
  ["invalid window", { profile: { ...thresholds, windowDays: -1 } }],
  ["invalid similarity", { profile: { ...thresholds, minDescriptorSimilarity: 0 } }],
  ["invalid tip", { profile: { ...thresholds, maxTipPercent: 101 } }],
] as const)("[control:B21-INPUT] reject %s before scoring", (_reason, data) => {
  expect(planted(data)).toEqual({
    exit: 1,
    output: "",
    error: "Invalid duplicate evaluation data\n",
  });
});

test.each([
  { bookedDate: "2026-11-01" },
  { effectiveDate: "2026-11-01" },
  { bookedDate: "2026-02-29" },
  { description: "unsafe value" },
  { amountMinor: 12345 },
  { accountId: "unsafe value" },
])("[control:B21-SCHEMA] refuse data outside the synthetic schema %#", (change) => {
  const pairs = [{ ...first, first: { ...first.first, ...change } }, ...controls.cases.slice(1)];
  expect(planted({ pairs })).toEqual({
    exit: 1,
    output: "",
    error: "Invalid duplicate evaluation data\n",
  });
});
