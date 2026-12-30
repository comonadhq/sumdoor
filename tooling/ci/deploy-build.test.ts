import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { gitEnv } from "../never-name";
import { evaluateRunBudgets, formatSummaryMarkdown, parseBudgetConfig } from "./check-budgets";
import { verifyCheckWorkflow } from "./check-workflow";
import {
  checkApiImage,
  judgeTriggerIndex,
  parseApiDeploy,
  parseTriggerDeploy,
  parseTriggerIndex,
} from "./deploy-build";

const ROOT = resolve(import.meta.dir, "../..");
const PRODUCTION = ".github/workflows/production.yml";
const FLY = "apps/api/fly.toml";
const production = readFileSync(join(ROOT, PRODUCTION), "utf8");
const fly = readFileSync(join(ROOT, FLY), "utf8");
const budgets = parseBudgetConfig(
  JSON.parse(readFileSync(join(ROOT, "tooling/ci/budgets.json"), "utf8")),
);
const SHA = "0123456789abcdef0123456789abcdef01234567";

const temp = mkdtempSync(join(tmpdir(), "deploy-build-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

interface Reading {
  readonly state?: string;
  readonly answer?: {
    readonly status: number;
    readonly body: string;
    readonly movedTo?: string;
    readonly hangs?: true;
  };
}

interface Case extends Reading {
  readonly build?: number;
  readonly run?: number;
  readonly logs?: number;
  readonly afterAnswer?: Reading;
}

const answer = (status: number, sha: string) => ({
  status,
  body: JSON.stringify({ service: "api", status: "ok", sha }),
});
const CASES = {
  healthy: { answer: answer(200, SHA) },
  old: { answer: answer(200, "old") },
  unavailable: { answer: answer(503, SHA) },
  gateway: { answer: { status: 502, body: "<html>\n  Bad Gateway\n</html>\n" } },
  moved: { answer: { status: 302, body: "Found", movedTo: "/ready" } },
  crash: { state: "exited 1" },
  "no-inspect": { state: "" },
  "no-container": { state: "", logs: 1 },
  silent: {},
  hanging: { answer: { ...answer(200, SHA), hangs: true } },
  "late-crash": { answer: answer(200, SHA), afterAnswer: { state: "exited 1" } },
  "late-fault": { answer: answer(200, SHA), afterAnswer: { answer: answer(500, SHA) } },
  "no-build": { build: 17 },
  "no-run": { run: 125 },
} satisfies Readonly<Record<string, Case>>;
type CaseName = keyof typeof CASES;

const SERVER = `
  const { STATE, CASE } = process.env;
  const { answer, afterAnswer = {} } = JSON.parse(CASE);
  const answered = Bun.file(STATE + "/answered");
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async ({ url }) => {
      const { status, body, movedTo, hangs } = ((await answered.exists()) && afterAnswer.answer) || answer;
      const { pathname } = new URL(url);
      if (pathname === movedTo) return new Response(${JSON.stringify(answer(200, SHA).body)});
      if (pathname !== "/health") return new Response("", { status: 404 });
      if (hangs) return new Promise(() => {});
      await Bun.write(answered, "");
      return new Response(body, { status, headers: movedTo ? { location: movedTo } : {} });
    },
  });
  await Bun.write(STATE + "/port", String(server.port));
`;
const STAND_IN = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
const { STATE } = process.env;
const { build = 0, run = 0, logs = 0, answer, afterAnswer, ...first } = JSON.parse(process.env.CASE);
const { state = "running 0" } = existsSync(STATE + "/answered") ? { ...first, ...afterAnswer } : first;
appendFileSync(STATE + "/calls", JSON.stringify([command, ...args]) + "\\n");
switch (command) {
  case "build":
    process.exit(build);
  case "run":
    if (run !== 0) process.exit(run);
    if (answer !== undefined) {
      const server = Bun.spawn([process.execPath, "-e", ${JSON.stringify(SERVER)}], {
        stdio: ["ignore", "ignore", "ignore"],
      });
      server.unref();
      writeFileSync(STATE + "/pid", String(server.pid));
    }
    console.log("container-1");
    break;
  case "inspect":
    if (state === "") process.exit(1);
    console.log(state);
    break;
  case "port":
    try {
      console.log("127.0.0.1:" + readFileSync(STATE + "/port", "utf8"));
    } catch {
      process.exit(1);
    }
    break;
  case "logs":
    if (logs !== 0) process.exit(logs);
    console.log("error: Cannot find package 'zod'");
    break;
  case "rm":
    if (answer !== undefined) process.kill(Number(readFileSync(STATE + "/pid", "utf8")));
}
`;

type Edit = (text: string) => string;
const unchanged: Edit = (text) => text;

function dockerCase(name: CaseName, editFly = unchanged) {
  const state = mkdtempSync(join(temp, "case-"));
  writeFileSync(join(state, "docker"), STAND_IN, { mode: 0o755 });
  for (const file of [PRODUCTION, FLY]) cpSync(join(ROOT, file), join(state, file));
  writeFileSync(join(state, FLY), editFly(fly.replace('"10s"', '"1s"')));
  const env = {
    PATH: `${state}:${process.env.PATH}`,
    STATE: state,
    CASE: JSON.stringify(CASES[name]),
  };
  return { state, env };
}

function runCommand(target: string, root: string, env: Readonly<Record<string, string>>) {
  const command = join(ROOT, "tooling/ci/deploy-build.ts");
  const { status, stdout, stderr } = spawnSync(process.execPath, [command, target, root], {
    encoding: "utf8",
    env: { ...env, GITHUB_SHA: SHA },
  });
  const errors = [...stderr.matchAll(/^::error::(.*)$/gm)].map(([, message]) => message);
  return { status, errors, stdout, stderr, last: stdout.trimEnd().split("\n").at(-1) };
}

async function start(name: CaseName, editFly?: Edit) {
  const { state, env } = dockerCase(name, editFly);
  const failure = await checkApiImage({ root: state, sha: SHA, env }).catch((error: unknown) =>
    String(error),
  );
  const log = join(state, "calls");
  const calls = (existsSync(log) ? readFileSync(log, "utf8") : "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line): unknown => JSON.parse(line));
  return { failure, calls, state };
}

describe("[control:DEPLOY-BUILD-SOURCE] the PR build takes its commands from the deploy", () => {
  test("reads the config, the build argument and the CLI version of production.yml", () => {
    expect(parseApiDeploy(production)).toEqual({
      config: "apps/api/fly.toml",
      shaArguments: ["SUMDOOR_BUILD_SHA"],
    });
    expect(parseTriggerDeploy(production)).toEqual({
      directory: "apps/jobs",
      version: "4.8.10",
    });
  });

  test.each([
    ["--yes", "--yes --build-target slim", "--build-target"],
    ["SUMDOOR_BUILD_SHA=${GITHUB_SHA}", "REGION=lhr", "REGION=lhr"],
    ["flyctl deploy", "flyctl launch", "deploy-api"],
    ["-a sumdoor-api", "-a --local-only", "-a --local-only"],
    ["--yes", "--yes\n            flyctl deploy --config other.toml", "one deploy"],
    ["run: >-\n          flyctl", "run: >-\n          true && flyctl", "true && flyctl deploy"],
  ])("refuses an API deploy with %j changed to %j", (from, to, named) => {
    expect(() => parseApiDeploy(production.replace(from, to))).toThrow(named);
  });

  test.each([
    ["--env prod", "--env prod --config other.ts", "--config"],
    ["trigger.dev@4.8.10 deploy --env prod", "trigger.dev@4.8.9 deploy --env prod", "one version"],
    ["bunx trigger.dev@4.8.10 deploy", "bunx trigger.dev@latest deploy", "deploy-trigger"],
    ["--env prod", "--skip-telemetry --config=other.ts", "--config=other.ts"],
    ["--env prod", "--skip-telemetry --force-local-build", "--force-local-build"],
    ["--env prod", "--env --force-local-build", "--env --force-local-build"],
    [
      "bunx trigger.dev@4.8.10 deploy --env prod",
      "  bunx trigger.dev@4.8.10 deploy --config other.ts",
      "--config other.ts",
    ],
    ["bunx trigger.dev@4.8.10 deploy --env prod", "true && bunx trigger.dev@4.9.0 deploy", "4.9.0"],
    [
      "bunx trigger.dev@4.8.10 deploy --env staging",
      "bunx trigger.dev deploy",
      "trigger.dev deploy",
    ],
  ])("refuses a Trigger deploy with %j changed to %j", (from, to, named) => {
    expect(() => parseTriggerDeploy(production.replaceAll(from, to))).toThrow(named);
  });

  test("refuses a Trigger deploy from a second directory", () => {
    const step = "      - name: deploy Trigger.dev staging then prod\n";
    const other =
      "        working-directory: apps/api\n        run: bunx trigger.dev@4.8.10 deploy --env prod\n";
    expect(production).toContain(step);
    expect(() =>
      parseTriggerDeploy(production.replace(step, `      - name: other\n${other}${step}`)),
    ).toThrow("deploy-trigger must use one directory");
  });

  test.each([
    ["deploy", '[deploy]\nrelease_command = "false"'],
    ["experimental", '[experimental]\nentrypoint = ["false"]'],
    ["mounts", '[mounts]\nsource = "data"\ndestination = "/app"'],
    ["services", "[[services]]\ninternal_port = 3503"],
    ["checks", '[checks.other]\ntype = "tcp"\nport = 3503'],
    ["machine_checks", '[[http_service.machine_checks]]\ncommand = ["false"]'],
  ])("refuses a [%s] table in fly.toml before the build", async (key, table) => {
    const { failure, calls } = await start("healthy", (text) => `${text}\n${table}\n`);
    expect(failure).toContain(`Unrecognized key: "${key}"`);
    expect(calls).toEqual([]);
  });

  test.each([
    ["build", "build-target"],
    ["processes", "worker"],
    ["http_service.concurrency", "burst_limit"],
    ["[vm]", "kernel_args"],
  ])("refuses another key in the [%s] table of fly.toml", async (table, key) => {
    const { failure, calls } = await start("healthy", (text) =>
      text.replace(`[${table}]`, `[${table}]\n  ${key} = "slim"`),
    );
    expect(failure).toContain(`: Unrecognized key: "${key}"`);
    expect(calls).toEqual([]);
  });

  test.each([
    ["a second VM", '  memory = "1gb"', '  memory = "1gb"\n\n[[vm]]\n  memory = "2gb"', "vm: "],
    ["a VM with no memory", '  memory = "1gb"', "", "vm: 0: memory: "],
    ["a memory with no unit", 'memory = "1gb"', 'memory = "1024"', "vm: 0: memory: "],
    ["a limit that is not a number", "hard_limit = 75", 'hard_limit = "75"', "hard_limit: "],
  ])("refuses %s in fly.toml", async (_, from, to, named) => {
    expect(fly).toContain(from);
    const { failure, calls } = await start("healthy", (text) => text.replace(from, to));
    expect(failure).toContain(named);
    expect(calls).toEqual([]);
  });
});

describe("[control:DEPLOY-BUILD-START] the API image must start and answer /health", () => {
  test("builds and starts the image as Fly does, and removes the container", async () => {
    const { failure, calls } = await start("healthy");
    expect(failure).toBeUndefined();
    const [build, run] = calls;
    expect(build).toEqual([
      "build",
      "--progress",
      "plain",
      "--file",
      "apps/api/Dockerfile",
      "--build-arg",
      `SUMDOOR_BUILD_SHA=${SHA}`,
      "--tag",
      "sumdoor-api:deploy-build",
      ".",
    ]);
    expect(run).toEqual([
      "run",
      "--detach",
      "--publish",
      "127.0.0.1::3502",
      "--memory",
      "1gb",
      "--memory-swap",
      "1gb",
      "--env",
      "NODE_ENV=production",
      "--env",
      "PORT=3502",
      "--env",
      "SUMDOOR_API_URL=https://api.sumdoor.com",
      "--env",
      "SUMDOOR_APP_URL=https://app.sumdoor.com",
      "--env",
      expect.stringMatching(/^SUMDOOR_MODEL_FAST=/),
      "--env",
      expect.stringMatching(/^SUMDOOR_MODEL_SMART=/),
      "--env",
      "DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:1/placeholder",
      "sumdoor-api:deploy-build",
      "bun",
      "apps/api/src/index.ts",
    ]);
    expect(calls.at(-1)).toEqual(["rm", "--force", "container-1"]);
  });

  test.each([
    ["crash", "the API image exited with code 1"],
    [
      "old",
      `/health answered 200 {"service":"api","status":"ok","sha":"old"}, but must answer 200 with the commit ${SHA}`,
    ],
    [
      "unavailable",
      `/health answered 503 {"service":"api","status":"ok","sha":"${SHA}"}, but must answer 200 with the commit ${SHA}`,
    ],
    [
      "gateway",
      `/health answered 502 <html> Bad Gateway </html>, but must answer 200 with the commit ${SHA}`,
    ],
    ["moved", `/health answered 302 Found, but must answer 200 with the commit ${SHA}`],
    ["late-crash", "1 s after a good answer, the API image exited with code 1"],
    [
      "late-fault",
      `1 s after a good answer, /health answered 500 {"service":"api","status":"ok","sha":"${SHA}"}, but must answer 200 with the commit ${SHA}`,
    ],
    ["no-inspect", "docker could not inspect the container of the API image"],
    ["no-container", "docker could not inspect the container of the API image"],
  ] as const)("fails on the %s case and removes the container", async (name, message) => {
    const { failure, calls } = await start(name);
    expect(failure).toBe(message);
    expect(calls.slice(-2)).toEqual([
      ["logs", "container-1"],
      ["rm", "--force", "container-1"],
    ]);
  });

  test("starts the process with the memory and reads the health path that fly.toml names", async () => {
    const { failure, calls } = await start("healthy", (text) =>
      text
        .replace('web = "bun apps/api/src/index.ts"', 'web = "bun other.ts --port 1"')
        .replace('path = "/health"', 'path = "/ready"')
        .replace('memory = "1gb"', 'memory = "512mb"'),
    );
    expect(calls[1]).toEqual(
      expect.arrayContaining(["--memory", "512mb", "--memory-swap", "512mb"]),
    );
    expect(calls[1]).toEqual(expect.arrayContaining(["bun", "other.ts", "--port", "1"]));
    expect(failure).toStartWith("/ready answered 404 ");
  });

  test("fails when docker cannot start the image", async () => {
    const { failure, calls } = await start("no-run");
    expect(failure).toBe("docker could not start the API image");
    expect(calls).toHaveLength(2);
  });

  test("fails with no answer in the check interval of fly.toml", async () => {
    const before = Date.now();
    const { failure, calls } = await start("silent", (text) =>
      text.replace('interval = "30s"', 'interval = "1s"'),
    );
    expect(failure).toBe("the API image gave no answer on /health in 1 s");
    expect(Date.now() - before).toBeLessThan(10_000);
    expect(calls.at(-1)).toEqual(["rm", "--force", "container-1"]);
  });

  test("stops each read of the health path at the timeout of fly.toml", async () => {
    const before = Date.now();
    const { failure, calls } = await start("hanging", (text) =>
      text
        .replace('interval = "30s"', 'interval = "1s"')
        .replace('timeout = "5s"', 'timeout = "1s"'),
    );
    expect(failure).toBe("the API image gave no answer on /health in 1 s");
    expect(Date.now() - before).toBeLessThan(4_500);
    expect(calls.at(-1)).toEqual(["rm", "--force", "container-1"]);
  });

  test("fails when the build fails, and starts nothing", async () => {
    const { failure, calls, state } = await start("no-build");
    expect(failure).toContain("docker build exited with code 17");
    expect(calls).toHaveLength(1);
    expect(existsSync(join(state, "pid"))).toBe(false);
  });
});

describe("the api command of deploy-build", () => {
  test("exits 0 and says so when the image answers with the commit of the run", () => {
    const { state, env } = dockerCase("healthy");
    expect(runCommand("api", state, env)).toMatchObject({
      status: 0,
      errors: [],
      last: "The api build is ready to deploy.",
    });
  });

  test.each([
    ["crash", "the API image exited with code 1"],
    ["no-build", "docker build exited with code 17"],
  ] as const)("exits 1 and names the failure of the %s case", (name, message) => {
    const { state, env } = dockerCase(name);
    const { status, errors, last } = runCommand("api", state, env);
    expect({ status, errors }).toEqual({ status: 1, errors: [message] });
    expect(last).not.toContain("ready to deploy");
  });
});

const TRIGGER_TASKS: readonly unknown[] = [
  { id: "ledger.export" },
  { id: "fx.daily", schedule: { timezone: "UTC" } },
];

function runTrigger({ tasks = TRIGGER_TASKS, install = "npm i --no-audit", layer = {} } = {}) {
  const state = mkdtempSync(join(temp, "case-"));
  const cli = "modules/trigger.dev/dist/esm";
  const containerfile = JSON.stringify(`FROM node AS build\nRUN ${install}\n`);
  const files = {
    bun: '#!/bin/sh\n[ "$1" = install ] && cp -R "$(dirname "$0")/modules" node_modules\n',
    npm: '#!/bin/sh\n[ "$2" != --broken ]\n',
    "modules/package.json": '{"type":"module"}',
    [`${cli}/config.js`]: `export const loadConfig = async ({ cwd }) => {
      if (!cwd.endsWith("/apps/jobs")) throw new Error("no trigger.config.ts in " + cwd);
      return {};
    };`,
    [`${cli}/build/buildWorker.js`]: `import { writeFileSync } from "node:fs";
    export const buildWorker = async ({ destination }) => {
      writeFileSync(destination + "/Containerfile", ${containerfile});
      const manifest = { runtime: "node-24", indexWorkerEntryPoint: "index.mjs", build: {} };
      return { ...manifest, ...${JSON.stringify(layer)} };
    };`,
    [`${cli}/indexing/indexWorkerManifest.js`]: `export const indexWorkerManifest = async () =>
      (${JSON.stringify({ tasks })});`,
    "modules/@trigger.dev/core/dist/esm/v3/build/index.js":
      'export const alwaysExternal = []; export const execOptionsForRuntime = () => "";',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(state, file)), { recursive: true });
    writeFileSync(join(state, file), text, { mode: 0o755 });
  }
  cpSync(join(ROOT, PRODUCTION), join(state, PRODUCTION));
  return runCommand("trigger", state, { PATH: `${state}:${process.env.PATH}`, HOME: state });
}

describe("the trigger command of deploy-build", () => {
  test("exits 0, says so and names each task when each timezone is supported", () => {
    const { stdout, ...result } = runTrigger();
    expect(result).toMatchObject({
      status: 0,
      errors: [],
      last: "The trigger build is ready to deploy.",
    });
    expect(stdout).toContain("The Trigger index holds 2 tasks: fx.daily, ledger.export\n");
  });

  test("exits 1 and names each schedule with an unsupported timezone", () => {
    const refused = { id: "ledger.snapshot", schedule: { timezone: "Etc/UTC" } };
    const { status, errors } = runTrigger({ tasks: [...TRIGGER_TASKS, refused] });
    expect({ status, errors }).toEqual({
      status: 1,
      errors: [
        'ledger.snapshot: unsupported timezone "Etc/UTC". Use UTC or a name in the list of Node',
      ],
    });
  });

  test("exits 1 when the image cannot install the external packages", () => {
    const { status, errors } = runTrigger({ install: "npm i --broken" });
    expect(status).toBe(1);
    expect(errors).toHaveLength(1);
  });

  test.each([
    ["image", { image: { instructions: [], pkgs: ["no-such-package"] } }],
    ["build.commands", { build: { commands: ["false"] } }],
  ])("exits 1 when a build extension adds %s to the image", (name, layer) => {
    const { status, stderr } = runTrigger({ layer });
    expect(status).toBe(1);
    expect(stderr).toContain(`a build extension adds ${name}, which the PR build does not run`);
  });
});

describe("[control:DEPLOY-BUILD-ZONE] the Trigger index must hold only timezones that Node lists", () => {
  const zones = ["Europe/Berlin", "Europe/London"];
  const index = (...schedules: readonly (string | undefined)[]) => ({
    zones,
    tasks: [
      { id: "ledger.export" },
      ...schedules.map((timezone, at) => ({
        id: `cron.${at}`,
        schedule: { cron: "15 0 * * *", timezone },
      })),
    ],
  });

  test("accepts UTC, a listed region and no timezone", () => {
    expect(judgeTriggerIndex(index("UTC", "Europe/Berlin", undefined))).toEqual([]);
  });

  test("names each task whose timezone is not UTC or in the list of Node", () => {
    const schedules = index("Etc/UTC", "UTC", "utc", "Europe/Berln", "Asia/Kolkata");
    expect(judgeTriggerIndex(schedules)).toEqual([
      'cron.0: unsupported timezone "Etc/UTC". Use UTC or a name in the list of Node',
      'cron.2: unsupported timezone "utc". Use UTC or a name in the list of Node',
      'cron.3: unsupported timezone "Europe/Berln". Use UTC or a name in the list of Node',
      'cron.4: unsupported timezone "Asia/Kolkata". Use UTC or a name in the list of Node',
    ]);
  });

  test("refuses an index with no task, no zone or another shape", () => {
    expect(judgeTriggerIndex({ zones, tasks: [] })).toEqual(["the Trigger index holds no task"]);
    expect(() => parseTriggerIndex({ zones: [], tasks: [{ id: "a" }] })).toThrow();
    expect(() => parseTriggerIndex({ tasks: [{ id: "a" }] })).toThrow();
  });
});

describe("[control:DEPLOY-BUILD-CHECK] the deploy-build job of check.yml", () => {
  const yaml = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8");

  test.each([
    [
      "db-integrity, deploy-build, budget-check]",
      "db-integrity, budget-check]",
      "check aggregator must need deploy-build",
    ],
    ["db-integrity, deploy-build]", "db-integrity]", "budget-check must wait for deploy-build"],
    [
      "bun tooling/ci/deploy-build.ts trigger",
      "true",
      "deploy-build job must run the trigger build when the plan selects it",
    ],
    [
      "contains(fromJson(needs.plan.outputs.deploy_builds), 'api')",
      "false",
      "deploy-build job must run the api build when the plan selects it",
    ],
    ["timeout-minutes: 10", "# no stop", "deploy-build job must have timeout-minutes"],
    [
      "deploy_builds: ${{ steps.select.outputs.deploy_builds }}",
      "deploy_builds: ${{ steps.select.outputs.run_deploy_build }}",
      "plan job must give deploy_builds from the select step",
    ],
    [
      "run_deploy_build: ${{ steps.select.outputs.run_deploy_build }}",
      'run_deploy_build: "false"',
      "plan job must give run_deploy_build from the select step",
    ],
    [
      "!cancelled() && needs.plan.outputs.run_deploy_build == 'true'",
      "false",
      "deploy-build job must run when the plan selects a build",
    ],
    [
      "RUN_DEPLOY_BUILD: ${{ needs.plan.outputs.run_deploy_build }}",
      'RUN_DEPLOY_BUILD: "false"',
      "check aggregator must read run_deploy_build from the plan",
    ],
    [
      "!failure() && !cancelled() && needs.check.result == 'success' && github.event_name == 'push'",
      "github.event_name == 'push'",
      "update-timings must run after a green check that has a skipped job",
    ],
  ])("refuses %s changed to %s", (from, to, violation) => {
    expect(yaml).toContain(from);
    expect(verifyCheckWorkflow(yaml.replace(from, to))).toEqual({
      ok: false,
      violations: [violation],
    });
  });

  const job = "  deploy-build:\n    runs-on: ubuntu-latest\n";
  const checkout = "          filter: blob:none\n      - uses: ./.github/actions/setup\n";
  const trigger = "        run: bun tooling/ci/deploy-build.ts trigger\n";
  const setupOnly = "deploy-build job must have only its setup, its two builds and no other key";

  test.each([
    [
      "a job that continues on an expression",
      job,
      `${job}    continue-on-error: \${{ true }}\n`,
      ["job deploy-build must not set continue-on-error", setupOnly],
    ],
    ["another key of the job", job, `${job}    env:\n      DATABASE_URL: other\n`, [setupOnly]],
    [
      "another ref",
      `${checkout}      - name: trigger bundle\n`,
      `          ref: main\n${checkout}      - name: trigger bundle\n`,
      [setupOnly],
    ],
    [
      "no setup",
      "      - uses: ./.github/actions/setup\n      - name: trigger bundle\n",
      "      - name: trigger bundle\n",
      [setupOnly],
    ],
    [
      "another step",
      "      - name: trigger bundle\n",
      "      - run: git checkout main\n      - name: trigger bundle\n",
      [setupOnly],
    ],
    [
      "another shell",
      trigger,
      `${trigger}        shell: bash -c "{0} || true"\n`,
      ["deploy-build job must run the trigger build when the plan selects it"],
    ],
    [
      "a secret",
      trigger,
      `${trigger}        env:\n          DATABASE_URL: \${{ secrets.DATABASE_URL }}\n`,
      ["deploy-build job must run the trigger build when the plan selects it"],
    ],
  ])("refuses %s in deploy-build", (_, from, to, violations) => {
    expect(yaml.split(from)).toHaveLength(2);
    expect(verifyCheckWorkflow(yaml.replace(from, () => to))).toEqual({ ok: false, violations });
  });

  const steps = z.looseObject({
    jobs: z.looseObject({
      check: z.looseObject({ steps: z.array(z.looseObject({ run: z.string().optional() })) }),
    }),
  });
  const verify = steps.parse(Bun.YAML.parse(yaml)).jobs.check.steps[0]?.run ?? "exit 65";

  function check(event: string, mode: string, selected: string, result: string) {
    const jobs = ["plan", "static", "build", "unit", "db-test", "db-integrity", "budget-check"];
    const needs = Object.fromEntries([
      ...jobs.map((name) => [name, { result: "success" }]),
      ["deploy-build", { result }],
    ]);
    const { status, stdout } = spawnSync("bash", ["-e", "-c", verify], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        EVENT_NAME: event,
        PLAN_MODE: mode,
        NEEDS_JSON: JSON.stringify(needs),
        RUN_UNIT: "true",
        RUN_DB: "true",
        RUN_DB_INTEGRITY: "true",
        RUN_DEPLOY_BUILD: selected,
      },
    });
    return { status, error: /^::error::(.*)$/m.exec(stdout)?.[1] };
  }

  test.each([
    ["pull_request", "affected"],
    ["pull_request", "full"],
    ["merge_group", "full"],
    ["push", "full"],
  ])("a skipped job passes a %s run in %s mode when the plan selects no build", (event, mode) => {
    expect(check(event, mode, "false", "skipped")).toEqual({ status: 0, error: undefined });
    expect(check(event, mode, "true", "success")).toEqual({ status: 0, error: undefined });
  });

  test.each([
    ["true", "failure"],
    ["true", "cancelled"],
    ["true", "skipped"],
    ["", "skipped"],
    ["false", "failure"],
    ["false", "cancelled"],
  ])("with run_deploy_build=%p, a job that is %s stops the run", (selected, result) => {
    for (const [event, mode] of [
      ["pull_request", "affected"],
      ["push", "full"],
    ] as const) {
      const { status, error } = check(event, mode, selected, result);
      expect(status).toBe(1);
      expect(error).toContain("deploy-build");
    }
  });
});

describe("[control:DEPLOY-BUILD-PLAN] the plan names the deploy builds of a run", () => {
  function plan(event: string, before: string, root = ROOT) {
    const directory = mkdtempSync(join(tmpdir(), "deploy-plan-"));
    const output = join(directory, "output");
    try {
      const run = Bun.spawnSync(
        [process.execPath, "tooling/ci/select-affected.ts", "--event", event, "--before", before],
        { cwd: root, env: { ...gitEnv(), GITHUB_OUTPUT: output } },
      );
      expect(run.exitCode).toBe(0);
      return readFileSync(output, "utf8")
        .split("\n")
        .filter((line) => line.includes("deploy_build"));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  const every = ["run_deploy_build=true", 'deploy_builds=["trigger","api"]'];

  function mergeOfPullRequest(change: (root: string) => void) {
    const root = mkdtempSync(join(temp, "repo-"));
    const git = (...args: readonly string[]) =>
      execFileSync("git", ["-c", "user.name=ci", "-c", "user.email=ci@sumdoor.test", ...args], {
        cwd: root,
        env: { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null" },
        stdio: "ignore",
      });
    const commit = (message: string) => {
      git("add", "--all");
      git("commit", "--quiet", "--message", message);
    };
    for (const file of [
      ".dockerignore",
      PRODUCTION,
      "tooling/ci/deploy-filters.ts",
      "tooling/ci/full-run-inputs.json",
      "tooling/ci/select-affected.ts",
      "tooling/ci/shard-tests.ts",
      "tooling/never-name.ts",
      "tooling/proof-scope.ts",
    ]) {
      cpSync(join(ROOT, file), join(root, file));
    }
    git("init", "--quiet", "--initial-branch", "main");
    commit("base");
    git("checkout", "--quiet", "-b", "change");
    change(root);
    commit("change");
    git("checkout", "--quiet", "main");
    writeFileSync(join(root, "bunfig.toml"), "");
    commit("another pull request that changes a deploy input");
    git("merge", "--quiet", "--no-ff", "--message", "merge", "change");
    return root;
  }

  test.each([
    ["a changed .dockerignore", ["api"], (path: string) => writeFileSync(path, "docs\n")],
    ["a deleted .dockerignore", ["api"], (path: string) => rmSync(path)],
    ["an unrelated file", [], (path: string) => writeFileSync(`${path}.md`, "")],
  ] as const)("the merge commit of a pull request with %s builds %j", (_, builds, change) => {
    const root = mergeOfPullRequest((repo) => change(join(repo, ".dockerignore")));
    expect(plan("pull_request", "", root)).toEqual([
      `run_deploy_build=${builds.length > 0}`,
      `deploy_builds=${JSON.stringify(builds)}`,
    ]);
  });

  test("a push with no change to a deploy input builds nothing", () => {
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: ROOT, env: gitEnv() });
    expect(plan("push", head.stdout.toString().trim())).toEqual([
      "run_deploy_build=false",
      "deploy_builds=[]",
    ]);
  });

  test.each([
    ["push", "0".repeat(40)],
    ["push", "f".repeat(40)],
    ["merge_group", ""],
  ])("a %s run whose base %p gives no diff builds everything", (event, before) => {
    expect(plan(event, before)).toEqual(every);
  });
});

const measured = (name: string, durationSeconds: number, steps: Record<string, number> = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  durationSeconds,
  steps: Object.entries(steps).map(([step, seconds]) => ({
    name: step,
    conclusion: "success",
    durationSeconds: seconds,
  })),
});

test("[control:DEPLOY-BUILD-BUDGET] deploy-build only warns over its work limit, has no budgeted step and moves no wall limit", () => {
  const deployBuild = (image: number) =>
    evaluateRunBudgets({
      config: budgets,
      mode: "affected",
      jobs: [
        measured("plan", 5),
        measured("unit (1)", 40, { "unit test shard": 30 }),
        measured("deploy-build", 20 + image, {
          "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1": 3,
          "Run ./.github/actions/setup": 17,
          "trigger bundle": 10,
          "api image": image - 10,
        }),
      ],
    });
  const within = deployBuild(120);
  expect(within.kind).toBe("pass");
  expect(within.warnings).toEqual([]);
  expect(within.effectiveWallSeconds).toBe(45);
  expect(formatSummaryMarkdown(within, "affected")).toContain(
    "| `deploy-build` | 140.0 s | 20.0 s | 120.0 s | 120 s | pass |",
  );
  for (const seconds of [121, 580]) {
    const over = deployBuild(seconds);
    expect(over.kind).toBe("pass");
    expect(over.warnings).toEqual([`job deploy-build worked ${seconds}.0s, exceeding 120s budget`]);
    expect(over.effectiveWallSeconds).toBe(45);
    expect(formatSummaryMarkdown(over, "affected")).toContain(
      `| \`deploy-build\` | ${seconds + 20}.0 s | 20.0 s | ${seconds}.0 s | 120 s | WARN |`,
    );
  }
  expect(Object.keys(budgets.steps).filter((key) => key.startsWith("deploy-build/"))).toEqual([]);
});
