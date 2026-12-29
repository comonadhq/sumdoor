import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import labels from "../../packages/inbox/goldens/labels.json";
import profile from "../../packages/inbox/goldens/profile.json";
import { evaluate } from "./inbox";

function run(...args: string[]) {
  const child = Bun.spawnSync([process.execPath, "run", "eval:inbox", ...args], {
    cwd: join(import.meta.dir, "../.."),
  });
  return { exit: child.exitCode, output: child.stdout.toString(), error: child.stderr.toString() };
}

test("[control:INBOX-REPLAY] the command reproduces all reviewed predictions in order", () => {
  expect(run()).toMatchObject({
    exit: 0,
    output: "pairs=27 TP=14 TN=13 FP=0 FN=0\nprecision=1000 recall=1000 F1=1000 (thousandths)\n",
  });
  expect(profile.predictions).toEqual(evaluate(labels).predictions);
});

function planted(cases: typeof labels, baseline: object | null) {
  const dir = mkdtempSync(join(tmpdir(), "sumdoor-inbox-"));
  try {
    const data = JSON.stringify(cases);
    writeFileSync(join(dir, "labels.json"), data);
    if (baseline !== null)
      writeFileSync(
        join(dir, "profile.json"),
        JSON.stringify({
          ...profile,
          corpusSha256: createHash("sha256").update(data).digest("hex"),
          ...baseline,
        }),
      );
    return run(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

test.each([
  ["other-name", "Echo Pixel", "false match", "precision=933 recall=1000 F1=965"],
  ["exact", "Mint Loom", "missed match", "precision=1000 recall=928 F1=962"],
] as const)(
  "[control:INBOX-REGRESSION] changing %s to %s causes a %s",
  (id, name, reason, metrics) => {
    const changed = structuredClone(labels);
    const candidate = changed[0]?.candidates.find((row) => row.id === id);
    if (!candidate) throw new Error("Missing control pair");
    candidate.name = name;
    const result = planted(changed, {});
    expect(result.exit).toBe(1);
    expect(result.error).toContain(reason);
    expect(result.error).toContain("below frozen minimum");
    expect(result.output).toContain(metrics);
  },
);

test.each([
  [null, "missing profile"],
  [{ corpusSha256: "0".repeat(64) }, "corpus digest mismatch"],
  [{ reviewer: "" }, "invalid profile"],
  [{ thresholdVersion: 2 }, "invalid profile"],
  [{ minima: { precision: 600, recall: 720, f1: 900 } }, "invalid profile"],
  [{ predictions: profile.predictions.slice(1) }, "prediction mismatch"],
] as const)(
  "[control:INBOX-PROFILE] reject an absent or changed baseline %#",
  (baseline, reason) => {
    const result = planted(labels, baseline);
    expect(result.exit).toBe(1);
    expect(result.error).toContain(reason);
  },
);
