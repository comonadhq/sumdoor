import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  type BudgetConfig,
  evaluateRunBudgets,
  mergeAttemptJobs,
  normalizeJobKey,
  type ObservedJob,
  parseBudgetConfig,
  parseGitHubJobsPayload,
} from "./check-budgets";

const ROOT = resolve(import.meta.dir, "../..");

function loadRepoBudgets(): BudgetConfig {
  return parseBudgetConfig(
    JSON.parse(readFileSync(resolve(ROOT, "tooling/ci/budgets.json"), "utf8")),
  );
}

function measuredFullRunJobs(): readonly ObservedJob[] {
  return [
    { name: "plan", status: "completed", conclusion: "success", durationSeconds: 6, steps: [] },
    {
      name: "static",
      status: "completed",
      conclusion: "success",
      durationSeconds: 48,
      steps: [
        { name: "lint", conclusion: "success", durationSeconds: 1 },
        { name: "typecheck", conclusion: "success", durationSeconds: 15 },
      ],
    },
    { name: "build", status: "completed", conclusion: "success", durationSeconds: 57, steps: [] },
    {
      name: "unit (1)",
      status: "completed",
      conclusion: "success",
      durationSeconds: 37,
      steps: [{ name: "unit test shard", conclusion: "success", durationSeconds: 17 }],
    },
    {
      name: "unit (3)",
      status: "completed",
      conclusion: "success",
      durationSeconds: 55,
      steps: [{ name: "unit test shard", conclusion: "success", durationSeconds: 43 }],
    },
    {
      name: "db-test (1)",
      status: "completed",
      conclusion: "success",
      durationSeconds: 122,
      steps: [{ name: "db test shard", conclusion: "success", durationSeconds: 43 }],
    },
    {
      name: "db-test (4)",
      status: "completed",
      conclusion: "success",
      durationSeconds: 128,
      steps: [{ name: "db test shard", conclusion: "success", durationSeconds: 38 }],
    },
    {
      name: "db-integrity",
      status: "completed",
      conclusion: "success",
      durationSeconds: 108,
      steps: [{ name: "pgTAP", conclusion: "success", durationSeconds: 5 }],
    },
    {
      name: "budget-check",
      status: "in_progress",
      conclusion: null,
      durationSeconds: 0,
      steps: [],
    },
  ];
}

