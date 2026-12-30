import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

const PRODUCTION = ".github/workflows/production.yml";
const IMAGE = "sumdoor-api:deploy-build";

const PLACEHOLDER_DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder";
const PLACEHOLDER_PROJECT_REF = "proj_placeholder";

type Env = Readonly<Record<string, string | undefined>>;

export interface ApiDeploy {
  readonly config: string;
  readonly shaArguments: readonly string[];
}

export interface TriggerDeploy {
  readonly directory: string;
  readonly version: string;
}

export interface ApiImageInput {
  readonly root: string;
  readonly sha: string;
  readonly env: Env;
}

const workflow = z.looseObject({
  jobs: z.record(
    z.string(),
    z.looseObject({
      steps: z.array(
        z.looseObject({ run: z.string().optional(), "working-directory": z.string().optional() }),
      ),
    }),
  ),
});

const milliseconds = z
  .string()
  .regex(/^\d+s$/)
  .transform((text) => Number.parseInt(text, 10) * 1000);

const flyConfig = z.strictObject({
  app: z.string(),
  primary_region: z.string(),
  build: z.strictObject({ dockerfile: z.string() }),
  env: z.record(z.string(), z.string()),
  processes: z.strictObject({ web: z.string() }),
  http_service: z.strictObject({
    internal_port: z.number().int(),
    force_https: z.boolean(),
    auto_stop_machines: z.string(),
    auto_start_machines: z.boolean(),
    min_machines_running: z.number().int(),
    processes: z.tuple([z.literal("web")]),
    concurrency: z.strictObject({
      type: z.string(),
      soft_limit: z.number().int(),
      hard_limit: z.number().int(),
    }),
    checks: z.tuple([
      z.strictObject({
        interval: milliseconds,
        timeout: milliseconds,
        grace_period: milliseconds,
        method: z.literal("GET"),
        path: z.string(),
      }),
    ]),
  }),
  vm: z.tuple([z.strictObject({ size: z.string(), memory: z.string().regex(/^\d+[mg]b$/) })]),
});

const healthy = z.object({
  service: z.literal("api"),
  status: z.literal("ok"),
  sha: z.string(),
});

const triggerIndex = z.looseObject({
  zones: z.array(z.string()).min(1),
  tasks: z.array(
    z.looseObject({
      id: z.string(),
      schedule: z.looseObject({ timezone: z.string().optional() }).optional(),
    }),
  ),
});

const unknownWords = (job: string, words: string) =>
  new Error(`${job} runs ${words.trim()}, which the PR build does not copy`);

function deployCommands(productionYaml: string, job: string, tool: string, start: RegExp) {
  const steps = workflow.parse(Bun.YAML.parse(productionYaml)).jobs[job]?.steps ?? [];
  const commands = steps.flatMap((step) =>
    (step.run ?? "")
      .split("\n")
      .filter((line) => line.includes(tool))
      .map((line) => {
        const [matched, ...groups] = start.exec(line) ?? [];
        if (matched === undefined) throw unknownWords(job, line);
        const words = line.slice(matched.length).match(/"[^"]*"|\S+/g) ?? [];
        return { directory: step["working-directory"] ?? ".", groups, words };
      }),
  );
  if (commands.length === 0) throw new Error(`${PRODUCTION} runs no ${tool} in ${job}`);
  return commands;
}

function flagValues(job: string, words: readonly string[], switches: readonly string[]) {
  const rest = words.values();
  const flags: { readonly flag: string; readonly value: string }[] = [];
  for (const flag of rest) {
    if (switches.includes(flag)) continue;
    const value = rest.next().value;
    if (value === undefined || value.startsWith("-")) {
      throw unknownWords(job, `${flag} ${value ?? ""}`);
    }
    flags.push({ flag, value });
  }
  return flags;
}

export function parseApiDeploy(productionYaml: string): ApiDeploy {
  const job = "deploy-api";
  const commands = deployCommands(productionYaml, job, "flyctl", /^\s*flyctl deploy /);
  const [command, ...others] = commands;
  if (command === undefined || others.length > 0) throw new Error(`${job} runs one deploy`);
  const shaArguments: string[] = [];
  let config: string | undefined;
  for (const { flag, value } of flagValues(job, command.words, ["--remote-only", "--yes"])) {
    const shaArgument = /^"(\w+)=\$\{GITHUB_SHA\}"$/.exec(value)?.[1];
    if (flag === "--config") config = value;
    else if (flag === "--build-arg" && shaArgument !== undefined) shaArguments.push(shaArgument);
    else if (flag !== "-a") throw unknownWords(job, `${flag} ${value}`);
  }
  if (config === undefined) throw new Error(`${job} names no --config`);
  return { config, shaArguments };
}

