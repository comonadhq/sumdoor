import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  assignShards,
  classifyPool,
  DEFAULT_TIMINGS_PATH,
  discoverRunnableTestFiles,
  estimateWeightMs,
  groupFilesByWorkspace,
  mergeRunningAverage,
  parseJunitFileTimings,
  parseTimingsFile,
  ROOT,
  toBunExactPath,
  verifyShardCompleteness,
} from "./shard-tests";

describe("duration-balanced test sharding", () => {
  test("[control:CI-SHARD-COMPLETE] greedy LPT assigns every real runnable test file exactly once with balanced weights", () => {
    const allFiles = discoverRunnableTestFiles(ROOT);
    expect(allFiles.length).toBeGreaterThanOrEqual(170);

    const timings = parseTimingsFile(readFileSync(resolve(ROOT, DEFAULT_TIMINGS_PATH), "utf8"));
    const sizes: Record<string, number> = {};
    for (const file of allFiles) sizes[file] = 1000;

    const unitFiles = allFiles.filter((file) => classifyPool(file) === "unit");
    const dbFiles = allFiles.filter((file) => classifyPool(file) === "db");
    expect(unitFiles.length).toBeGreaterThan(50);
    expect(dbFiles.length).toBeGreaterThan(50);

    const unitPlan = assignShards("unit", unitFiles, 3, timings.timingsMs, sizes);
    const dbPlan = assignShards("db", dbFiles, 4, timings.timingsMs, sizes);

    expect(verifyShardCompleteness(allFiles, [...unitPlan.shards, ...dbPlan.shards])).toEqual({
      ok: true,
      totalFiles: allFiles.length,
    });

    for (const plan of [unitPlan, dbPlan]) {
      const mean = plan.weightsMs.reduce((a, b) => a + b, 0) / plan.weightsMs.length;
      const max = Math.max(...plan.weightsMs);
      expect((max - mean) / mean).toBeLessThanOrEqual(0.15);
    }
  });

  test("falls back to file size * 0.05 for unrecorded files and balances longest first", () => {
    const files = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"];
    const timings = { "a.test.ts": 1000, "b.test.ts": 600, "c.test.ts": 500 };
    const sizes = { "d.test.ts": 8000 };
    expect(estimateWeightMs("d.test.ts", timings, sizes)).toBe(400);

    const plan = assignShards("unit", files, 2, timings, sizes);
    expect(plan.shards).toEqual([
      ["a.test.ts", "d.test.ts"],
      ["b.test.ts", "c.test.ts"],
    ]);
    expect(plan.weightsMs).toEqual([1400, 1100]);
  });

  test("completeness check rejects missing, duplicate, and extra files", () => {
    expect(verifyShardCompleteness(["a.test.ts", "b.test.ts"], [["a.test.ts"]])).toEqual({
      ok: false,
      missing: ["b.test.ts"],
      extra: [],
      duplicates: [],
    });
    expect(
      verifyShardCompleteness(
        ["a.test.ts", "b.test.ts"],
        [
          ["a.test.ts", "b.test.ts"],
          ["b.test.ts", "c.test.ts"],
        ],
      ),
    ).toEqual({
      ok: false,
      missing: [],
      extra: ["c.test.ts"],
      duplicates: ["b.test.ts"],
    });
  });

  test("running average updates existing timings with (old + measured) / 2 and drops deleted files", () => {
    const next = mergeRunningAverage(
      { "a.test.ts": 1000, "deleted.test.ts": 500 },
      { "a.test.ts": 2000, "new.test.ts": 750 },
      ["a.test.ts", "new.test.ts"],
    );
    expect(next).toEqual({
      "a.test.ts": 1500,
      "new.test.ts": 750,
    });
  });

  test("parses file-level JUnit testsuite durations and skips nested describe suites", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuites name="bun test" tests="2" time="1.5">',
      '  <testsuite name="src/a.test.ts" file="src/a.test.ts" tests="1" time="1.234">',
      '    <testsuite name="nested" file="src/a.test.ts" line="5" tests="1" time="0.5">',
      '      <testcase name="x" time="0.5" />',
      "    </testsuite>",
      "  </testsuite>",
      '  <testsuite name="tooling/b.test.ts" file="tooling/b.test.ts" tests="1" time="0.25">',
      "  </testsuite>",
      "</testsuites>",
    ].join("\n");
    expect(parseJunitFileTimings(xml, "packages/db")).toEqual({
      "packages/db/src/a.test.ts": 1234,
      "packages/db/tooling/b.test.ts": 250,
    });
    expect(parseJunitFileTimings(xml, "tooling")).toEqual({
      "tooling/src/a.test.ts": 1234,
      "tooling/b.test.ts": 250,
    });
  });

  test("groups files into their owning workspace directory", () => {
    const grouped = groupFilesByWorkspace(
      [
        "apps/dashboard/src/proxy.test.ts",
        "packages/db/src/client.test.ts",
        "tooling/ci/shard-tests.test.ts",
      ],
      ["apps/dashboard", "packages/db", "tooling"],
    );
    expect([...grouped.entries()]).toEqual([
      ["apps/dashboard", ["apps/dashboard/src/proxy.test.ts"]],
      ["packages/db", ["packages/db/src/client.test.ts"]],
      ["tooling", ["tooling/ci/shard-tests.test.ts"]],
    ]);
  });

  test("prefixes relative test paths with ./ so bun test matches exact files instead of substrings", () => {
    expect(toBunExactPath("boundaries.test.ts")).toBe("./boundaries.test.ts");
    expect(toBunExactPath("ci/shard-tests.test.ts")).toBe("./ci/shard-tests.test.ts");
    expect(toBunExactPath("./boundaries.test.ts")).toBe("./boundaries.test.ts");
  });
});
