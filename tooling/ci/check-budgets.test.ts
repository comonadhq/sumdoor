import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
const sampledSeconds = z
  .string()
  .regex(/^(?:\d+(?: \d+)*)?$/)
  .transform((cell) => (cell === "" ? [] : cell.split(" ").map(Number)));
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
      name: z.string().optional(),
      steps: z.array(
        z.object({
          name: z.string().optional(),
          uses: z.string().optional(),
          run: z.string().optional(),
        }),
      ),
    }),
  ),
});

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(resolve(ROOT, path), "utf8"));
}

function readFixture(name: string): string {
  return readFileSync(resolve(ROOT, "tooling/ci/fixtures", name), "utf8");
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

const at = (seconds: number | null) =>
  seconds === null ? null : new Date(seconds * 1000).toISOString();

function apiPayload(jobs: readonly ObservedJob[]) {
  return {
    jobs: jobs.map(({ durationSeconds, steps, ...rest }) => ({
      ...rest,
      started_at: at(0),
      completed_at: at(durationSeconds),
      steps: steps.map(({ name, conclusion, durationSeconds: seconds }) => ({
        name,
        conclusion,
        started_at: at(0),
        completed_at: at(seconds),
      })),
    })),
  };
}

function stepJob(stepKey: string, seconds: number, shard = 1): ObservedJob {
  const [jobKey = "", step = ""] = stepKey.split("/");
  return job(`${jobKey} (${shard})`, seconds, { [step]: seconds });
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

function judge(jobs: readonly ObservedJob[], mode: "full" | "affected" = "full") {
  const verdict = evaluateRunBudgets({ config: loadRepoBudgets(), mode, jobs });
  return {
    violations: verdict.kind === "fail" ? verdict.violations : [],
    warnings: verdict.warnings,
  };
}

function sampledRows(
  csv: string,
  labels: number,
  jobOf: (key: string, seconds: number, shard: number) => ObservedJob,
) {
  const [header = "", ...rows] = csv.trimEnd().split("\n");
  const keys = header.split(",").slice(labels);
  return rows.map((row) => {
    const cells = row.split(",");
    const seconds = z.array(sampledSeconds).length(keys.length).parse(cells.slice(labels));
    const jobs = keys.flatMap((key, column) =>
      (seconds[column] ?? []).map((value, shard) => jobOf(key, value, shard + 1)),
    );
    return { labels: cells.slice(0, labels), jobs };
  });
}

function sampledRuns(csv: string) {
  return sampledRows(csv, 2, (key, work, shard) => job(`${key} (${shard})`, work)).map(
    ({ labels, jobs }) => ({ mode: sampledMode.parse(labels[1]), jobs }),
  );
}

function sampledStepRuns() {
  return sampledRows(readFixture("step-budget-runs.csv"), 1, stepJob).map(({ jobs }) => jobs);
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
  const verdicts = sampledRuns(readFixture("green-budget-runs.csv")).map((run) =>
    evaluateRunBudgets({ config, ...run }),
  );
  const checkedJobs = verdicts.flatMap((verdict) => verdict.checkedJobs);
  const stepRuns = sampledStepRuns().map((jobs) =>
    evaluateRunBudgets({ config, mode: "full", jobs }).checkedSteps.flatMap(
      ({ stepKey, durationSeconds }) =>
        durationSeconds === null ? [] : [{ key: stepKey, seconds: durationSeconds }],
    ),
  );
  return {
    jobs: Object.fromEntries(
      [...new Set(checkedJobs.map((it) => it.budgetKey))].map((key) => [
        key,
        spread(checkedJobs.filter((it) => it.budgetKey === key).map((it) => it.workSeconds)),
      ]),
    ),
    steps: Object.fromEntries(
      Object.keys(config.steps).map((key) => {
        const measured = stepRuns
          .map((steps) => steps.filter((step) => step.key === key).map(({ seconds }) => seconds))
          .filter((seconds) => seconds.length > 0);
        return [key, { runs: measured.length, ...spread(measured.flat()) }];
      }),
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
    expect(Object.entries(config.steps).map(([key, { warn }]) => [key, warn])).toEqual([
      ["static/lint", 10],
      ["static/typecheck", 60],
      ["unit/unit test shard", 60],
      ["db-test/db test shard", 90],
      ["db-integrity/pgTAP", 30],
    ]);
    for (const lint of [10, { warn: 10 }, { fail: 15 }, { warn: 10, fail: 9 }]) {
      expect(() => parseBudgetConfig({ ...config, steps: { "static/lint": lint } })).toThrow(
        "steps.static/lint",
      );
    }
    expect(normalizeJobKey("db-test (4)")).toBe("db-test");
    expect(normalizeJobKey("static")).toBe("static");
  });

  test.each([
    [90, 115, "pass", 0],
    [91, 115, "pass", 1],
    [90, 116, "pass", 1],
    [180, 195, "pass", 3],
    [181, 196, "fail", 2],
  ] as const)(
    "[control:DS408-BUDGET] checks DB shard 8 at %i seconds and the work of a full run at %i seconds: %s with %i warnings",
    (step, wall, expected, warnings) => {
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
      expect(verdict.warnings).toHaveLength(warnings);
    },
  );

  test("[control:CI-BUDGET-EVAL] admits measured compliant runs, warns on an exceeded job or wall, and fails on a step over its hard limit or an empty run", () => {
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
          ? { ...job, steps: [{ name: "lint", conclusion: "success", durationSeconds: 21 }] }
          : job,
      ),
    });
    expect(slowLint.kind).toBe("fail");
    if (slowLint.kind === "fail") {
      expect(slowLint.violations).toEqual([
        "step static/lint took 21.0s, exceeding 20s hard limit",
      ]);
    }

    const slowDbShard = evaluateRunBudgets({
      config,
      mode: "full",
      jobs: measuredFullRunJobs().map((job) =>
        job.name === "db-test (4)" ? { ...job, durationSeconds: 265 } : job,
      ),
    });
    expect(slowDbShard.kind).toBe("pass");
    expect(slowDbShard.warnings).toEqual([
      "job db-test (4) worked 190.0s, exceeding 110s budget",
      "effective critical-path work time 196.0s exceeded 115s (full) budget",
    ]);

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
    expect(affectedNonDb.wallBudgetSeconds).toBe(90);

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
    expect(partialRerun.checkedJobs.some((job) => job.name === "static")).toBe(true);
    expect(partialRerun.warnings).toContain("job unit (1) worked 130.0s, exceeding 80s budget");
  });

  test("[control:NOISE-REPLAY] each of the twelve recorded red runs passes and keeps the warnings of its slow work", () => {
    const { runs } = recordedRuns.parse(readJson("tooling/ci/fixtures/red-budget-runs.json"));
    const verdicts = runs.map(({ commit, jobs }) => ({
      commit: commit.slice(0, 9),
      ...judge(jobs.map((recorded) => job(recorded.name, recorded.seconds, recorded.steps))),
    }));
    expect(verdicts).toHaveLength(12);
    expect(verdicts.flatMap(({ violations }) => violations)).toEqual([]);
    expect(
      verdicts.flatMap(({ commit, warnings }) =>
        warnings.filter((line) => !line.includes("on setup")).map((line) => [commit, line]),
      ),
    ).toEqual([
      ["2168585bd", "job db-integrity worked 84.0s, exceeding 40s budget"],
      ["2168585bd", "step db-integrity/pgTAP took 79.0s, over the 30s warning level"],
      ["08e1526cc", "job unit (1) worked 108.0s, exceeding 80s budget"],
      ["08e1526cc", "step unit (1)/unit test shard took 104.0s, over the 60s warning level"],
      ["be0b27410", "step db-test (4)/db test shard took 92.0s, over the 90s warning level"],
      ["90daa1a0a", "job db-integrity worked 71.0s, exceeding 40s budget"],
      ["90daa1a0a", "step db-integrity/pgTAP took 68.0s, over the 30s warning level"],
      ["c1bd7eab1", "job static worked 53.0s, exceeding 50s budget"],
    ]);
    expect(verdicts.at(-1)?.warnings).toHaveLength(1);
  });

  test("[control:NOISE-REPLAY-STEPS] each recorded run of the step sample passes, and 18 of the 251 runs have a slow step", () => {
    const runs = sampledStepRuns();
    expect(runs).toHaveLength(251);
    for (const mode of ["full", "affected"] as const) {
      const verdicts = runs.map((jobs) => judge(jobs, mode));
      expect(verdicts.flatMap(({ violations }) => violations)).toEqual([]);
      expect(
        verdicts.filter(({ warnings }) => warnings.some((line) => line.startsWith("step "))),
      ).toHaveLength(18);
    }
  });

  test.each(
    Object.entries(loadRepoBudgets().steps).flatMap(([stepKey, limit]) =>
      (["full", "affected"] as const).map((mode) => ({ stepKey, mode, ...limit })),
    ),
  )(
    "[control:NOISE-STEP] $stepKey in $mode mode, warning level $warn, hard limit $fail",
    ({ stepKey, mode, warn, fail }) => {
      const stepLines = (seconds: number) => {
        const { violations, warnings } = judge([stepJob(stepKey, seconds)], mode);
        return { violations, warnings: warnings.filter((line) => line.startsWith("step ")) };
      };
      const label = stepKey.replace("/", " (1)/");
      expect(stepLines(warn)).toEqual({ violations: [], warnings: [] });
      expect(stepLines(fail)).toEqual({
        violations: [],
        warnings: [`step ${label} took ${fail}.0s, over the ${warn}s warning level`],
      });
      expect(stepLines(fail + 1)).toEqual({
        violations: [`step ${label} took ${fail + 1}.0s, exceeding ${fail}s hard limit`],
        warnings: [],
      });
    },
  );

  test("[control:NOISE-STEP-TIME] a completed job with no usable time for a budgeted step gives one warning, and no 0.0 s pass", () => {
    const untimed = { name: "db test shard", conclusion: "success", durationSeconds: null };
    for (const steps of [[], [untimed]]) {
      const verdict = evaluateRunBudgets({
        config: loadRepoBudgets(),
        mode: "affected",
        jobs: parseGitHubJobsPayload(apiPayload([{ ...job("db-test (5)", 100), steps }])),
      });
      expect(verdict.kind).toBe("pass");
      expect(verdict.warnings).toEqual([
        "job db-test (5) shows no usable time for db test shard: hard limit not checked",
      ]);
      expect(formatSummaryMarkdown(verdict, "affected")).toContain(
        "| `db-test (5)/db test shard` | no time | 90 s | 180 s | WARN |",
      );
    }
    expect(judge([job("static", 40)]).warnings).toEqual([
      "job static shows no usable time for lint, typecheck: hard limit not checked",
    ]);
    const skipped = { name: "pgTAP", conclusion: "skipped", durationSeconds: null };
    expect(judge([{ ...job("db-integrity", 9), steps: [skipped] }]).warnings).toEqual([]);
  });

  test("[control:NOISE-WORK] a slow test step, an unknown step and a job with no recorded step count as work", () => {
    const slowSetup = "job db-test (1) spent 270.0s on setup, over the 145s warning level";
    const shardOf = (seconds: number) =>
      judge([
        job("plan", 6),
        job("db-test (1)", 270 + seconds, {
          [CHECKOUT]: 196,
          [STACK]: 74,
          "db test shard": seconds,
        }),
      ]);
    expect(shardOf(60)).toEqual({ violations: [], warnings: [slowSetup] });
    expect(shardOf(190)).toEqual({
      violations: ["step db-test (1)/db test shard took 190.0s, exceeding 180s hard limit"],
      warnings: [
        slowSetup,
        "job db-test (1) worked 190.0s, exceeding 110s budget",
        "effective critical-path work time 196.0s exceeded 115s (full) budget",
      ],
    });
    const slowStatic = "job static worked 60.0s, exceeding 50s budget";
    const staticOf = (steps: Readonly<Record<string, number>>) =>
      judge([job("static", 60, { lint: 0, typecheck: 0, ...steps })]);
    for (const unknown of [
      "warm the search index",
      "Run ./.github/actions/setup-search",
      "Run actions/checkout-extra@v1",
      "Post the coverage report",
      "setup-supabase",
    ]) {
      expect(staticOf({ [unknown]: 60 })).toEqual({ violations: [], warnings: [slowStatic] });
    }
    for (const main of ["change-proof", "cache licenses tarball metadata"]) {
      expect(staticOf({ [main]: 2, [`Post ${main}`]: 58 })).toEqual({
        violations: [],
        warnings: [slowStatic],
      });
    }
    expect(judge([job("static", 60)]).warnings).toContain(slowStatic);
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
    expect(judge(measuredFullRunJobs()).warnings).toEqual([]);
  });

  test("[control:NOISE-LEVEL] a slow job and a slow critical path are marked in the summary, warn and never fail", () => {
    const jobs = [job("plan", 6), job("build", 900)];
    for (const [mode, budget] of [
      ["full", 115],
      ["affected", 90],
    ] as const) {
      const verdict = evaluateRunBudgets({ config: loadRepoBudgets(), mode, jobs });
      expect(verdict.kind).toBe("pass");
      expect(verdict.warnings).toEqual([
        "job build worked 900.0s, exceeding 90s budget",
        `effective critical-path work time 900.0s exceeded ${budget}s (${mode}) budget`,
      ]);
      const summary = formatSummaryMarkdown(verdict, mode);
      expect(summary).toContain(`**900.0 s** / ${budget} s budget (WARN)`);
      expect(summary).toContain("| `build` | 900.0 s | 0.0 s | 900.0 s | 90 s | WARN |");
      expect(summary).toContain("| `plan` | 6.0 s | 0.0 s | 6.0 s | 20 s | pass |");
    }
  });

  test("[control:NOISE-STEP-SUMMARY] the summary shows both numbers of a step and marks it", () => {
    const verdict = evaluateRunBudgets({
      config: loadRepoBudgets(),
      mode: "full",
      jobs: [90, 91, 181].map((seconds, index) =>
        stepJob("db-test/db test shard", seconds, index + 1),
      ),
    });
    const summary = formatSummaryMarkdown(verdict, "full");
    expect(summary).toContain("| Step | Duration | Warning level | Hard limit | Status |");
    expect(summary).toContain("| `db-test (1)/db test shard` | 90.0 s | 90 s | 180 s | pass |");
    expect(summary).toContain("| `db-test (2)/db test shard` | 91.0 s | 90 s | 180 s | WARN |");
    expect(summary).toContain("| `db-test (3)/db test shard` | 181.0 s | 90 s | 180 s | FAIL |");
  });

  test("[control:NOISE-LIMIT] the recorded samples give each work limit and each hard step limit, and no wall limit is lower than a job that each run does in full", () => {
    const sample = measureSample();
    const config = loadRepoBudgets();
    const { estimates } = estimatedJobs.parse(readJson("tooling/ci/budgets.json"));
    expect(readJson("tooling/ci/budgets.json")).toMatchObject({ sample });
    const limits = (measured: Readonly<Record<string, { readonly max: number }>>, floor = 0) =>
      Object.fromEntries(
        Object.entries(measured).map(([key, { max }]) => [
          key,
          Math.max(floor, Math.ceil((max + 10) / 5) * 5),
        ]),
      );
    const inEachRun = ["static", "build"].map(
      (key) => config.jobs[key] ?? Number.POSITIVE_INFINITY,
    );
    expect(Object.keys(estimates)).toEqual(["deploy-build"]);
    const estimated = Object.entries(estimates).map(([key, { seconds }]) => [key, 2 * seconds]);
    expect({ ...limits(sample.jobs), ...Object.fromEntries(estimated) }).toEqual({
      ...config.jobs,
    });
    const fromStepSample = limits(sample.steps);
    expect(Object.entries(config.steps).map(([key, { fail }]) => [key, fail])).toEqual(
      Object.entries(config.steps).map(([key, { warn }]) => [
        key,
        Math.max(2 * warn, fromStepSample[key] ?? Number.NaN),
      ]),
    );
    expect(limits(sample.effectiveWallSeconds, Math.max(...inEachRun))).toEqual({
      ...config.effectiveWallSeconds,
    });
    expect(() => parseBudgetConfig({ ...config, setupWarningSeconds: { plan: 20 } })).toThrow(
      "setupWarningSeconds must define static",
    );
    const withoutDbJobs = (planSeconds: number, unitSeconds: number, buildSeconds: number) =>
      judge(
        [
          job("plan", planSeconds),
          job("unit (1)", unitSeconds, { "unit test shard": 11 }),
          job("build", buildSeconds),
        ],
        "affected",
      ).warnings;
    expect(withoutDbJobs(5, 11, 79)).toEqual([]);
    expect(withoutDbJobs(15, 80, 51)).toEqual([
      "effective critical-path work time 95.0s exceeded 90s (affected) budget",
    ]);
  });

  test("a sample row with a cell that is no whole number, or with a wrong number of cells, stops the test", () => {
    const sampled = (row: string) => () => sampledRuns(`run,mode,plan,unit\n${row}\n`);
    expect(sampled("1,affected,3,31 40")()).toHaveLength(1);
    expect(sampled("1,affected,3,")()).toHaveLength(1);
    for (const row of [
      "1,full,3,31 4O",
      "1,full,3,-4",
      "1,full,3,4.5",
      "1,full,3",
      "1,full,3,4,5",
    ]) {
      expect(sampled(row)).toThrow();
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

    const { jobs } = workflow.parse(Bun.YAML.parse(checkYaml));
    const displayNames = Object.keys(loadRepoBudgets().jobs).flatMap(
      (key) => jobs[key]?.name ?? [],
    );
    expect(displayNames).toEqual([]);
    const commands = (jobs["budget-check"]?.steps ?? []).flatMap(({ run }) => run ?? []);
    expect(commands).toEqual([
      'bun tooling/ci/check-budgets.ts --repo "$REPO" --run-id "$RUN_ID" --attempt "$RUN_ATTEMPT" --mode "$PLAN_MODE"',
    ]);
    const workflowSteps = Object.entries(jobs).flatMap(([key, { steps }]) =>
      steps.map(({ name }) => `${key}/${name}`),
    );
    expect(workflowSteps).toEqual(expect.arrayContaining(Object.keys(loadRepoBudgets().steps)));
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

describe("the budget command", () => {
  const root = mkdtempSync(join(tmpdir(), "check-budgets-"));
  const preload = join(root, "fetch.ts");
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    preload,
    `globalThis.fetch = async (url) =>
  Response.json(
    new URL(url).pathname === "/repos/owner/name/actions/runs/1/attempts/2/jobs"
      ? JSON.parse(process.env.LAST_ATTEMPT)
      : { jobs: [] },
  );
`,
  );

  const command = (jobs: readonly ObservedJob[]) => {
    const flags = ["--repo", "owner/name", "--run-id", "1", "--attempt", "2", "--mode", "full"];
    const run = spawnSync(
      process.execPath,
      ["--preload", preload, resolve(import.meta.dir, "check-budgets.ts"), ...flags],
      {
        encoding: "utf8",
        env: { GITHUB_TOKEN: "none", LAST_ATTEMPT: JSON.stringify(apiPayload(jobs)) },
      },
    );
    const annotations = `${run.stdout}${run.stderr}`
      .split("\n")
      .filter((line) => line.startsWith("::"));
    return { code: run.status, annotations };
  };

  test("[control:NOISE-COMMAND] exits 1 with one error for a step over its hard limit, and exits 0 with one warning for a slow job", () => {
    expect(command([job("static", 36, { lint: 21, typecheck: 10 })])).toEqual({
      code: 1,
      annotations: [
        "::error::CI budget violation: step static/lint took 21.0s, exceeding 20s hard limit",
      ],
    });
    expect(command([job("static", 53, { lint: 0, typecheck: 20 })])).toEqual({
      code: 0,
      annotations: ["::warning::CI duration: job static worked 53.0s, exceeding 50s budget"],
    });
  });
});
