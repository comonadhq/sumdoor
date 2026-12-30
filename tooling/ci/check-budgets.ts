import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface StepLimit {
  readonly warn: number;
  readonly fail: number;
}

export interface BudgetConfig {
  readonly version: 1;
  readonly runner: string;
  readonly jobs: Readonly<Record<string, number>>;
  readonly steps: Readonly<Record<string, StepLimit>>;
  readonly effectiveWallSeconds: {
    readonly full: number;
    readonly affectedWithDb: number;
    readonly affectedNoDb: number;
  };
  readonly setupWarningSeconds: Readonly<Record<string, number>>;
}

export interface ObservedStep {
  readonly name: string;
  readonly conclusion: string | null;
  readonly durationSeconds: number | null;
}

export interface ObservedJob {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly durationSeconds: number;
  readonly steps: readonly ObservedStep[];
}

export interface BudgetEvaluationInput {
  readonly config: BudgetConfig;
  readonly mode: "full" | "affected";
  readonly jobs: readonly ObservedJob[];
}

export interface JobTime {
  readonly setupSeconds: number;
  readonly workSeconds: number;
}

export interface JobMeasurement extends JobTime {
  readonly name: string;
  readonly budgetKey: string;
  readonly durationSeconds: number;
  readonly slowSetup: boolean;
  readonly budgetSeconds: number;
}

export interface StepMeasurement {
  readonly jobName: string;
  readonly stepKey: string;
  readonly durationSeconds: number | null;
  readonly limit: StepLimit;
}

export type BudgetEvaluationVerdict =
  | {
      readonly kind: "pass";
      readonly effectiveWallSeconds: number;
      readonly wallBudgetSeconds: number;
      readonly warnings: readonly string[];
      readonly checkedJobs: readonly JobMeasurement[];
      readonly checkedSteps: readonly StepMeasurement[];
    }
  | {
      readonly kind: "fail";
      readonly effectiveWallSeconds: number;
      readonly wallBudgetSeconds: number;
      readonly violations: readonly string[];
      readonly warnings: readonly string[];
      readonly checkedJobs: readonly JobMeasurement[];
      readonly checkedSteps: readonly StepMeasurement[];
    };

export const SETUP_ACTIONS: ReadonlySet<string> = new Set([
  "actions/checkout",
  "oven-sh/setup-bun",
  "./.github/actions/setup",
  "./.github/actions/setup-supabase",
]);
const RUNNER_STEPS: ReadonlySet<string> = new Set(["Set up job", "Complete job"]);
const POST_PREFIX = "Post ";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsePositiveNumberMap(raw: unknown, label: string): Record<string, number> {
  if (!isRecord(raw)) {
    throw new Error(`${label} must be an object`);
  }
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new Error(`${label}.${key} must be a positive finite number`);
    }
    result[key] = value;
  }
  return result;
}

function parseStepLimits(raw: unknown): Record<string, StepLimit> {
  if (!isRecord(raw)) {
    throw new Error("steps must be an object");
  }
  const result: Record<string, StepLimit> = {};
  for (const [key, value] of Object.entries(raw)) {
    const { warn, fail } = parsePositiveNumberMap(value, `steps.${key}`);
    if (warn === undefined || fail === undefined || fail < warn) {
      throw new Error(`steps.${key} must define warn, and fail that is not lower than warn`);
    }
    result[key] = { warn, fail };
  }
  return result;
}

export function parseBudgetConfig(raw: unknown): BudgetConfig {
  if (!isRecord(raw)) {
    throw new Error("budget config must be an object");
  }
  if (raw.version !== 1) {
    throw new Error("budget config version must be 1");
  }
  if (typeof raw.runner !== "string" || raw.runner.length === 0) {
    throw new Error("budget config runner must be a non-empty string");
  }
  const jobs = parsePositiveNumberMap(raw.jobs, "jobs");
  const steps = parseStepLimits(raw.steps);
  const wall = parsePositiveNumberMap(raw.effectiveWallSeconds, "effectiveWallSeconds");
  const full = wall.full;
  const affectedWithDb = wall.affectedWithDb;
  const affectedNoDb = wall.affectedNoDb;
  if (full === undefined || affectedWithDb === undefined || affectedNoDb === undefined) {
    throw new Error("effectiveWallSeconds must define full, affectedWithDb, and affectedNoDb");
  }
  const setupWarningSeconds = parsePositiveNumberMap(
    raw.setupWarningSeconds,
    "setupWarningSeconds",
  );
  const unwarned = Object.keys(jobs).find((key) => setupWarningSeconds[key] === undefined);
  if (unwarned !== undefined) {
    throw new Error(`setupWarningSeconds must define ${unwarned}`);
  }
  return {
    version: 1,
    runner: raw.runner,
    jobs,
    steps,
    effectiveWallSeconds: { full, affectedWithDb, affectedNoDb },
    setupWarningSeconds,
  };
}

