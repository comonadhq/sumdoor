import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  APP_BLOCK_SIZE,
  appBlock,
  blockPorts,
  LANE_PORTS,
  LAST_PORT,
  type Lane,
  laneProjectId,
  overlaps,
  parseLane,
  reservedBlocks,
  type StackBases,
  SUPABASE_BLOCK_SIZE,
  span,
  supabaseBlock,
} from "./lanes";
import {
  laneConfigValues,
  mintedEnv,
  parseEnv,
  portMap,
  renderConfig,
  renderEnv,
  renderedBases,
  setEnv,
} from "./render";

export interface Flags {
  readonly lane: Lane;
  readonly base?: number;
  readonly appBase?: number;
  readonly noStart: boolean;
  readonly force: boolean;
}

export type ParsedArgs =
  | { readonly ok: true; readonly flags: Flags }
  | { readonly ok: false; readonly problem: string };

export interface Situation {
  readonly lane: Lane;
  readonly bases: StackBases;
  readonly rendered: StackBases | undefined;
  readonly listening: ReadonlySet<number>;
  readonly envFiles: readonly string[];
  readonly force: boolean;
  readonly volumes: LaneVolumes;
}

export type LaneVolumes =
  | { readonly listed: true; readonly names: readonly string[] }
  | { readonly listed: false; readonly reason: string };

const USAGE =
  "usage: bun run stack:new <a|b|c|ops> [--base <n>] [--app-base <n>] [--no-start] [--force]";
const LINKED = ["migrations", "schemas", "seed.sql", "seed", "tests"];
const PACKAGES_READING_LANE_ENV = ["packages/db"];

function portArg(flag: string, raw: string | undefined, size: number): number | string {
  const port = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (port >= 1 && port + size - 1 <= LAST_PORT) return port;
  return `${flag} takes a port number whose block fits in 1–${LAST_PORT}, got ${raw ?? "nothing"}`;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const [raw, ...rest] = argv;
  if (raw === undefined || raw.startsWith("--")) return { ok: false, problem: USAGE };
  const lane = parseLane(raw);
  if (!lane.ok) return lane;
  let flags: Flags = { lane: lane.lane, noStart: false, force: false };
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index];
    if (flag === "--no-start") flags = { ...flags, noStart: true };
    else if (flag === "--force") flags = { ...flags, force: true };
    else if (flag === "--base" || flag === "--app-base") {
      const size = flag === "--base" ? SUPABASE_BLOCK_SIZE : APP_BLOCK_SIZE;
      index += 1;
      const port = portArg(flag, rest[index], size);
      if (typeof port === "string") return { ok: false, problem: port };
      flags = flag === "--base" ? { ...flags, base: port } : { ...flags, appBase: port };
    } else return { ok: false, problem: USAGE };
  }
  return { ok: true, flags };
}

export function resolveBases(
  lane: Lane,
  flags: { readonly base?: number; readonly appBase?: number },
  rendered: StackBases | undefined,
): StackBases {
  const fallback = rendered ?? LANE_PORTS[lane];
  return { supabase: flags.base ?? fallback.supabase, app: flags.appBase ?? fallback.app };
}

function volumeProblems(lane: Lane, volumes: LaneVolumes): string[] {
  const project = laneProjectId(lane);
  if (!volumes.listed) {
    return [
      `${volumes.reason}, so stack:new cannot see whether another worktree holds project ${project}`,
    ];
  }
  if (volumes.names.length === 0) return [];
  return [
    `Docker holds volumes of project ${project} (${volumes.names.join(", ")}) that this worktree did not render; run bun run stack:down ${lane} --purge in the worktree that owns them, or docker volume rm them`,
  ];
}

