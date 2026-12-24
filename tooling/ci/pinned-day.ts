import { parseEnv } from "../stack/render";

export interface PinnedDaySources {
  readonly seededToday: string;
  readonly envExample: string;
  readonly checkYaml: string;
  readonly productionYaml: string;
}

export type PinnedDayVerdict =
  | { readonly ok: true; readonly day: string }
  | { readonly ok: false; readonly violations: readonly string[] };

type Mapping = Readonly<Record<string, unknown>>;

const PIN = "SUMDOOR_TODAY";
const GATES_JOB = "gates";

function mapping(value: unknown): Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function workflow(yamlText: string): Mapping {
  try {
    return mapping(Bun.YAML.parse(yamlText));
  } catch {
    return {};
  }
}

const pinOf = (node: unknown): unknown => mapping(mapping(node).env)[PIN];

function mismatch(source: string, pin: unknown, seededToday: string): string[] {
  if (pin === undefined) return [`${source} does not set ${PIN} to SEEDED_TODAY ${seededToday}`];
  if (pin === seededToday) return [];
  return [`${source} sets ${PIN} to ${JSON.stringify(pin)}, not SEEDED_TODAY ${seededToday}`];
}

function pinsItself(job: unknown): boolean {
  const { steps } = mapping(job);
  return [job, ...(Array.isArray(steps) ? steps : [])].some((node) => pinOf(node) !== undefined);
}

function hostedPins(production: Mapping): string[] {
  const hostedJobs = Object.entries(mapping(production.jobs)).filter(
    ([name, job]) => name !== GATES_JOB && pinsItself(job),
  );
  return [
    ...(pinOf(production) === undefined
      ? []
      : [`production.yml env must not set ${PIN} for every job`]),
    ...hostedJobs.map(([name]) => `production.yml job ${name} must not set ${PIN}`),
  ];
}

export function verifyPinnedDay(sources: PinnedDaySources): PinnedDayVerdict {
  const { seededToday } = sources;
  const production = workflow(sources.productionYaml);
  const gates = mapping(production.jobs)[GATES_JOB];
  const violations = [
    ...mismatch(".env.example", parseEnv(sources.envExample).get(PIN), seededToday),
    ...mismatch("check.yml env", pinOf(workflow(sources.checkYaml)), seededToday),
    ...mismatch(`production.yml ${GATES_JOB} job`, pinOf(gates), seededToday),
    ...hostedPins(production),
  ];
  return violations.length === 0 ? { ok: true, day: seededToday } : { ok: false, violations };
}