export function normalizeJobKey(jobName: string): string {
  return jobName.replace(/\s+\(\d+\)$/, "");
}

function isSetupStep(name: string): boolean {
  if (RUNNER_STEPS.has(name)) return true;
  if (name.startsWith(POST_PREFIX)) return isSetupStep(name.slice(POST_PREFIX.length));
  const action = /^Run ([^@\s]+)(?:@\S+)?$/.exec(name)?.[1];
  return action !== undefined && SETUP_ACTIONS.has(action);
}

export function splitJobTime(job: ObservedJob): JobTime {
  const setupSeconds = job.steps
    .filter((step) => isSetupStep(step.name))
    .reduce((total, step) => total + (step.durationSeconds ?? 0), 0);
  return { setupSeconds, workSeconds: Math.max(0, job.durationSeconds - setupSeconds) };
}

function stepTimes(job: ObservedJob, name: string): readonly (number | null)[] {
  const found = job.steps.filter((step) => step.name === name);
  if (found.length === 0) return [null];
  return found
    .filter(({ conclusion }) => conclusion !== "skipped")
    .map(({ durationSeconds }) => durationSeconds);
}

function durationBetween(startIso: unknown, endIso: unknown): number | null {
  if (typeof startIso !== "string" || typeof endIso !== "string") return null;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return (endMs - startMs) / 1000;
}

export function parseGitHubJobsPayload(raw: unknown): readonly ObservedJob[] {
  if (!isRecord(raw) || !Array.isArray(raw.jobs)) {
    throw new Error("GitHub jobs payload must contain a jobs array");
  }
  const observed: ObservedJob[] = [];
  for (const item of raw.jobs) {
    if (!isRecord(item) || typeof item.name !== "string" || typeof item.status !== "string") {
      continue;
    }
    const conclusion = typeof item.conclusion === "string" ? item.conclusion : null;
    const rawSteps = Array.isArray(item.steps) ? item.steps : [];
    const steps: ObservedStep[] = [];
    for (const rawStep of rawSteps) {
      if (!isRecord(rawStep) || typeof rawStep.name !== "string") continue;
      steps.push({
        name: rawStep.name,
        conclusion: typeof rawStep.conclusion === "string" ? rawStep.conclusion : null,
        durationSeconds: durationBetween(rawStep.started_at, rawStep.completed_at),
      });
    }
    observed.push({
      name: item.name,
      status: item.status,
      conclusion,
      durationSeconds: durationBetween(item.started_at, item.completed_at) ?? 0,
      steps,
    });
  }
  return observed;
}