export function refusals(situation: Situation): string[] {
  const { lane, bases } = situation;
  const supabase = supabaseBlock(bases.supabase);
  const app = appBlock(bases.app);
  const own = [
    { name: "Supabase ports", block: supabase },
    { name: "app ports", block: app },
  ];
  const problems = own.flatMap((mine) =>
    reservedBlocks(lane)
      .filter((reserved) => overlaps(mine.block, reserved.block))
      .map((reserved) => `${mine.name} ${span(mine.block)} overlap ${reserved.owner}`),
  );
  if (overlaps(supabase, app)) {
    problems.push(`Supabase ports ${span(supabase)} overlap this lane's app ports ${span(app)}`);
  }
  const { rendered } = situation;
  if (
    rendered !== undefined &&
    (rendered.supabase !== bases.supabase || rendered.app !== bases.app)
  ) {
    problems.push(
      `lane ${lane} is rendered on Supabase ${rendered.supabase} and apps ${rendered.app} in this worktree; run bun run stack:down ${lane} --purge before moving it`,
    );
  }
  if (rendered === undefined) problems.push(...volumeProblems(lane, situation.volumes));
  const busy = [...blockPorts(supabase), ...blockPorts(app)]
    .filter((port) => situation.listening.has(port))
    .sort((left, right) => left - right);
  if (busy.length > 0) problems.push(`ports already listening: ${busy.join(", ")}`);
  if (!situation.force) {
    for (const file of situation.envFiles) {
      problems.push(`${file} exists; --force moves it aside as ${file}.bak-<ISO>`);
    }
  }
  return problems;
}

async function isListening(port: number): Promise<boolean> {
  for (const hostname of ["127.0.0.1", "::1"]) {
    try {
      const socket = await Bun.connect({ hostname, port, socket: { data() {} } });
      socket.end();
      return true;
    } catch {}
  }
  return false;
}

function laneVolumes(lane: Lane): LaneVolumes {
  const label = `label=com.supabase.cli.project=${laneProjectId(lane)}`;
  const docker = Bun.which("docker");
  if (docker === null) return { listed: false, reason: "docker is not installed" };
  const run = Bun.spawnSync([docker, "volume", "ls", "-q", "--filter", label], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0) {
    return { listed: false, reason: `docker volume ls exited ${run.exitCode}` };
  }
  const names = run.stdout
    .toString()
    .split("\n")
    .filter((name) => name !== "");
  return { listed: true, names };
}

async function listeningPorts(bases: StackBases): Promise<ReadonlySet<number>> {
  const ports = [...blockPorts(supabaseBlock(bases.supabase)), ...blockPorts(appBlock(bases.app))];
  const open = await Promise.all(ports.map(isListening));
  return new Set(ports.filter((_, index) => open[index]));
}

export function repoRoot(): string {
  const git = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"]);
  if (git.exitCode !== 0) throw new Error("stack: run from inside the sumdoor repository");
  return git.stdout.toString().trim();
}

export function stackDir(root: string, lane: Lane): string {
  return join(root, "packages/supabase/.stack", lane);
}

export function supabase(root: string, args: readonly string[], stdout: "inherit" | "pipe") {
  const run = Bun.spawnSync(["supabase", ...args], {
    cwd: join(root, "packages/supabase"),
    stdin: "inherit",
    stdout,
    stderr: "inherit",
  });
  return { ok: run.exitCode === 0, exitCode: run.exitCode, stdout: run.stdout?.toString() ?? "" };
}

function laneEnvDirs(root: string): string[] {
  const apps = join(root, "apps");
  const appDirs = existsSync(apps) ? readdirSync(apps).map((name) => `apps/${name}`) : [];
  return [...appDirs, ...PACKAGES_READING_LANE_ENV]
    .filter((dir) => existsSync(join(root, dir, "package.json")))
    .sort();
}

const SHADOWING_ENV_FILES = [
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.test",
  ".env.test.local",
  ".env.production",
  ".env.production.local",
];

function existingEnvFiles(root: string): string[] {
  const stat = (file: string) => lstatSync(join(root, file), { throwIfNoEntry: false });
  return [".", ...laneEnvDirs(root)].flatMap((dir) => {
    const at = (name: string) => (dir === "." ? name : `${dir}/${name}`);
    const env = stat(at(".env"));
    const ownEnv = env !== undefined && (dir === "." || !env.isSymbolicLink());
    return [
      ...(ownEnv ? [at(".env")] : []),
      ...SHADOWING_ENV_FILES.map(at).filter((file) => stat(file) !== undefined),
    ];
  });
}

