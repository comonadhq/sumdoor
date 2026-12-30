import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { verifyCheckWorkflow } from "./check-workflow";

const ROOT = resolve(import.meta.dir, "../..");

describe("[control:CI-PARALLEL-CHECK] check.yml parallel workflow contract", () => {
  test("real .github/workflows/check.yml satisfies parallel, concurrency, affected planning, and sharded coverage invariants", () => {
    const yaml = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(verifyCheckWorkflow(yaml)).toEqual({
      ok: true,
      parallelJobs: ["plan", "static", "build", "unit", "db-test", "db-integrity", "deploy-build"],
    });
  });

  test.each([
    ["unit", 3],
    ["db", 4],
    ["db", 6],
  ] as const)("rejects the old %s shard count of %i in the completeness step", (pool, previous) => {
    const yaml = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8");
    const drift = yaml.replace(new RegExp(`--${pool}-shards \\d+`), `--${pool}-shards ${previous}`);
    expect(verifyCheckWorkflow(drift)).toEqual({
      ok: false,
      violations: ["shard completeness must use the full test plan counts"],
    });
  });

  test("rejects unconditional cancel-in-progress, missing merge_group, dropped aggregator need, missing shard verify, and continue-on-error", () => {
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
      "needs: [plan, static, build, unit, db-test, db-integrity, deploy-build, budget-check]",
      "needs: [plan, static, build, unit, db-test, deploy-build, budget-check]",
    );
    expect(verifyCheckWorkflow(droppedNeed)).toEqual({
      ok: false,
      violations: ["check aggregator must need db-integrity"],
    });

    const droppedVerify = real.replace("--verify-executed", "--skip-verify");
    expect(verifyCheckWorkflow(droppedVerify)).toEqual({
      ok: false,
      violations: ["check aggregator must verify every test file ran across shards"],
    });

    const withContinue = real.replace(
      "      - name: lint\n",
      "      - name: lint\n        continue-on-error: true\n",
    );
    expect(verifyCheckWorkflow(withContinue)).toEqual({
      ok: false,
      violations: ["job static must not set continue-on-error"],
    });

    const withSkipCiPush = real.replace(
      '          bun tooling/ci/shard-tests.ts --merge-reports "$RUNNER_TEMP/shard-reports" --timings .cache/ci/test-timings.json --write',
      '          git commit -m "ci(timings): update [skip ci]"\n          git push origin HEAD:main',
    );
    expect(verifyCheckWorkflow(withSkipCiPush)).toEqual({
      ok: false,
      violations: ["job update-timings must not push commits or use [skip ci]"],
    });
  });
});