describe("CI duration budgets", () => {
  test("[control:CI-BUDGET-CONFIG] committed budgets.json parses and covers every parallel check.yml job", () => {
    const config = loadRepoBudgets();
    expect(config.runner).toBe("ubuntu-latest");
    for (const jobKey of ["plan", "static", "build", "unit", "db-test", "db-integrity"]) {
      expect(config.jobs[jobKey]).toBeGreaterThan(0);
    }
    expect(config.steps["static/lint"]).toBeLessThanOrEqual(10);
    expect(config.steps["unit/unit test shard"]).toBeLessThanOrEqual(60);
    expect(normalizeJobKey("db-test (4)")).toBe("db-test");
    expect(normalizeJobKey("static")).toBe("static");
  });

  test.each([
    [90, 260, "pass"],
    [91, 260, "fail"],
    [90, 261, "fail"],
  ] as const)(
    "[control:DS408-BUDGET] checks DB shard 8 at %i seconds and a full run at %i seconds",
    (step, wall, expected) => {
      const planSeconds = 30;
      const verdict = evaluateRunBudgets({
        config: loadRepoBudgets(),
        mode: "full",
        jobs: [
          {
            name: "plan",
            status: "completed",
            conclusion: "success",
            durationSeconds: planSeconds,
            steps: [],
          },
          {
            name: "db-test (8)",
            status: "completed",
            conclusion: "success",
            durationSeconds: wall - planSeconds,
            steps: [{ name: "db test shard", conclusion: "success", durationSeconds: step }],
          },
        ],
      });
      expect(verdict.kind).toBe(expected);
    },
  );

  test("[control:CI-BUDGET-EVAL] admits measured compliant runs and fails on exceeded job, step, wall, or empty runs", () => {
    const config = loadRepoBudgets();

    const fullPass = evaluateRunBudgets({ config, mode: "full", jobs: measuredFullRunJobs() });
    expect(fullPass.kind).toBe("pass");
    expect(fullPass.effectiveWallSeconds).toBe(134);
    expect(fullPass.wallBudgetSeconds).toBe(260);

    const slowLint = evaluateRunBudgets({
      config,
      mode: "full",
      jobs: measuredFullRunJobs().map((job) =>
        job.name === "static"
          ? { ...job, steps: [{ name: "lint", conclusion: "success", durationSeconds: 14 }] }
          : job,
      ),
    });
    expect(slowLint.kind).toBe("fail");
    if (slowLint.kind === "fail") {
      expect(slowLint.violations).toContain("step static/lint took 14.0s, exceeding 10s budget");
    }

    const slowDbShard = evaluateRunBudgets({
      config,
      mode: "full",
      jobs: measuredFullRunJobs().map((job) =>
        job.name === "db-test (4)" ? { ...job, durationSeconds: 265 } : job,
      ),
    });
    expect(slowDbShard.kind).toBe("fail");
    if (slowDbShard.kind === "fail") {
      expect(slowDbShard.violations).toContain(
        "job db-test (4) took 265.0s, exceeding 240s budget",
      );
      expect(slowDbShard.violations).toContain(
        "effective critical-path wall time 271.0s exceeded 260s (full) budget",
      );
    }

    const affectedNonDb = evaluateRunBudgets({
      config,
      mode: "affected",
      jobs: [
        { name: "plan", status: "completed", conclusion: "success", durationSeconds: 6, steps: [] },
        {
          name: "static",
          status: "completed",
          conclusion: "success",
          durationSeconds: 45,
          steps: [],
        },
        {
          name: "build",
          status: "completed",
          conclusion: "success",
          durationSeconds: 50,
          steps: [],
        },
        {
          name: "unit (1)",
          status: "completed",
          conclusion: "success",
          durationSeconds: 30,
          steps: [],
        },
        {
          name: "db-test (1)",
          status: "completed",
          conclusion: "skipped",
          durationSeconds: 0,
          steps: [],
        },
        {
          name: "db-integrity",
          status: "completed",
          conclusion: "skipped",
          durationSeconds: 0,
          steps: [],
        },
      ],
    });
    expect(affectedNonDb.kind).toBe("pass");
    expect(affectedNonDb.wallBudgetSeconds).toBe(180);

    const emptyRun = evaluateRunBudgets({ config, mode: "full", jobs: [] });
    expect(emptyRun.kind).toBe("fail");

    const merged = mergeAttemptJobs([
      measuredFullRunJobs(),
      [
        {
          name: "unit (1)",
          status: "completed",
          conclusion: "success",
          durationSeconds: 130,
          steps: [{ name: "unit test shard", conclusion: "success", durationSeconds: 25 }],
        },
        {
          name: "budget-check",
          status: "in_progress",
          conclusion: null,
          durationSeconds: 0,
          steps: [],
        },
      ],
    ]);
    const partialRerun = evaluateRunBudgets({ config, mode: "full", jobs: merged });
    expect(partialRerun.kind).toBe("fail");
    if (partialRerun.kind === "fail") {
      expect(partialRerun.checkedJobs.some((job) => job.name === "static")).toBe(true);
      expect(partialRerun.violations).toContain("job unit (1) took 130.0s, exceeding 120s budget");
    }
  });

  test("[control:CI-BUDGET-WORKFLOW] parses GitHub jobs API timestamps and verifies check.yml wires budget-check into check", () => {
    const parsed = parseGitHubJobsPayload({
      jobs: [
        {
          name: "static",
          status: "completed",
          conclusion: "success",
          started_at: "2026-12-02T12:50:50Z",
          completed_at: "2026-12-02T12:51:38Z",
          steps: [
            {
              name: "lint",
              conclusion: "success",
              started_at: "2026-12-02T12:51:30Z",
              completed_at: "2026-12-02T12:51:31Z",
            },
          ],
        },
      ],
    });
    expect(parsed[0]?.durationSeconds).toBe(48);
    expect(parsed[0]?.steps[0]?.durationSeconds).toBe(1);

    const checkYaml = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(checkYaml).toContain("budget-check:");
    expect(checkYaml).toContain("actions: read");
    expect(checkYaml).toContain("bun tooling/ci/check-budgets.ts");
    expect(checkYaml).toContain("check_job budget-check true");
  });
});