export function parseTriggerDeploy(productionYaml: string): TriggerDeploy {
  const job = "deploy-trigger";
  const start = /^\s*bunx trigger\.dev@(\d+\.\d+\.\d+) deploy /;
  const commands = deployCommands(productionYaml, job, "trigger.dev", start);
  const switches = ["--skip-update-check", "--skip-telemetry"];
  const unknown = commands
    .flatMap(({ words }) => flagValues(job, words, switches))
    .find(({ flag }) => flag !== "--env");
  if (unknown !== undefined) throw unknownWords(job, `${unknown.flag} ${unknown.value}`);
  const [version, ...versions] = new Set(commands.map(({ groups }) => groups[0]));
  const [directory, ...directories] = new Set(commands.map((command) => command.directory));
  if (version === undefined || versions.length > 0) {
    throw new Error(`${job} must use one version of trigger.dev`);
  }
  if (directory === undefined || directories.length > 0) {
    throw new Error(`${job} must use one directory`);
  }
  return { directory, version };
}

type TriggerIndex = z.infer<typeof triggerIndex>;

export const parseTriggerIndex = (raw: unknown): TriggerIndex => triggerIndex.parse(raw);

/** The schedules whose timezone is not UTC or in the list of Node, from the index that the CLI builds. */
export function judgeTriggerIndex({ tasks, zones }: TriggerIndex): readonly string[] {
  if (tasks.length === 0) return ["the Trigger index holds no task"];
  // Source: the schedule check of Trigger.dev, read on 2026-12-30: UTC and the list of Node.
  const accepted = new Set(["UTC", ...zones]);
  return tasks.flatMap(({ id, schedule }) =>
    schedule?.timezone === undefined || accepted.has(schedule.timezone)
      ? []
      : [
          `${id}: unsupported timezone ${JSON.stringify(schedule.timezone)}. Use UTC or a name in the list of Node`,
        ],
  );
}

function run(command: string, args: readonly string[], cwd: string, env: Env): void {
  const { status, error } = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (error !== undefined) throw error;
  if (status !== 0) throw new Error(`${command} ${args[0]} exited with code ${status}`);
}

