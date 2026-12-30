import { DEPLOY_BUILDS } from "./deploy-filters";
import { DEFAULT_DB_SHARDS, DEFAULT_UNIT_SHARDS } from "./shard-tests";

export type WorkflowYaml = string;

export type CheckWorkflowVerdict =
  | { readonly ok: true; readonly parallelJobs: readonly string[] }
  | { readonly ok: false; readonly violations: readonly string[] };

const ROOT_PARALLEL_JOBS = ["plan", "static", "build"] as const;
const PLANNED_PARALLEL_JOBS = ["unit", "db-test", "db-integrity", "deploy-build"] as const;
const REQUIRED_PARALLEL_JOBS = [...ROOT_PARALLEL_JOBS, ...PLANNED_PARALLEL_JOBS] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stringList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return [];
}

const stepsOf = (job: Record<string, unknown> | undefined) =>
  Array.isArray(job?.steps) ? job.steps.filter(isRecord) : [];

function stepRuns(job: Record<string, unknown>): string[] {
  return stepsOf(job).map((step) => (typeof step.run === "string" ? step.run : ""));
}

function stepUses(job: Record<string, unknown>): string[] {
  return stepsOf(job).map((step) => (typeof step.uses === "string" ? step.uses : ""));
}

function hasContentsWrite(node: Record<string, unknown>): boolean {
  const perms = node.permissions;
  if (perms === "write-all") return true;
  return isRecord(perms) && perms.contents === "write";
}

