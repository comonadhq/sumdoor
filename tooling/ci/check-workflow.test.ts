import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { verifyCheckWorkflow } from "./check-workflow";

const ROOT = resolve(import.meta.dir, "../..");

describe("check.yml parallel workflow contract", () => {
  test("[control:CI-PARALLEL-CHECK] real .github/workflows/check.yml satisfies parallel, concurrency, and coverage invariants", () => {
    const yaml = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(verifyCheckWorkflow(yaml)).toEqual({
      ok: true,
      parallelJobs: ["static", "build", "unit", "db-app", "db-schema"],
    });
  });

  test("rejects unconditional cancel-in-progress, missing merge_group, dropped aggregator need, missing DB test file, and continue-on-error", () => {
    const real = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8");

    const cancelAll = real.replace(
      ["cancel-in-progress: $", "{{ github.event_name == 'pull_request' }}"].join(""),
      "cancel-in-progress: true",
    );
    expect(verifyCheckWorkflow(cancelAll)).toEqual({
      ok: false,
      violations: [
        "concurrency must not unconditionally cancel default-branch or merge_group runs",
      ],
    });

    const noMergeGroup = real.replace("  merge_group:\n", "");
    expect(verifyCheckWorkflow(noMergeGroup)).toEqual({
      ok: false,
      violations: ["workflow must trigger on merge_group"],
    });

    const droppedNeed = real.replace(
      "needs: [static, build, unit, db-app, db-schema]",
      "needs: [static, build, unit, db-app]",
    );
    expect(verifyCheckWorkflow(droppedNeed)).toEqual({
      ok: false,
      violations: ["check aggregator must need db-schema"],
    });

    const droppedDbFile = real.replace(
      "tooling/stack/schema-drift.test.ts",
      "tooling/stack/other.test.ts",
    );
    expect(verifyCheckWorkflow(droppedDbFile)).toEqual({
      ok: false,
      violations: [
        "DB jobs must execute excluded tooling test file tooling/stack/schema-drift.test.ts",
      ],
    });

    const withContinue = real.replace(
      "      - name: lint\n",
      "      - name: lint\n        continue-on-error: true\n",
    );
    expect(verifyCheckWorkflow(withContinue)).toEqual({
      ok: false,
      violations: ["job static must not set continue-on-error"],
    });
  });
});
