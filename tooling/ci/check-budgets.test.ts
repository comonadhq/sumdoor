import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { z } from "zod";

import {
  type BudgetConfig,
  evaluateRunBudgets,
  formatSummaryMarkdown,
  mergeAttemptJobs,
  normalizeJobKey,
  type ObservedJob,
  parseBudgetConfig,
  parseGitHubJobsPayload,
  SETUP_ACTIONS,
} from "./check-budgets";

const ROOT = resolve(import.meta.dir, "../..");

const sampledMode = z.enum(["full", "affected"]);
const recordedJob = z.object({
  name: z.string(),
  seconds: z.number(),
  steps: z.record(z.string(), z.number()),
});
const recordedRuns = z.object({
  runs: z.array(z.object({ run: z.number(), commit: z.string(), jobs: z.array(recordedJob) })),
});
const estimatedJobs = z.object({
  estimates: z.record(z.string(), z.object({ seconds: z.number(), basis: z.string() })),
});
const workflow = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      steps: z.array(z.object({ name: z.string().optional(), uses: z.string().optional() })),
    }),
  ),
});

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(resolve(ROOT, path), "utf8"));
}

function loadRepoBudgets(): BudgetConfig {
  return parseBudgetConfig(readJson("tooling/ci/budgets.json"));
}

const CHECKOUT = "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const STACK = "Run ./.github/actions/setup-supabase";

function job(
  name: string,
  durationSeconds: number,
  steps: Readonly<Record<string, number>> = {},
): ObservedJob {
  return {
    name,
    status: "completed",
    conclusion: "success",
    durationSeconds,
    steps: Object.entries(steps).map(([step, seconds]) => ({
      name: step,
      conclusion: "success",
      durationSeconds: seconds,
    })),
  };
}

function measuredFullRunJobs(): readonly ObservedJob[] {
  return [
    job("plan", 6),
    job("static", 48, { "Run ./.github/actions/setup": 24, lint: 1, typecheck: 15 }),
    job("build", 57),
    job("unit (1)", 37, { "unit test shard": 17 }),
    job("unit (3)", 55, { "unit test shard": 43 }),
    job("db-test (1)", 122, { [STACK]: 64, "db test shard": 43 }),
    job("db-test (4)", 128, { [STACK]: 75, "db test shard": 38 }),
    job("db-integrity", 108, { [STACK]: 90, pgTAP: 5 }),
    { ...job("budget-check", 0), status: "in_progress", conclusion: null },
  ];
}

function violationsOf(
  jobs: readonly ObservedJob[],
  mode: "full" | "affected" = "full",
): readonly string[] {
  const verdict = evaluateRunBudgets({ config: loadRepoBudgets(), mode, jobs });
  return verdict.kind === "fail" ? verdict.violations : [];
}

function sampledRuns() {
  const csv = readFileSync(resolve(ROOT, "tooling/ci/fixtures/green-budget-runs.csv"), "utf8");
  const [header = "", ...rows] = csv.trimEnd().split("\n");
  const jobKeys = header.split(",").slice(2);
  return rows.map((row) => {
    const [, mode, ...cells] = row.split(",");
    const jobs = jobKeys.flatMap((key, column) =>
      (cells[column] ?? "")
        .split(" ")
        .filter((work) => work !== "")
        .map((work, shard) => job(`${key} (${shard + 1})`, Number(work))),
    );
    return { mode: sampledMode.parse(mode), jobs };
  });
}

function spread(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (index: number) => sorted[Math.floor(index)] ?? Number.NaN;
  const middle = (sorted.length - 1) / 2;
  return { median: (at(middle) + at(middle + 0.5)) / 2, max: at(sorted.length - 1) };
}

function measureSample() {
  const walls = ["full", "affectedWithDb", "affectedNoDb"] as const;
  const config = {
    ...loadRepoBudgets(),
    effectiveWallSeconds: { full: 0, affectedWithDb: 1, affectedNoDb: 2 },
  };
  const verdicts = sampledRuns().map((run) => evaluateRunBudgets({ config, ...run }));
  const checkedJobs = verdicts.flatMap((verdict) => verdict.checkedJobs);
  return {
    jobs: Object.fromEntries(
      [...new Set(checkedJobs.map((it) => it.budgetKey))].map((key) => [
        key,
        spread(checkedJobs.filter((it) => it.budgetKey === key).map((it) => it.workSeconds)),
      ]),
    ),
    effectiveWallSeconds: Object.fromEntries(
      walls.map((wall, index) => {
        const seconds = verdicts
          .filter((verdict) => verdict.wallBudgetSeconds === index)
          .map((verdict) => verdict.effectiveWallSeconds);
        return [wall, { runs: seconds.length, ...spread(seconds) }];
      }),
    ),
  };
}