export function evaluateRunBudgets(input: BudgetEvaluationInput): BudgetEvaluationVerdict {
  const violations: string[] = [];
  const warnings: string[] = [];
  const checkedJobs: JobMeasurement[] = [];
  const checkedSteps: StepMeasurement[] = [];

  let planMax = 0;
  let staticMax = 0;
  let buildMax = 0;
  let unitMax = 0;
  let dbTestMax = 0;
  let dbIntegrityMax = 0;
  let ranDbJob = false;

  for (const job of input.jobs) {
    if (job.conclusion === "skipped" || job.status !== "completed") continue;
    const budgetKey = normalizeJobKey(job.name);
    const jobBudget = input.config.jobs[budgetKey];
    if (jobBudget === undefined) continue;

    const { setupSeconds, workSeconds } = splitJobTime(job);
    const setupWarning = input.config.setupWarningSeconds[budgetKey];
    const slowSetup = setupWarning !== undefined && setupSeconds > setupWarning;
    checkedJobs.push({
      name: job.name,
      budgetKey,
      durationSeconds: job.durationSeconds,
      setupSeconds,
      workSeconds,
      slowSetup,
      budgetSeconds: jobBudget,
    });

    if (slowSetup) {
      warnings.push(
        `job ${job.name} spent ${setupSeconds.toFixed(1)}s on setup, over the ${setupWarning}s warning level`,
      );
    }
    if (workSeconds > jobBudget) {
      warnings.push(
        `job ${job.name} worked ${workSeconds.toFixed(1)}s, exceeding ${jobBudget}s budget`,
      );
    }

    if (budgetKey === "plan") planMax = Math.max(planMax, workSeconds);
    if (budgetKey === "static") staticMax = Math.max(staticMax, workSeconds);
    if (budgetKey === "build") buildMax = Math.max(buildMax, workSeconds);
    if (budgetKey === "unit") unitMax = Math.max(unitMax, workSeconds);
    if (budgetKey === "db-test") {
      ranDbJob = true;
      dbTestMax = Math.max(dbTestMax, workSeconds);
    }
    if (budgetKey === "db-integrity") {
      ranDbJob = true;
      dbIntegrityMax = Math.max(dbIntegrityMax, workSeconds);
    }

    const untimed: string[] = [];
    for (const [stepKey, limit] of Object.entries(input.config.steps)) {
      if (!stepKey.startsWith(`${budgetKey}/`)) continue;
      const name = stepKey.slice(budgetKey.length + 1);
      for (const durationSeconds of stepTimes(job, name)) {
        checkedSteps.push({ jobName: job.name, stepKey, durationSeconds, limit });
        if (durationSeconds === null) {
          untimed.push(name);
          continue;
        }
        const took = `step ${job.name}/${name} took ${durationSeconds.toFixed(1)}s`;
        if (durationSeconds > limit.fail) {
          violations.push(`${took}, exceeding ${limit.fail}s hard limit`);
        } else if (durationSeconds > limit.warn) {
          warnings.push(`${took}, over the ${limit.warn}s warning level`);
        }
      }
    }
    if (untimed.length > 0) {
      warnings.push(
        `job ${job.name} shows no usable time for ${untimed.join(", ")}: hard limit not checked`,
      );
    }
  }

  const wallBudgetSeconds =
    input.mode === "full"
      ? input.config.effectiveWallSeconds.full
      : ranDbJob
        ? input.config.effectiveWallSeconds.affectedWithDb
        : input.config.effectiveWallSeconds.affectedNoDb;

  const effectiveWallSeconds = Math.max(
    staticMax,
    buildMax,
    planMax + Math.max(unitMax, dbTestMax, dbIntegrityMax),
  );

  if (checkedJobs.length === 0) {
    violations.push("no completed budgeted jobs were observed for this run");
  }

  if (effectiveWallSeconds > wallBudgetSeconds) {
    warnings.push(
      `effective critical-path work time ${effectiveWallSeconds.toFixed(1)}s exceeded ${wallBudgetSeconds}s (${input.mode}) budget`,
    );
  }

  if (violations.length === 0) {
    return {
      kind: "pass",
      effectiveWallSeconds,
      wallBudgetSeconds,
      warnings,
      checkedJobs,
      checkedSteps,
    };
  }
  return {
    kind: "fail",
    effectiveWallSeconds,
    wallBudgetSeconds,
    violations,
    warnings,
    checkedJobs,
    checkedSteps,
  };
}

