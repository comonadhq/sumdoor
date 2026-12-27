// The tests run on the bun the repository pins (root package.json `packageManager`). A CI step can
// replace the runner's bun without a word: `supabase/setup-cli` v3.0.1 sets up its own bun from its
// `.bun-version` over the one `oven-sh/setup-bun` installed, and every later step then runs that
// bun (AGENTS.md §9, DS-108). check.yml sets the pinned bun up again after it; this is what turns
// red, naming both versions, when a step like it lands ahead of `bun run test`.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkHostedWorkflows, type WorkflowSource } from "./workflow-runners";

const ROOT = resolve(import.meta.dir, "..");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** What turbo resolves a package's `test` task to, read with a dry run that executes nothing. */
function resolvedTestTask(name: string) {
  const run = Bun.spawnSync(
    [resolve(ROOT, "node_modules/.bin/turbo"), "run", "test", `--filter=${name}`, "--dry=json"],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0) throw new Error(`turbo --dry=json failed:\n${run.stderr.toString()}`);
  const plan: unknown = JSON.parse(run.stdout.toString());
  const tasks: unknown[] = isRecord(plan) && Array.isArray(plan.tasks) ? plan.tasks : [];
  const task = tasks.find((t) => isRecord(t) && t.taskId === `${name}#test`);
  const definition = isRecord(task) ? task.resolvedTaskDefinition : undefined;
  if (!isRecord(task) || !isRecord(definition)) throw new Error(`turbo plans no ${name}#test`);
  return {
    envMode: task.envMode,
    cache: definition.cache,
    passThroughEnv: definition.passThroughEnv,
  };
}

describe("the toolchain the tests run on", () => {
  test("bun is the version package.json pins", () => {
    const manifest = readFileSync(resolve(ROOT, "package.json"), "utf8");
    const pinned = /^ {2}"packageManager": "bun@(\d+\.\d+\.\d+)",$/m.exec(manifest)?.[1];
    expect(pinned).toBeDefined();
    expect(`bun ${Bun.version}`).toBe(`bun ${pinned}`);
  });

  test("setup-supabase sets the pinned bun up again after supabase/setup-cli, before the stack starts and resets, and every DB job in check.yml invokes it before DB tests", () => {
    const actionParsed: unknown = Bun.YAML.parse(
      readFileSync(resolve(ROOT, ".github/actions/setup-supabase/action.yml"), "utf8"),
    );
    const runs = isRecord(actionParsed) && isRecord(actionParsed.runs) ? actionParsed.runs : {};
    const actionSteps = Array.isArray(runs.steps) ? runs.steps.filter(isRecord) : [];
    const setupCli = actionSteps.findIndex(
      (step) => typeof step.uses === "string" && step.uses.startsWith("supabase/setup-cli@"),
    );
    const setupBunAgain = actionSteps.findIndex(
      (step, idx) =>
        idx > setupCli &&
        typeof step.uses === "string" &&
        step.uses.startsWith("oven-sh/setup-bun@") &&
        isRecord(step.with) &&
        step.with["bun-version-file"] === "package.json",
    );
    const stackStart = actionSteps.findIndex(
      (step) => typeof step.run === "string" && step.run.startsWith("supabase start"),
    );
    const dbReset = actionSteps.findIndex((step) => step.name === "supabase db reset");
    expect(setupCli).toBeGreaterThan(-1);
    expect(setupBunAgain).toBeGreaterThan(setupCli);
    expect(stackStart).toBeGreaterThan(setupBunAgain);
    expect(dbReset).toBeGreaterThan(stackStart);

    const parsed: unknown = Bun.YAML.parse(
      readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8"),
    );
    const jobs = isRecord(parsed) && isRecord(parsed.jobs) ? parsed.jobs : {};
    const dbJobs: string[] = [];
    for (const [name, rawJob] of Object.entries(jobs)) {
      if (!isRecord(rawJob) || !Array.isArray(rawJob.steps)) continue;
      const steps = rawJob.steps.filter(isRecord);
      const setupSupabase = steps.findIndex(
        (step) => step.uses === "./.github/actions/setup-supabase",
      );
      if (setupSupabase === -1) continue;
      dbJobs.push(name);
      const firstDbTest = steps.findIndex(
        (step, idx) =>
          idx > setupSupabase &&
          typeof step.run === "string" &&
          (step.run.includes("turbo test") ||
            step.run.includes("bun test") ||
            step.run.includes("shard-tests.ts") ||
            step.run.includes("pg-tap.ts")),
      );
      expect([name, firstDbTest]).not.toEqual([name, -1]);
      expect(setupSupabase).toBeLessThan(firstDbTest);
    }
    expect(dbJobs.sort()).toEqual(["db-integrity", "db-test"]);
  });

  test("[control:CI-HOSTED-RUNNER] every workflow job under .github/workflows runs on ubuntu-latest", () => {
    const dir = resolve(ROOT, ".github/workflows");
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort();
    expect(files).toContain("check.yml");
    const sources: WorkflowSource[] = files.map((file) => ({
      file,
      yamlText: readFileSync(resolve(dir, file), "utf8"),
    }));
    expect(checkHostedWorkflows(sources)).toEqual({
      ok: true,
      checked: expect.any(Number),
    });
    expect(
      checkHostedWorkflows([
        { file: "self.yml", yamlText: "jobs:\n  check:\n    runs-on: self-hosted\n" },
        { file: "arr.yml", yamlText: "jobs:\n  check:\n    runs-on: [ubuntu-latest]\n" },
        { file: "missing.yml", yamlText: "jobs:\n  check:\n    steps: []\n" },
        {
          file: "reusable.yml",
          yamlText: "jobs:\n  call:\n    uses: ./.github/workflows/check.yml\n",
        },
        {
          file: "multi.yml",
          yamlText:
            "---\njobs:\n  a:\n    runs-on: ubuntu-latest\n---\njobs:\n  b:\n    runs-on: self-hosted\n",
        },
        { file: "bad.yml", yamlText: "jobs:\n  check: [\n" },
        { file: "empty.yml", yamlText: "jobs: {}\n" },
      ]),
    ).toEqual({
      ok: false,
      violations: [
        "self.yml:check must run on ubuntu-latest",
        "arr.yml:check must run on ubuntu-latest",
        "missing.yml:check must run on ubuntu-latest",
        "reusable.yml:call must run on ubuntu-latest",
        "multi.yml: workflow declares no jobs mapping",
        "bad.yml: invalid workflow YAML",
        "empty.yml: workflow declares no jobs mapping",
      ],
    });
    expect(checkHostedWorkflows([])).toEqual({
      ok: false,
      violations: ["no workflow files found"],
    });
  });
});

