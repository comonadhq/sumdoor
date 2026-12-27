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

function workflowViolations(
  file: string,
  yamlText: string,
  check: (workflow: Mapping) => string[],
): string[] {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(yamlText);
  } catch {
    return [`${file} is not valid YAML`];
  }
  return check(mapping(parsed));
}

const pinOf = (node: unknown): unknown => mapping(mapping(node).env)[PIN];

function mismatch(source: string, pin: unknown, seededToday: string): string[] {
  if (pin === undefined) return [`${source} does not set ${PIN} to SEEDED_TODAY ${seededToday}`];
  if (pin === seededToday) return [];
  return [`${source} sets ${PIN} to ${JSON.stringify(pin)}, not SEEDED_TODAY ${seededToday}`];
}

const namesPin = (node: unknown): boolean => JSON.stringify(node ?? null).includes(PIN);

function withoutOwnPin(job: unknown): Mapping {
  const node = mapping(job);
  const env = Object.entries(mapping(node.env)).filter(([name]) => name !== PIN);
  return { ...node, env: Object.fromEntries(env) };
}

function jobPins(file: string, jobs: Mapping): string[] {
  return Object.entries(jobs)
    .filter(([, job]) => namesPin(job))
    .map(([name]) => `${file} job ${name} must not set ${PIN}`);
}

function checkPins(check: Mapping, seededToday: string): string[] {
  return [
    ...mismatch("check.yml env", pinOf(check), seededToday),
    ...jobPins("check.yml", mapping(check.jobs)),
  ];
}

function productionPins(production: Mapping, seededToday: string): string[] {
  const { [GATES_JOB]: gates, ...hosted } = mapping(production.jobs);
  return [
    ...mismatch(`production.yml ${GATES_JOB} job`, pinOf(gates), seededToday),
    ...(pinOf(production) === undefined
      ? []
      : [`production.yml env must not set ${PIN} for every job`]),
    ...jobPins("production.yml", hosted),
    ...(namesPin(withoutOwnPin(gates))
      ? [`production.yml job ${GATES_JOB} must not set ${PIN} outside its env`]
      : []),
  ];
}

export function verifyPinnedDay(sources: PinnedDaySources): PinnedDayVerdict {
  const { seededToday } = sources;
  const violations = [
    ...mismatch(".env.example", parseEnv(sources.envExample).get(PIN), seededToday),
    ...workflowViolations("check.yml", sources.checkYaml, (check) => checkPins(check, seededToday)),
    ...workflowViolations("production.yml", sources.productionYaml, (production) =>
      productionPins(production, seededToday),
    ),
  ];
  return violations.length === 0 ? { ok: true, day: seededToday } : { ok: false, violations };
}