function refuse(problems: readonly string[]): never {
  const lines = problems.map((line) => `  ${line}\n`).join("");
  process.stderr.write(`stack:new refused, nothing written:\n${lines}`);
  process.exit(2);
}

function step(root: string, args: readonly string[], stdout: "inherit" | "pipe" = "inherit") {
  const run = supabase(root, args, stdout);
  if (!run.ok) {
    process.stderr.write(`stack:new: supabase ${args.join(" ")} exited ${run.exitCode}\n`);
    process.exit(1);
  }
  return run.stdout;
}

export async function main(argv: readonly string[], now: Date): Promise<void> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) refuse([parsed.problem]);
  const { flags } = parsed;
  const { lane } = flags;
  const root = repoRoot();
  const stack = stackDir(root, lane);
  const renderedConfig = join(stack, "supabase/config.toml");
  const rendered = existsSync(renderedConfig)
    ? renderedBases(readFileSync(renderedConfig, "utf8"))
    : undefined;
  const bases = resolveBases(lane, flags, rendered);
  const envFiles = existingEnvFiles(root);
  const problems = refusals({
    lane,
    bases,
    rendered,
    listening: await listeningPorts(bases),
    envFiles,
    force: flags.force,
    volumes: rendered === undefined ? laneVolumes(lane) : { listed: true, names: [] },
  });
  const template = readFileSync(
    join(root, "packages/supabase/supabase/config.toml.template"),
    "utf8",
  );
  const config = renderConfig(template, laneConfigValues(lane, bases));
  const env = renderEnv(readFileSync(join(root, ".env.example"), "utf8"), lane, bases);
  if (!config.ok) problems.push(...config.problems);
  if (!env.ok) problems.push(...env.problems);
  if (problems.length > 0 || !config.ok || !env.ok) refuse(problems);

  mkdirSync(join(stack, "supabase"), { recursive: true });
  writeFileSync(renderedConfig, config.text);
  for (const name of LINKED) {
    const link = join(stack, "supabase", name);
    rmSync(link, { force: true });
    if (existsSync(join(root, "packages/supabase/supabase", name))) {
      symlinkSync(`../../../supabase/${name}`, link);
    }
  }
  // The CLI refuses an auth template whose real path leaves the workdir, so a lane holds a copy.
  const templates = join(stack, "supabase", "templates");
  rmSync(templates, { force: true, recursive: true });
  const committedTemplates = join(root, "packages/supabase/supabase/templates");
  if (existsSync(committedTemplates)) cpSync(committedTemplates, templates, { recursive: true });
  const stamp = now.toISOString();
  for (const file of envFiles) renameSync(join(root, file), join(root, `${file}.bak-${stamp}`));
  writeFileSync(join(root, ".env"), env.text);
  for (const dir of laneEnvDirs(root)) {
    rmSync(join(root, dir, ".env"), { force: true });
    symlinkSync("../../.env", join(root, dir, ".env"));
  }

  if (!flags.noStart) {
    const workdir = ["--workdir", `.stack/${lane}`];
    step(root, ["start", ...workdir]);
    const minted = mintedEnv(parseEnv(step(root, ["status", "-o", "env", ...workdir], "pipe")));
    if (!minted.ok) {
      process.stderr.write(`stack:new: supabase status printed no ${minted.missing.join(", ")}\n`);
      process.exit(1);
    }
    const envPath = join(root, ".env");
    writeFileSync(envPath, setEnv(readFileSync(envPath, "utf8"), minted.entries));
    step(root, ["migration", "up", "--local", ...workdir]);
    const seed = Bun.spawnSync([process.execPath, "run", "seed"], {
      cwd: root,
      stdio: ["inherit", "inherit", "inherit"],
    });
    if (seed.exitCode !== 0) {
      process.stderr.write(`stack:new: bun run seed exited ${seed.exitCode}\n`);
      process.exit(1);
    }
  }
  process.stdout.write(portMap(lane, bases));
}

if (import.meta.main) {
  await main(process.argv.slice(2), new Date());
}