// `bun run test` is `turbo test`. turbo hashes a task by its own package's files, so a cached pass
// of a test that reads the database would be replayed with the stack stopped, or after a CHECK
// changed in SQL only (AGENTS.md §9, "turbo replays a whole-repository gate from cache"). Each
// package whose tests read the database turns caching off for `test` in its own turbo.json.
describe("the database-backed tests under `bun run test`", () => {
  test("turbo never replays @sumdoor/api's, @sumdoor/db's or tooling's tests from cache", () => {
    for (const name of ["@sumdoor/api", "@sumdoor/db", "@sumdoor/tooling"]) {
      expect([name, resolvedTestTask(name).cache]).toEqual([name, false]);
    }
  });

  test("the db, api and tooling tests are given DATABASE_URL, and the api tests CI, SUMDOOR_TODAY and the address and key of the Storage API, which turbo's strict mode otherwise withholds", () => {
    // packages/db/src/test/database.ts reads DATABASE_URL and falls back to the default stack.
    // Without this the tests of a shell that names another database ran, green, against the default
    // stack.
    const passed = [
      [
        "@sumdoor/api",
        ["CI", "DATABASE_URL", "SUMDOOR_TODAY", "SUPABASE_SECRET_KEY", "SUPABASE_URL"],
      ],
      ["@sumdoor/db", ["DATABASE_URL"]],
      ["@sumdoor/tooling", ["CI", "DATABASE_URL", "MCP_CONTRACT_OWNER_JWT", "MCP_CONTRACT_URL"]],
    ] as const;
    for (const [name, variables] of passed) {
      const { envMode, passThroughEnv } = resolvedTestTask(name);
      expect([name, envMode, passThroughEnv]).toEqual([name, "strict", variables]);
    }
  });
});