function hasContinueOnError(node: Record<string, unknown>): boolean {
  return [node, ...stepsOf(node)].some((part) => (part["continue-on-error"] ?? false) !== false);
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

  if (hasContentsWrite(parsed)) {
    violations.push("workflow must not request contents: write");
  }

  for (const [jobName, rawJob] of Object.entries(jobs)) {
    if (!isRecord(rawJob)) {
      violations.push(`job ${jobName} is not a mapping`);
      continue;
    }
    if (hasContinueOnError(rawJob)) {
      violations.push(`job ${jobName} must not set continue-on-error`);
    }
    if (hasContentsWrite(rawJob)) {
      violations.push(`job ${jobName} must not request contents: write`);
    }
    const runs = stepRuns(rawJob).join("\n");
    if (/\[\s*(?:skip ci|ci skip)\s*\]/i.test(runs) || /\bgit\s+push\b/.test(runs)) {
      violations.push(`job ${jobName} must not push commits or use [skip ci]`);
    }
  }

  for (const jobName of ROOT_PARALLEL_JOBS) {
    const job = jobs[jobName];
    if (!isRecord(job)) {
      violations.push(`missing required parallel job ${jobName}`);
      continue;
    }
    if (stringList(job.needs).length > 0) {
      violations.push(`parallel job ${jobName} must not wait on another job`);
    }
  }

  for (const jobName of PLANNED_PARALLEL_JOBS) {
    const job = jobs[jobName];
    if (!isRecord(job)) {
      violations.push(`missing required parallel job ${jobName}`);
      continue;
    }
    const needs = stringList(job.needs);
    if (needs.length !== 1 || needs[0] !== "plan") {
      violations.push(`planned job ${jobName} must depend only on plan`);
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
    if (!needs.has("budget-check")) {
      violations.push("check aggregator must need budget-check");
    }
    const cond = typeof aggregator.if === "string" ? aggregator.if : "";
    if (!cond.includes("always()") || !cond.includes("!cancelled()")) {
      violations.push("check aggregator must use always() && !cancelled()");
    }
    const checkRuns = stepRuns(aggregator).join("\n");
    if (
      !checkRuns.includes("tooling/ci/shard-tests.ts") ||
      !checkRuns.includes("--verify-executed")
    ) {
      violations.push("check aggregator must verify every test file ran across shards");
    }
    if (
      !checkRuns.includes('"$EVENT_NAME" != "pull_request"') ||
      !checkRuns.includes('"$PLAN_MODE" != "full"')
    ) {
      violations.push("check aggregator must enforce full mode on non-pull_request events");
    }
  }

  const planRuns = isRecord(jobs.plan) ? stepRuns(jobs.plan).join("\n") : "";
  if (!planRuns.includes("tooling/ci/select-affected.ts")) {
    violations.push("plan job must invoke tooling/ci/select-affected.ts");
  }

  const planUses = isRecord(jobs.plan) ? stepUses(jobs.plan) : [];
  if (!planUses.some((u) => u.startsWith("actions/cache/restore@"))) {
    violations.push("plan job must restore test timings via actions/cache/restore");
  }

  const unitRuns = isRecord(jobs.unit) ? stepRuns(jobs.unit).join("\n") : "";
  if (
    !unitRuns.includes("tooling/ci/shard-tests.ts --run --pool unit") ||
    !unitRuns.includes('--timings "$RUNNER_TEMP/test-plan/test-timings.json"')
  ) {
    violations.push(
      "unit job must run sharded unit pool via tooling/ci/shard-tests.ts with plan timings",
    );
  }

  const dbTestRuns = isRecord(jobs["db-test"]) ? stepRuns(jobs["db-test"]).join("\n") : "";
  if (
    !dbTestRuns.includes("tooling/ci/shard-tests.ts --run --pool db") ||
    !dbTestRuns.includes('--timings "$RUNNER_TEMP/test-plan/test-timings.json"')
  ) {
    violations.push(
      "db-test job must run sharded db pool via tooling/ci/shard-tests.ts with plan timings",
    );
  }

  const dbIntegrityRuns = isRecord(jobs["db-integrity"])
    ? stepRuns(jobs["db-integrity"]).join("\n")
    : "";
  if (!dbIntegrityRuns.includes("bun tooling/pg-tap.ts")) {
    violations.push("db-integrity job must run pgTAP");
  }

  const deployJob = isRecord(jobs["deploy-build"]) ? jobs["deploy-build"] : {};
  const deploySteps = stepsOf(deployJob);
  for (const build of DEPLOY_BUILDS) {
    const selected = `\${{ !cancelled() && contains(fromJson(needs.plan.outputs.deploy_builds), '${build}') }}`;
    const step = deploySteps.find((candidate) => candidate.if === selected);
    const run = `bun tooling/ci/deploy-build.ts ${build}`;
    if (!Bun.deepEquals(step, { name: step?.name, if: selected, run })) {
      violations.push(`deploy-build job must run the ${build} build when the plan selects it`);
    }
  }
  const [checkout, setup, ...builds] = deploySteps;
  const [sharedCheckout] = stepsOf(isRecord(jobs.unit) ? jobs.unit : undefined);
  const known = new Set(["runs-on", "timeout-minutes", "needs", "if", "steps"]);
  if (
    Object.keys(deployJob).some((key) => !known.has(key)) ||
    !Bun.deepEquals(checkout, sharedCheckout) ||
    !Bun.deepEquals(setup, { uses: "./.github/actions/setup" }) ||
    builds.length !== DEPLOY_BUILDS.length
  ) {
    violations.push("deploy-build job must have only its setup, its two builds and no other key");
  }
  const planOutputs =
    isRecord(jobs.plan) && isRecord(jobs.plan.outputs) ? jobs.plan.outputs : undefined;
  for (const output of ["run_deploy_build", "deploy_builds"]) {
    if (planOutputs?.[output] !== `\${{ steps.select.outputs.${output} }}`) {
      violations.push(`plan job must give ${output} from the select step`);
    }
  }
  if (deployJob.if !== "${{ !cancelled() && needs.plan.outputs.run_deploy_build == 'true' }}") {
    violations.push("deploy-build job must run when the plan selects a build");
  }
  const verifyStep = stepsOf(aggregator).find((step) => step.name === "verify required jobs");
  const verifyEnv = isRecord(verifyStep?.env) ? verifyStep.env : {};
  if (verifyEnv.RUN_DEPLOY_BUILD !== "${{ needs.plan.outputs.run_deploy_build }}") {
    violations.push("check aggregator must read run_deploy_build from the plan");
  }
  if (typeof deployJob["timeout-minutes"] !== "number") {
    violations.push("deploy-build job must have timeout-minutes");
  }
  const budgetCheck = isRecord(jobs["budget-check"]) ? jobs["budget-check"] : {};
  if (!stringList(budgetCheck.needs).includes("deploy-build")) {
    violations.push("budget-check must wait for deploy-build");
  }

  const updateTimings = isRecord(jobs["update-timings"]) ? jobs["update-timings"] : undefined;
  if (!updateTimings) {
    violations.push("missing required update-timings job");
  } else {
    const afterCheck = "!failure() && !cancelled() && needs.check.result == 'success'";
    const onMain = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
    if (updateTimings.if !== `\${{ ${afterCheck} && ${onMain} }}`) {
      violations.push("update-timings must run after a green check that has a skipped job");
    }
    const uses = stepUses(updateTimings);
    if (!uses.some((u) => u.startsWith("actions/cache/save@"))) {
      violations.push("update-timings job must store timings via actions/cache/save");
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
    "shard completeness",
    "parity:doors",
  ]) {
    const found = staticSteps.find((step) => step.name === requiredStep);
    if (!found) {
      violations.push(`static job must include ${requiredStep}`);
    } else if (typeof found.if !== "string" || !found.if.includes("!cancelled()")) {
      violations.push(`static step ${requiredStep} must set if: !cancelled()`);
    } else if (
      requiredStep === "shard completeness" &&
      found.run !==
        `bun tooling/ci/shard-tests.ts --check-completeness --unit-shards ${DEFAULT_UNIT_SHARDS} --db-shards ${DEFAULT_DB_SHARDS}`
    ) {
      violations.push("shard completeness must use the full test plan counts");
    }
  }

  if (violations.length > 0) {
    return { ok: false, violations };
  }
  return { ok: true, parallelJobs: REQUIRED_PARALLEL_JOBS };
}
