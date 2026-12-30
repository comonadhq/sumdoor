type Table = Readonly<Record<string, unknown>>;

export interface ConfigPort {
  readonly path: string;
  readonly port: unknown;
  readonly on: boolean;
}

export interface StackPortSources {
  readonly setupAction: string;
  readonly configToml: string;
}

export type StackPortsVerdict =
  | { readonly ok: true; readonly ports: readonly number[] }
  | { readonly ok: false; readonly violations: readonly string[] };

interface PortRange {
  readonly first: number;
  readonly last: number;
}

export const RESERVE_STEP = "reserve the stack ports";
const SETUP = "setup-supabase";
const EVERY_RUN = "${{ !cancelled() }}";
const START = /\bsupabase\s+start\b/;
const RESERVE = /\bsysctl -w "net\.ipv4\.ip_local_reserved_ports=\S*\$STACK_PORTS"/;
const PORT_KEY = /(?:^|_)port$/;
// Source: the default of net.ipv4.ip_local_port_range, https://docs.kernel.org/networking/ip-sysctl.html
const EPHEMERAL: PortRange = { first: 32768, last: 60999 };

const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const within = (range: PortRange, port: number): boolean =>
  port >= range.first && port <= range.last;

// A table, or any table above it, with `enabled = false` binds nothing.
export function configPorts(node: Table, prefix = "", enabled = true): readonly ConfigPort[] {
  const on = enabled && node.enabled !== false;
  return Object.entries(node).flatMap(([key, value]): readonly ConfigPort[] => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isTable(value)) return configPorts(value, path, on);
    return PORT_KEY.test(key) ? [{ path, port: value, on }] : [];
  });
}

function parseRanges(list: unknown): readonly PortRange[] | undefined {
  if (typeof list !== "string") return undefined;
  const ranges = list.split(",").flatMap((part): readonly PortRange[] => {
    const [, first, last = first] = /^(\d+)(?:-(\d+))?$/.exec(part.trim()) ?? [];
    return first === undefined || last === undefined
      ? []
      : [{ first: Number(first), last: Number(last) }];
  });
  return ranges.length === list.split(",").length ? ranges : undefined;
}

function reservationOf(setupAction: string): readonly PortRange[] | string {
  const parsed: unknown = Bun.YAML.parse(setupAction);
  const runs = isTable(parsed) && isTable(parsed.runs) ? parsed.runs : {};
  const steps = (Array.isArray(runs.steps) ? runs.steps : []).filter(isTable);
  const runOf = (step: Table) => (typeof step.run === "string" ? step.run : "");
  const reserve = steps.findIndex((step) => step.name === RESERVE_STEP);
  const start = steps.findIndex((step) => START.test(runOf(step)));
  const step = steps[reserve];
  if (step === undefined || reserve > start) {
    return `${SETUP} must reserve the stack ports before supabase start`;
  }
  if (
    step.if !== EVERY_RUN ||
    step["continue-on-error"] !== undefined ||
    runOf(step).includes("||") ||
    !RESERVE.test(runOf(step))
  ) {
    return `${SETUP} must reserve the stack ports in each job and fail the job when it cannot`;
  }
  return (
    parseRanges(isTable(step.env) ? step.env.STACK_PORTS : undefined) ??
    `${SETUP} must give STACK_PORTS as a list of ports and ranges`
  );
}

export function verifyStackPorts(sources: StackPortSources): StackPortsVerdict {
  const reserved = reservationOf(sources.setupAction);
  if (typeof reserved === "string") return { ok: false, violations: [reserved] };
  const config: unknown = Bun.TOML.parse(sources.configToml);
  const found = configPorts(isTable(config) ? config : {});
  const ports = found.flatMap(({ path, port }) =>
    typeof port === "number" && Number.isInteger(port) && within(EPHEMERAL, port)
      ? [{ path, port }]
      : [],
  );
  const violations = [
    ...found
      .filter(({ port }) => !Number.isInteger(port))
      .map(
        ({ path, port }) =>
          `config.toml ${path} is ${JSON.stringify(port)}, which is not a whole number`,
      ),
    ...ports
      .filter(({ port }) => !reserved.some((range) => within(range, port)))
      .map(
        ({ path, port }) =>
          `config.toml ${path} = ${port} is an ephemeral port that ${SETUP} does not reserve`,
      ),
    ...(ports.length === 0 ? ["config.toml has no ephemeral port to reserve"] : []),
  ];
  return violations.length > 0
    ? { ok: false, violations }
    : { ok: true, ports: ports.map(({ port }) => port).sort((left, right) => left - right) };
}
