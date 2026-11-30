export interface WorkflowSource {
  readonly file: string;
  readonly yamlText: string;
}

export type HostedRunnerVerdict =
  | { readonly ok: true; readonly checked: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isGitHubHostedLinux(runsOn: unknown): boolean {
  return runsOn === "ubuntu-latest";
}

export function checkHostedWorkflows(files: readonly WorkflowSource[]): HostedRunnerVerdict {
  if (files.length === 0) {
    return { ok: false, violations: ["no workflow files found"] };
  }
  const violations: string[] = [];
  let checked = 0;
  for (const { file, yamlText } of files) {
    let parsed: unknown;
    try {
      parsed = Bun.YAML.parse(yamlText);
    } catch {
      violations.push(`${file}: invalid workflow YAML`);
      continue;
    }
    if (!isRecord(parsed) || !isRecord(parsed.jobs) || Object.keys(parsed.jobs).length === 0) {
      violations.push(`${file}: workflow declares no jobs mapping`);
      continue;
    }
    for (const [jobName, rawJob] of Object.entries(parsed.jobs)) {
      if (!isRecord(rawJob)) {
        violations.push(`${file}:${jobName} is not a job mapping`);
        continue;
      }
      checked += 1;
      if (!isGitHubHostedLinux(rawJob["runs-on"])) {
        violations.push(`${file}:${jobName} must run on ubuntu-latest`);
      }
    }
  }
  if (violations.length > 0) return { ok: false, violations };
  if (checked === 0) return { ok: false, violations: ["no workflow jobs found"] };
  return { ok: true, checked };
}
