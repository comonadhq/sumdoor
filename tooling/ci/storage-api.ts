export interface StorageApiSources {
  readonly setupAction: string;
  readonly checkYaml: string;
  readonly productionYaml: string;
}

export type StorageApiVerdict =
  | { readonly ok: true; readonly jobs: readonly string[] }
  | { readonly ok: false; readonly violations: readonly string[] };

type Mapping = Readonly<Record<string, unknown>>;

interface WorkflowReport {
  readonly jobs: readonly string[];
  readonly violations: readonly string[];
}

const SETUP = "setup-supabase";
const SETUP_ACTION = `./.github/actions/${SETUP}`;
const VAULT_PROBE = "/storage/v1/bucket/vault";
const EVERY_RUN = "${{ !cancelled() }}";

// Source: supabase/cli v2.117.0, apps/cli/src/commands/start/start.exclude.ts. The CLI only warns about another name.
const EXCLUDABLE: ReadonlySet<string> = new Set([
  "gotrue",
  "realtime",
  "storage-api",
  "imgproxy",
  "kong",
  "mailpit",
  "postgrest",
  "postgres-meta",
  "studio",
  "edge-runtime",
  "logflare",
  "vector",
  "supavisor",
]);
const REQUIRED: ReadonlySet<string> = new Set(["storage-api", "kong", "gotrue"]);

const FULL_START = /\bsupabase\s+start\b/g;
const ANY_START = /\bsupabase\s+(?:db\s+)?start\b/;
const RESET = /\bsupabase\s+db\s+reset\b/;
const EXCLUDE_FLAG = /(?:^|\s)(?:--exclude[=\s]|-x=?)\s*(\S+)/g;
const PROBE_PARTS = [
  { part: /\bcurl\s[^|]*--fail(?=\s)/, duty: "read the vault bucket with curl --fail" },
  { part: /\bjq\s+-e\s/, duty: "check the vault bucket with jq -e" },
  { part: /\bSUPABASE_URL=.*>>\s*"\$GITHUB_ENV"/, duty: "export SUPABASE_URL" },
  { part: /\bSUPABASE_SECRET_KEY=.*>>\s*"\$GITHUB_ENV"/, duty: "export SUPABASE_SECRET_KEY" },
] as const;
const DATABASE_TESTS = [
  /\bshard-tests\.ts\s+--run\s+--pool\s+db\b/,
  /\bbun run test(?![:\w-])/,
  /\bpg-tap\.ts\b/,
  /\bsupabase\s+test\s+db\b/,
  /\bplaywright\s+test\b/,
  /\b(?:bun|turbo)\s(?:[^\n;&|]*\s)?(?!-)[\w:-]*\be2e\b[\w:-]*(?![\w:/.-])/,
] as const;

function mapping(value: unknown): Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function stepsOf(node: Mapping): readonly Mapping[] {
  return Array.isArray(node.steps) ? node.steps.map(mapping) : [];
}

const runOf = (step: Mapping): string => (typeof step.run === "string" ? step.run : "");

function parseYaml(file: string, text: string): Mapping | string {
  try {
    return mapping(Bun.YAML.parse(text));
  } catch {
    return `${file} is not valid YAML`;
  }
}

function exclusionViolations(run: string): readonly string[] {
  return [...run.matchAll(EXCLUDE_FLAG)]
    .flatMap(([, names = ""]) => names.split(","))
    .flatMap((name) => {
      if (REQUIRED.has(name)) return [`${SETUP} must not exclude ${name}`];
      if (EXCLUDABLE.has(name)) return [];
      return [`${SETUP} excludes ${name}, which Supabase CLI 2.117.0 does not know`];
    });
}

function mandatoryViolations(purpose: string, step: Mapping): readonly string[] {
  return step.if === EVERY_RUN &&
    step["continue-on-error"] === undefined &&
    !runOf(step).includes("||")
    ? []
    : [`${SETUP} must ${purpose} in each job and fail the job when it cannot`];
}

function setupViolations(text: string): readonly string[] {
  const action = parseYaml(SETUP, text);
  if (typeof action === "string") return [action];
  const steps = stepsOf(mapping(action.runs));
  const starts = steps.flatMap((step) => [...runOf(step).matchAll(FULL_START)].map(() => step));
  const [start] = starts;
  if (start === undefined || starts.length !== 1) {
    return [`${SETUP} must run supabase start exactly once`];
  }
  const probe = steps.findIndex((step) => runOf(step).includes(VAULT_PROBE));
  const probeStep = steps[probe];
  return [
    ...mandatoryViolations("start the stack", start),
    ...(runOf(start).includes("--ignore-health-check")
      ? [`${SETUP} must not set --ignore-health-check`]
      : []),
    ...exclusionViolations(runOf(start)),
    ...(probeStep === undefined
      ? [`${SETUP} must read the vault bucket through the Storage API`]
      : [
          ...mandatoryViolations("read the vault bucket", probeStep),
          ...PROBE_PARTS.filter(({ part }) => !part.test(runOf(probeStep))).map(
            ({ duty }) => `${SETUP} must ${duty}`,
          ),
          ...(probe < steps.findIndex((step) => RESET.test(runOf(step)))
            ? [`${SETUP} must read the vault bucket after supabase db reset`]
            : []),
        ]),
  ];
}

function jobViolations(job: string, steps: readonly Mapping[], firstTest: Mapping | undefined) {
  const inline = steps.some((step) => ANY_START.test(runOf(step)))
    ? [`${job} must start a local stack only through ${SETUP}`]
    : [];
  if (firstTest === undefined) return inline;
  const setup = steps.slice(0, steps.indexOf(firstTest)).find((step) => step.uses === SETUP_ACTION);
  if (setup === undefined) {
    return [...inline, `${job} must use ${SETUP} before its database tests`];
  }
  return setup.if === undefined || setup.if === firstTest.if
    ? inline
    : [...inline, `${job} must start its stack under the condition of its tests`];
}

function workflowReport(file: string, text: string): WorkflowReport {
  const workflow = parseYaml(file, text);
  if (typeof workflow === "string") return { jobs: [], violations: [workflow] };
  const reports = Object.entries(mapping(workflow.jobs)).map(([name, job]): WorkflowReport => {
    const steps = stepsOf(mapping(job));
    const firstTest = steps.find((step) =>
      DATABASE_TESTS.some((command) => command.test(runOf(step))),
    );
    const label = `${file} ${name}`;
    return {
      jobs: firstTest === undefined ? [] : [label],
      violations: jobViolations(label, steps, firstTest),
    };
  });
  const jobs = reports.flatMap((report) => report.jobs);
  return {
    jobs,
    violations: [
      ...reports.flatMap((report) => report.violations),
      ...(jobs.length === 0 ? [`${file} runs no database test`] : []),
    ],
  };
}

export function verifyStorageApi(sources: StorageApiSources): StorageApiVerdict {
  const check = workflowReport("check.yml", sources.checkYaml);
  const production = workflowReport("production.yml", sources.productionYaml);
  const violations = [
    ...setupViolations(sources.setupAction),
    ...check.violations,
    ...production.violations,
  ];
  return violations.length === 0
    ? { ok: true, jobs: [...check.jobs, ...production.jobs] }
    : { ok: false, violations };
}
