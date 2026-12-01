export type WorkflowYaml = string;

export type CheckWorkflowVerdict =
  | { readonly ok: true; readonly parallelJobs: readonly string[] }
  | { readonly ok: false; readonly violations: readonly string[] };

const REQUIRED_PARALLEL_JOBS = ["static", "build", "unit", "db-app", "db-schema"] as const;
const DB_EXCLUDED_PACKAGES = ["@sumdoor/api", "@sumdoor/db", "@sumdoor/jobs-worker"] as const;
const DB_EXCLUDED_TOOLING_FILES = [
  "tooling/stack/schema-drift.test.ts",
  "tooling/stack/db-types.test.ts",
  "tooling/contract/mcp-handshake.test.ts",
  "tooling/auth/mint-user.test.ts",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stringList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return [];
}

function stepRuns(job: Record<string, unknown>): string[] {
  const steps = Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
  return steps.map((step) => (typeof step.run === "string" ? step.run : ""));
}

function hasContinueOnError(node: Record<string, unknown>): boolean {
  if (node["continue-on-error"] === true) return true;
  const steps = Array.isArray(node.steps) ? node.steps.filter(isRecord) : [];
  return steps.some((step) => step["continue-on-error"] === true);
}

export function verifyCheckWorkflow(yamlText: WorkflowYaml): CheckWorkflowVerdict {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(yamlText);
  } catch {
    return { ok: false, violations: ["invalid workflow YAML"] };
  }
  if (!isRecord(parsed)) {
    return { ok: false, violations: ["workflow root is not a mapping"] };
  }

  const violations: string[] = [];

  const onBlock = isRecord(parsed.on) ? parsed.on : undefined;
  if (!onBlock || !("pull_request" in onBlock)) {
    violations.push("workflow must trigger on pull_request");
  }
  if (!onBlock || !("merge_group" in onBlock)) {
    violations.push("workflow must trigger on merge_group");
  }
  const push = onBlock && isRecord(onBlock.push) ? onBlock.push : undefined;
  const pushBranches = push ? stringList(push.branches) : [];
  if (!pushBranches.includes("main")) {
    violations.push("workflow must trigger on push to main");
  }

  const concurrency = isRecord(parsed.concurrency) ? parsed.concurrency : undefined;
  const cancelExpr = concurrency ? concurrency["cancel-in-progress"] : undefined;
  if (cancelExpr === true) {
    violations.push(
      "concurrency must not unconditionally cancel default-branch or merge_group runs",
    );
  } else if (
    typeof cancelExpr !== "string" ||
    !cancelExpr.includes("github.event_name == 'pull_request'")
  ) {
    violations.push("concurrency cancel-in-progress must apply only to pull_request");
  }

  const jobs = isRecord(parsed.jobs) ? parsed.jobs : undefined;
  if (!jobs) {
    return { ok: false, violations: [...violations, "workflow declares no jobs mapping"] };
  }

  for (const [jobName, rawJob] of Object.entries(jobs)) {
    if (!isRecord(rawJob)) {
      violations.push(`job ${jobName} is not a mapping`);
      continue;
    }
    if (hasContinueOnError(rawJob)) {
      violations.push(`job ${jobName} must not set continue-on-error`);
    }
  }

  for (const jobName of REQUIRED_PARALLEL_JOBS) {
    const job = jobs[jobName];
    if (!isRecord(job)) {
      violations.push(`missing required parallel job ${jobName}`);
      continue;
    }
    if (stringList(job.needs).length > 0) {
      violations.push(`parallel job ${jobName} must not wait on another job`);
    }
  }

  const aggregator = isRecord(jobs.check) ? jobs.check : undefined;
  if (!aggregator) {
    violations.push("missing required aggregator job check");
  } else {
    const needs = new Set(stringList(aggregator.needs));
    for (const jobName of REQUIRED_PARALLEL_JOBS) {
      if (!needs.has(jobName)) {
        violations.push(`check aggregator must need ${jobName}`);
      }
    }
    const cond = typeof aggregator.if === "string" ? aggregator.if : "";
    if (!cond.includes("always()") || !cond.includes("!cancelled()")) {
      violations.push("check aggregator must use always() && !cancelled()");
    }
  }

  const dbAppRuns = isRecord(jobs["db-app"]) ? stepRuns(jobs["db-app"]).join("\n") : "";
  const dbSchemaRuns = isRecord(jobs["db-schema"]) ? stepRuns(jobs["db-schema"]).join("\n") : "";
  const dbCombinedRuns = `${dbAppRuns}\n${dbSchemaRuns}`;

  for (const pkg of DB_EXCLUDED_PACKAGES) {
    if (!dbAppRuns.includes(`--filter=${pkg}`)) {
      violations.push(`db-app must execute excluded DB package ${pkg}`);
    }
  }

  for (const file of DB_EXCLUDED_TOOLING_FILES) {
    if (!dbCombinedRuns.includes(file)) {
      violations.push(`DB jobs must execute excluded tooling test file ${file}`);
    }
  }

  const staticJob = isRecord(jobs.static) ? jobs.static : undefined;
  const staticSteps =
    staticJob && Array.isArray(staticJob.steps) ? staticJob.steps.filter(isRecord) : [];
  for (const requiredStep of [
    "typecheck",
    "change-proof",
    "lint",
    "test inventory",
    "parity:doors",
  ]) {
    const found = staticSteps.find((step) => step.name === requiredStep);
    if (!found) {
      violations.push(`static job must include ${requiredStep}`);
    } else if (typeof found.if !== "string" || !found.if.includes("!cancelled()")) {
      violations.push(`static step ${requiredStep} must set if: !cancelled()`);
    }
  }

  if (violations.length > 0) {
    return { ok: false, violations };
  }
  return { ok: true, parallelJobs: REQUIRED_PARALLEL_JOBS };
}