function capture(command: string, args: readonly string[], env: Env): string | undefined {
  const { status, stdout } = spawnSync(command, args, {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return status === 0 ? stdout.trim() : undefined;
}

async function healthOf(address: string | undefined, path: string, timeout: number) {
  if (address === undefined) return undefined;
  try {
    const answer = await fetch(`http://${address}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
    return { status: answer.status, body: await answer.text() };
  } catch {
    return undefined;
  }
}

function commitOf(body: string): string | undefined {
  try {
    return healthy.safeParse(JSON.parse(body)).data?.sha;
  } catch {
    return undefined;
  }
}

function readFlyConfig(root: string, file: string) {
  const { data, error } = flyConfig.safeParse(
    Bun.TOML.parse(readFileSync(join(root, file), "utf8")),
  );
  if (data !== undefined) return data;
  const issues = error.issues.map(({ path, message }) => [...path, message].join(": "));
  throw new Error(`the PR build does not read ${file}: ${issues.join(", ")}`);
}

const NO_ANSWER = "the API image gave no answer";

type Probe =
  | { readonly kind: "healthy" }
  | { readonly kind: "silent" }
  | { readonly kind: "failed"; readonly failure: string };

interface ProbeInput {
  readonly container: string;
  readonly port: number;
  readonly path: string;
  readonly timeout: number;
  readonly sha: string;
  readonly env: Env;
}

async function probeContainer(input: ProbeInput): Promise<Probe> {
  const { container, port, path, timeout, sha, env } = input;
  const failed = (failure: string): Probe => ({ kind: "failed", failure });
  const format = "{{.State.Status}} {{.State.ExitCode}}";
  const state = capture("docker", ["inspect", "--format", format, container], env);
  if (state === undefined) return failed("docker could not inspect the container of the API image");
  if (state !== "running 0") {
    return failed(`the API image exited with code ${state.split(" ")[1]}`);
  }
  const address = capture("docker", ["port", container, `${port}/tcp`], env);
  const health = await healthOf(address, path, timeout);
  if (health === undefined) return { kind: "silent" };
  const { status, body } = health;
  if (status === 200 && commitOf(body) === sha) return { kind: "healthy" };
  const seen = `${path} answered ${status} ${body.trim().replaceAll(/\s+/g, " ")}`;
  return failed(`${seen}, but must answer 200 with the commit ${sha}`);
}

/** Builds the image of deploy-api, starts it as Fly does and gives the failure, if any. */
export async function checkApiImage(input: ApiImageInput): Promise<string | undefined> {
  const { root, sha, env } = input;
  const deploy = parseApiDeploy(readFileSync(join(root, PRODUCTION), "utf8"));
  const fly = readFlyConfig(root, deploy.config);
  const [{ interval, timeout, grace_period: steady, path }] = fly.http_service.checks;
  const port = fly.http_service.internal_port;
  const [{ memory }] = fly.vm;
  const build = [
    "build",
    "--progress",
    "plain",
    "--file",
    join(dirname(deploy.config), fly.build.dockerfile),
    ...deploy.shaArguments.flatMap((name) => ["--build-arg", `${name}=${sha}`]),
    "--tag",
    IMAGE,
    ".",
  ];
  run("docker", build, root, env);
  const settings = { ...fly.env, DATABASE_URL: PLACEHOLDER_DATABASE_URL };
  const start = [
    "run",
    "--detach",
    "--publish",
    `127.0.0.1::${port}`,
    "--memory",
    memory,
    "--memory-swap",
    memory,
    ...Object.entries(settings).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    IMAGE,
    ...fly.processes.web.split(" "),
  ];
  const container = capture("docker", start, env);
  if (container === undefined) return "docker could not start the API image";
  const probe = (): Promise<Probe> => probeContainer({ container, port, path, timeout, sha, env });
  const outcome = async (): Promise<string | undefined> => {
    const limit = Date.now() + interval;
    let first = await probe();
    while (first.kind === "silent" && Date.now() < limit) {
      await Bun.sleep(200);
      first = await probe();
    }
    if (first.kind === "silent") return `${NO_ANSWER} on ${path} in ${interval / 1000} s`;
    if (first.kind === "failed") return first.failure;
    await Bun.sleep(steady);
    const second = await probe();
    if (second.kind === "healthy") return undefined;
    const failure = second.kind === "failed" ? second.failure : `${NO_ANSWER} on ${path}`;
    return `${steady / 1000} s after a good answer, ${failure}`;
  };
  try {
    const failure = await outcome();
    if (failure !== undefined) spawnSync("docker", ["logs", container], { env, stdio: "inherit" });
    return failure;
  } finally {
    capture("docker", ["rm", "--force", container], env);
  }
}

function checkTriggerBundle(root: string, { PATH, HOME }: Env): readonly string[] {
  const deploy = parseTriggerDeploy(readFileSync(join(root, PRODUCTION), "utf8"));
  const temp = mkdtempSync(join(tmpdir(), "trigger-build-"));
  const env = { PATH, HOME, TRIGGER_PROJECT_REF: PLACEHOLDER_PROJECT_REF };
  try {
    const manifest = { private: true, dependencies: { "trigger.dev": deploy.version } };
    writeFileSync(join(temp, "package.json"), JSON.stringify(manifest));
    run("bun", ["install"], temp, env);
    const index = join(temp, "index.json");
    const script = join(import.meta.dir, "trigger-index.ts");
    run("node", [script, temp, join(root, deploy.directory), index], root, env);
    const parsed = parseTriggerIndex(JSON.parse(readFileSync(index, "utf8")));
    const ids = parsed.tasks.map(({ id }) => id).sort();
    console.log(`The Trigger index holds ${ids.length} tasks: ${ids.join(", ")}`);
    return judgeTriggerIndex(parsed);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function main(target: string | undefined, root: string): Promise<readonly string[]> {
  switch (target) {
    case "api": {
      const sha = process.env.GITHUB_SHA ?? "local";
      const failure = await checkApiImage({ root, sha, env: process.env });
      return failure === undefined ? [] : [failure];
    }
    case "trigger":
      return checkTriggerBundle(root, process.env);
    default:
      throw new Error("usage: bun tooling/ci/deploy-build.ts <api|trigger> [root]");
  }
}

if (import.meta.main) {
  const [target, root = join(import.meta.dir, "../..")] = process.argv.slice(2);
  const failures = await main(target, resolve(root)).catch((error: unknown) => [
    error instanceof Error ? error.message : String(error),
  ]);
  for (const failure of failures) console.error(`::error::${failure}`);
  if (failures.length > 0) process.exit(1);
  console.log(`The ${target} build is ready to deploy.`);
}
