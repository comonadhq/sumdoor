export type WorkflowJob = {
  readonly file: string;
  readonly job: string;
  readonly runsOn: unknown;
};

export type RunnerVerdict =
  | { readonly ok: true; readonly checked: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function hasSelfHostedLabel(runsOn: unknown): boolean {
  if (typeof runsOn === "string") return runsOn === "self-hosted";
  if (Array.isArray(runsOn)) return runsOn.some((label) => label === "self-hosted");
  if (isRecord(runsOn)) {
    const labels = runsOn.labels;
    if (typeof labels === "string") return labels === "self-hosted";
    if (Array.isArray(labels)) return labels.some((label) => label === "self-hosted");
  }
  return false;
}

export function extractWorkflowJobs(file: string, yamlText: string): readonly WorkflowJob[] {
  const parsed: unknown = Bun.YAML.parse(yamlText);
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) return [];
  const jobs: WorkflowJob[] = [];
  for (const [job, def] of Object.entries(parsed.jobs)) {
    if (!isRecord(def)) continue;
    if (typeof def.uses === "string") continue;
    jobs.push({ file, job, runsOn: def["runs-on"] });
  }
  return jobs;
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
