export type WorkflowFile = {
  readonly file: string;
  readonly yamlText: string;
};

export type WorkflowJob = {
  readonly file: string;
  readonly job: string;
  readonly runsOn: unknown;
};

export type WorkflowInspection = {
  readonly jobs: readonly WorkflowJob[];
  readonly violations: readonly string[];
};

export type RunnerVerdict =
  | { readonly ok: true; readonly checked: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isLocalWorkflowRef = (uses: unknown): boolean =>
  typeof uses === "string" &&
  uses.startsWith("./.github/workflows/") &&
  uses.length > "./.github/workflows/".length &&
  !uses.includes("..");

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const hasValidSelfHostedLabels = (value: unknown): boolean => {
  if (typeof value === "string") return value === "self-hosted";
  if (Array.isArray(value)) {
    return value.every(isNonEmptyString) && value.includes("self-hosted");
  }
  return false;
};

export function hasSelfHostedLabel(runsOn: unknown): boolean {
  if (hasValidSelfHostedLabels(runsOn)) return true;
  if (isRecord(runsOn)) {
    for (const key of Object.keys(runsOn)) {
      if (key !== "group" && key !== "labels") return false;
    }
    if (Object.hasOwn(runsOn, "group") && !isNonEmptyString(runsOn.group)) return false;
    return hasValidSelfHostedLabels(runsOn.labels);
  }
  return false;
}

export function inspectWorkflowFile(file: string, yamlText: string): WorkflowInspection {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(yamlText);
  } catch {
    return { jobs: [], violations: [`${file}: invalid workflow YAML`] };
  }
  if (!isRecord(parsed)) {
    return { jobs: [], violations: [`${file}: workflow must be a single YAML mapping`] };
  }
  if (!isRecord(parsed.jobs) || Object.keys(parsed.jobs).length === 0) {
    return { jobs: [], violations: [`${file}: workflow declares no jobs mapping`] };
  }
  const jobs: WorkflowJob[] = [];
  const violations: string[] = [];
  for (const [job, def] of Object.entries(parsed.jobs)) {
    if (!isRecord(def)) {
      violations.push(`${file}:${job} is not a job mapping`);
      continue;
    }
    if (Object.hasOwn(def, "uses")) {
      if (isLocalWorkflowRef(def.uses) && !Object.hasOwn(def, "runs-on")) continue;
      violations.push(`${file}:${job} uses external or invalid reusable workflow`);
      continue;
    }
    jobs.push({ file, job, runsOn: def["runs-on"] });
  }
  return { jobs, violations };
}

export function checkWorkflowRunners(jobs: readonly WorkflowJob[]): RunnerVerdict {
  if (jobs.length === 0) {
    return { ok: false, violations: ["no workflow jobs found"] };
  }
  const violations: string[] = [];
  for (const entry of jobs) {
    if (!hasSelfHostedLabel(entry.runsOn)) {
      violations.push(`${entry.file}:${entry.job} uses non-self-hosted runner`);
    }
  }
  return violations.length === 0 ? { ok: true, checked: jobs.length } : { ok: false, violations };
}

export function checkWorkflowFiles(files: readonly WorkflowFile[]): RunnerVerdict {
  if (files.length === 0) {
    return { ok: false, violations: ["no workflow files found"] };
  }
  const jobs: WorkflowJob[] = [];
  const violations: string[] = [];
  for (const entry of files) {
    const inspected = inspectWorkflowFile(entry.file, entry.yamlText);
    jobs.push(...inspected.jobs);
    violations.push(...inspected.violations);
  }
  for (const job of jobs) {
    if (!hasSelfHostedLabel(job.runsOn)) {
      violations.push(`${job.file}:${job.job} uses non-self-hosted runner`);
    }
  }
  if (violations.length > 0) return { ok: false, violations };
  if (jobs.length === 0) return { ok: false, violations: ["no workflow jobs found"] };
  return { ok: true, checked: jobs.length };
}