describe("CI duration budgets", () => {
  test("[control:CI-BUDGET-CONFIG] committed budgets.json parses and covers every parallel check.yml job", () => {
    const config = loadRepoBudgets();
    expect(config.runner).toBe("ubuntu-latest");
    for (const jobKey of [
      "plan",
      "static",
      "build",
      "unit",
      "db-test",
      "db-integrity",
      "deploy-build",
    ]) {
      expect(config.jobs[jobKey]).toBeGreaterThan(0);
    }
    expect(config.steps["static/lint"]).toBeLessThanOrEqual(10);
    expect(config.steps["unit/unit test shard"]).toBeLessThanOrEqual(60);
    expect(normalizeJobKey("db-test (4)")).toBe("db-test");
    expect(normalizeJobKey("static")).toBe("static");
  });

  test.each([
    [90, 115, "pass"],
    [91, 115, "fail"],
    [90, 116, "fail"],
  ] as const)(
    "[control:DS408-BUDGET] checks DB shard 8 at %i seconds and the work of a full run at %i seconds",
    (step, wall, expected) => {
      const planSeconds = 10;
      const verdict = evaluateRunBudgets({
        config: loadRepoBudgets(),
        mode: "full",
        jobs: [
          job("plan", planSeconds),
          job("db-test (8)", wall - planSeconds, { "db test shard": step }),
        ],
      });
      expect(verdict.kind).toBe(expected);
    },
  );

  test("[control:CI-BUDGET-EVAL] admits measured compliant runs and fails on exceeded job, step, wall, or empty runs", () => {
    const config = loadRepoBudgets();

    const fullPass = evaluateRunBudgets({ config, mode: "full", jobs: measuredFullRunJobs() });
    expect(fullPass.kind).toBe("pass");
    expect(fullPass.effectiveWallSeconds).toBe(64);
    expect(fullPass.wallBudgetSeconds).toBe(115);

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
        "job db-test (4) worked 190.0s, exceeding 110s budget",
      );
      expect(slowDbShard.violations).toContain(
        "effective critical-path work time 196.0s exceeded 115s (full) budget",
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
    expect(affectedNonDb.wallBudgetSeconds).toBe(65);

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
      expect(partialRerun.violations).toContain("job unit (1) worked 130.0s, exceeding 80s budget");
    }
  });

  test("[control:NOISE-REPLAY] the ten recorded red runs fail only for the work steps that were over their limit", () => {
    const { runs } = recordedRuns.parse(readJson("tooling/ci/fixtures/red-budget-runs.json"));
    expect(
      runs.map(({ commit, jobs }) => [
        commit.slice(0, 9),
        violationsOf(jobs.map((recorded) => job(recorded.name, recorded.seconds, recorded.steps))),
      ]),
    ).toEqual([
      [
        "2168585bd",
        [
          "job db-integrity worked 84.0s, exceeding 40s budget",
          "step db-integrity/pgTAP took 79.0s, exceeding 30s budget",
        ],
      ],
      ["88e28c491", []],
      ["620b6bac6", []],
      ["0f9e2033c", []],
      ["be0b27410", ["step db-test (4)/db test shard took 92.0s, exceeding 90s budget"]],
      ["1f883566b", []],
      ["6cb125a23", []],
      ["d73b36fe7", []],
      [
        "90daa1a0a",
        [
          "job db-integrity worked 71.0s, exceeding 40s budget",
          "step db-integrity/pgTAP took 68.0s, exceeding 30s budget",
        ],
      ],
      ["92d7071ec", []],
    ]);
  });

  test("[control:NOISE-WORK] a slow test step, an unknown step and a job with no recorded step count as work", () => {
    const slowed = (extra: Readonly<Record<string, number>>) =>
      violationsOf([
        job("plan", 6),
        job("db-test (1)", 330, { [CHECKOUT]: 196, [STACK]: 74, ...extra }),
      ]);
    expect(slowed({ "db test shard": 60 })).toEqual([]);
    expect(
      violationsOf([
        job("plan", 6),
        job("db-test (1)", 400, { [CHECKOUT]: 196, [STACK]: 74, "db test shard": 130 }),
      ]),
    ).toEqual([
      "job db-test (1) worked 130.0s, exceeding 110s budget",
      "step db-test (1)/db test shard took 130.0s, exceeding 90s budget",
      "effective critical-path work time 136.0s exceeded 115s (full) budget",
    ]);
    for (const unknown of [
      "warm the search index",
      "Run ./.github/actions/setup-search",
      "Run actions/checkout-extra@v1",
      "Post the coverage report",
      "setup-supabase",
    ]) {
      expect(violationsOf([job("static", 60, { [unknown]: 60 })])).toEqual([
        "job static worked 60.0s, exceeding 50s budget",
      ]);
    }
    expect(violationsOf([job("static", 60)])).toEqual([
      "job static worked 60.0s, exceeding 50s budget",
    ]);
  });

  test("[control:NOISE-SETUP] slow setup warns, never fails, and stays in the summary beside the whole duration", () => {
    const verdict = evaluateRunBudgets({
      config: loadRepoBudgets(),
      mode: "full",
      jobs: [
        job("plan", 6),
        job("db-test (3)", 337, {
          "Set up job": 2,
          [CHECKOUT]: 196,
          "Run ./.github/actions/setup": 8,
          [STACK]: 74,
          "db test shard": 53,
          [`Post ${CHECKOUT}`]: 1,
          "Complete job": 1,
        }),
      ],
    });
    expect(verdict.kind).toBe("pass");
    expect(verdict.effectiveWallSeconds).toBe(61);
    expect(verdict.warnings).toEqual([
      "job db-test (3) spent 282.0s on setup, over the 145s warning level",
    ]);
    const summary = formatSummaryMarkdown(verdict, "full");
    expect(summary).toContain("| Job | Whole job | Setup | Work | Work budget | Status |");
    expect(summary).toContain(
      "| `db-test (3)` | 337.0 s | 282.0 s (slow) | 55.0 s | 110 s | pass |",
    );
    expect(
      evaluateRunBudgets({ config: loadRepoBudgets(), mode: "full", jobs: measuredFullRunJobs() })
        .warnings,
    ).toEqual([]);
  });

  test("[control:NOISE-LIMIT] the recorded sample gives each work limit: the maximum plus 10 seconds, rounded up to 5 seconds", () => {
    const sample = measureSample();
    const config = loadRepoBudgets();
    const { estimates } = estimatedJobs.parse(readJson("tooling/ci/budgets.json"));
    expect(readJson("tooling/ci/budgets.json")).toMatchObject({ sample });
    const limits = (measured: Readonly<Record<string, { readonly max: number }>>) =>
      Object.fromEntries(
        Object.entries(measured).map(([key, { max }]) => [key, Math.ceil((max + 10) / 5) * 5]),
      );
    expect(Object.keys(estimates)).toEqual(["deploy-build"]);
    const estimated = Object.entries(estimates).map(([key, { seconds }]) => [key, 2 * seconds]);
    expect({ ...limits(sample.jobs), ...Object.fromEntries(estimated) }).toEqual({
      ...config.jobs,
    });
    expect(limits(sample.effectiveWallSeconds)).toEqual({ ...config.effectiveWallSeconds });
    expect(() => parseBudgetConfig({ ...config, setupWarningSeconds: { plan: 20 } })).toThrow(
      "setupWarningSeconds must define static",
    );
    const withoutDbJobs = (unitSeconds: number) =>
      violationsOf([job("plan", 5), job("unit (1)", unitSeconds)], "affected");
    expect(withoutDbJobs(60)).toEqual([]);
    expect(withoutDbJobs(79)).toEqual([
      "effective critical-path work time 84.0s exceeded 65s (affected) budget",
    ]);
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

    const { jobs } = workflow.parse(Bun.YAML.parse(checkYaml));
    const setupSteps = Object.keys(loadRepoBudgets().jobs).flatMap((name) =>
      (jobs[name]?.steps ?? []).flatMap((step) => {
        const action = step.uses?.split("@")[0] ?? "";
        return SETUP_ACTIONS.has(action) ? [{ action, name: step.name }] : [];
      }),
    );
    expect(new Set(setupSteps.map(({ action }) => action))).toEqual(new Set(SETUP_ACTIONS));
    expect(setupSteps.filter(({ name }) => name !== undefined)).toEqual([]);
  });
});