function parseArg(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

export function mergeAttemptJobs(
  attempts: readonly (readonly ObservedJob[])[],
): readonly ObservedJob[] {
  const latestByName = new Map<string, ObservedJob>();
  for (const jobs of attempts) {
    for (const job of jobs) {
      latestByName.set(job.name, job);
    }
  }
  return [...latestByName.values()];
}

async function fetchAttemptJobs(
  repo: string,
  runId: string,
  attempt: number,
  token: string,
): Promise<readonly ObservedJob[]> {
  const allJobs: ObservedJob[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const url = `https://api.github.com/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`;
    const response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub jobs API returned HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    const pageJobs = parseGitHubJobsPayload(payload);
    allJobs.push(...pageJobs);
    if (pageJobs.length < 100) break;
  }
  return allJobs;
}

async function fetchRunJobs(
  repo: string,
  runId: string,
  attempt: string,
  token: string,
): Promise<readonly ObservedJob[]> {
  const maxAttempt = Number.parseInt(attempt, 10);
  if (!Number.isInteger(maxAttempt) || maxAttempt < 1) {
    throw new Error(`Invalid attempt number: ${attempt}`);
  }
  const attempts: (readonly ObservedJob[])[] = [];
  for (let current = 1; current <= maxAttempt; current += 1) {
    attempts.push(await fetchAttemptJobs(repo, runId, current, token));
  }
  return mergeAttemptJobs(attempts);
}

function stepStatus(seconds: number | null, { warn, fail }: StepLimit): "pass" | "WARN" | "FAIL" {
  if (seconds === null) return "WARN";
  if (seconds > fail) return "FAIL";
  return seconds > warn ? "WARN" : "pass";
}

export function formatSummaryMarkdown(verdict: BudgetEvaluationVerdict, mode: string): string {
  const slowPath = verdict.effectiveWallSeconds > verdict.wallBudgetSeconds ? " (WARN)" : "";
  const lines = [
    `## CI Duration Budgets (${mode} mode)`,
    "",
    `Effective critical path of work: **${verdict.effectiveWallSeconds.toFixed(1)} s** / ${verdict.wallBudgetSeconds} s budget${slowPath}`,
    "",
    "Work is the whole job less checkout, tool, dependency and Supabase setup and the runner's own steps. A job or a critical path over its budget gives a warning. Only a step over its hard limit fails the run.",
    "",
    "| Job | Whole job | Setup | Work | Work budget | Status |",
    "|---|---:|---:|---:|---:|---|",
  ];
  for (const job of verdict.checkedJobs) {
    const status = job.workSeconds <= job.budgetSeconds ? "pass" : "WARN";
    const setup = `${job.setupSeconds.toFixed(1)} s${job.slowSetup ? " (slow)" : ""}`;
    lines.push(
      `| \`${job.name}\` | ${job.durationSeconds.toFixed(1)} s | ${setup} | ${job.workSeconds.toFixed(1)} s | ${job.budgetSeconds} s | ${status} |`,
    );
  }
  if (verdict.checkedSteps.length > 0) {
    lines.push(
      "",
      "| Step | Duration | Warning level | Hard limit | Status |",
      "|---|---:|---:|---:|---|",
    );
    for (const { jobName, stepKey, durationSeconds, limit } of verdict.checkedSteps) {
      const time = durationSeconds === null ? "no time" : `${durationSeconds.toFixed(1)} s`;
      const status = stepStatus(durationSeconds, limit);
      lines.push(
        `| \`${jobName}/${stepKey.split("/")[1]}\` | ${time} | ${limit.warn} s | ${limit.fail} s | ${status} |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const repo = parseArg(args, "--repo");
  const runId = parseArg(args, "--run-id");
  const attempt = parseArg(args, "--attempt") ?? "1";
  const modeArg = parseArg(args, "--mode") ?? "full";
  const configPath = parseArg(args, "--config") ?? resolve(import.meta.dir, "budgets.json");

  if (!repo || !runId) {
    console.error(
      "Usage: bun tooling/ci/check-budgets.ts --repo owner/name --run-id <id> --attempt <n> --mode <full|affected>",
    );
    process.exit(1);
  }
  if (modeArg !== "full" && modeArg !== "affected") {
    console.error(`Invalid --mode value: ${modeArg}`);
    process.exit(1);
  }
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error("GITHUB_TOKEN is required to read workflow job durations");
    process.exit(1);
  }

  const config = parseBudgetConfig(JSON.parse(readFileSync(configPath, "utf8")));
  const jobs = await fetchRunJobs(repo, runId, attempt, token);
  const verdict = evaluateRunBudgets({ config, mode: modeArg, jobs });

  const markdown = formatSummaryMarkdown(verdict, modeArg);
  console.log(markdown);

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    appendFileSync(summaryFile, `${markdown}\n`);
  }

  for (const warning of verdict.warnings) {
    console.log(`::warning::CI duration: ${warning}`);
  }
  if (verdict.kind === "fail") {
    for (const violation of verdict.violations) {
      console.error(`::error::CI budget violation: ${violation}`);
    }
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
