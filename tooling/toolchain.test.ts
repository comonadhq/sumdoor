// The tests run on the bun the repository pins (root package.json `packageManager`). A CI step can
// replace the runner's bun without a word: `supabase/setup-cli` v3.0.1 sets up its own bun from its
// `.bun-version` over the one `oven-sh/setup-bun` installed, and every later step then runs that
// bun (AGENTS.md §9, DS-108). check.yml sets the pinned bun up again after it; this is what turns
// red, naming both versions, when a step like it lands ahead of `bun run test`.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  checkWorkflowFiles,
  checkWorkflowRunners,
  inspectWorkflowFile,
  type WorkflowFile,
} from "./workflow-runners";

const ROOT = resolve(import.meta.dir, "..");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const ghaExpr = (expr: string) => ["$", "{{ ", expr, " }}"].join("");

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

  test("[control:CI-CLEANUP] check.yml sets the pinned bun up again after supabase/setup-cli, resets cleanly before db start, and stops supabase as the final always() step", () => {
    const parsed: unknown = Bun.YAML.parse(
      readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8"),
    );
    const jobs = isRecord(parsed) && isRecord(parsed.jobs) ? parsed.jobs : undefined;
    const checkJob = jobs && isRecord(jobs.check) ? jobs.check : undefined;
    const rawSteps = checkJob && Array.isArray(checkJob.steps) ? checkJob.steps : [];
    const steps = rawSteps.filter(isRecord);
    expect(steps.length).toBe(rawSteps.length);
    const at = (predicate: (step: Record<string, unknown>) => boolean, from = 0) => {
      const i = steps.findIndex((step, n) => n >= from && predicate(step));
      return i < 0 ? Number.NaN : i;
    };
    const str = (step: Record<string, unknown>, key: string) =>
      typeof step[key] === "string" ? step[key] : "";
    const setupCli = at((s) => str(s, "uses").startsWith("supabase/setup-cli@"));
    const setupBunAgain = at(
      (s) =>
        str(s, "uses").startsWith("oven-sh/setup-bun@") &&
        isRecord(s.with) &&
        s.with["bun-version-file"] === "package.json",
      setupCli,
    );
    const dbStart = at((s) => s.name === "supabase db start");
    const dbReset = at((s) => s.name === "supabase db reset");
    const run = at((s) => s.name === "test" && str(s, "run").trim() === "bun run test");
    const rolesCheck = at((s) => s.name === "runtime roles switch as designed");
    const seedCheck = at((s) => s.name === "seed replays unchanged");
    const pgTap = at((s) => s.name === "supabase test db");
    const dbStop = at((s) => s.name === "supabase stop");
    expect(
      [setupCli, setupBunAgain, dbStart, dbReset, run, rolesCheck, seedCheck, pgTap, dbStop].every(
        Number.isInteger,
      ),
    ).toBe(true);
    expect(setupCli).toBeLessThan(setupBunAgain);
    expect(setupBunAgain).toBeLessThan(dbStart);
    expect(dbStart).toBeLessThan(dbReset);
    // The database-backed tests of packages/db and tooling/stack need the replayed database.
    expect(dbReset).toBeLessThan(run);
    expect(run).toBeLessThan(rolesCheck);
    expect(rolesCheck).toBeLessThan(seedCheck);
    expect(seedCheck).toBeLessThan(pgTap);
    expect(pgTap).toBeLessThan(dbStop);
    expect(dbStop).toBe(steps.length - 1);

    const startStep = steps[dbStart];
    expect(startStep?.["working-directory"]).toBe("packages/supabase");
    const startRun = startStep ? str(startStep, "run") : "";
    expect(startRun).toMatch(/supabase stop --no-backup[\s\S]*supabase db start/);

    const stopStep = steps[dbStop];
    expect(stopStep?.["working-directory"]).toBeUndefined();
    const stopIf = stopStep ? str(stopStep, "if").trim() : "";
    expect(stopIf === "always()" || stopIf === ghaExpr("always()")).toBe(true);
    const stopRun = stopStep ? str(stopStep, "run") : "";
    expect(stopRun).toContain("packages/supabase/supabase/config.toml");
    expect(stopRun).toContain("command -v supabase");
    expect(stopRun).toContain("supabase stop --no-backup --workdir packages/supabase");
    expect(stopRun).not.toContain("|| true");
  });
});

describe("[control:CI-RUNNER] GitHub Actions self-hosted runner policy", () => {
  test("every non-reusable job under .github/workflows runs on self-hosted", () => {
    const dir = resolve(ROOT, ".github/workflows");
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort();
    expect(files).toContain("check.yml");
    const workflowFiles: WorkflowFile[] = files.map((file) => ({
      file,
      yamlText: readFileSync(resolve(dir, file), "utf8"),
    }));
    const checkInspected = inspectWorkflowFile(
      "check.yml",
      readFileSync(resolve(dir, "check.yml"), "utf8"),
    );
    expect(checkInspected.violations).toEqual([]);
    expect(checkInspected.jobs.some((entry) => entry.job === "check")).toBe(true);
    expect(checkWorkflowFiles(workflowFiles)).toEqual({
      ok: true,
      checked: expect.any(Number),
    });
  });

  test("refuses GitHub-hosted, unlabelled, malformed, and external reusable workflow inputs while admitting self-hosted forms", () => {
    expect(checkWorkflowFiles([])).toEqual({
      ok: false,
      violations: ["no workflow files found"],
    });
    expect(checkWorkflowRunners([])).toEqual({
      ok: false,
      violations: ["no workflow jobs found"],
    });
    expect(
      checkWorkflowRunners([
        { file: "check.yml", job: "check", runsOn: "ubuntu-latest" },
        { file: "deploy.yml", job: "ship", runsOn: ["linux", "x64"] },
        { file: "broken.yml", job: "missing", runsOn: undefined },
        { file: "bad-arr.yml", job: "j1", runsOn: ["self-hosted", 123] },
        { file: "blank-arr.yml", job: "j2", runsOn: ["self-hosted", "  "] },
        { file: "bad-group.yml", job: "j3", runsOn: { group: 42, labels: ["self-hosted"] } },
        { file: "blank-group.yml", job: "j4", runsOn: { group: "", labels: ["self-hosted"] } },
        {
          file: "extra-key.yml",
          job: "j5",
          runsOn: { group: "default", labels: ["self-hosted"], extra: true },
        },
        { file: "group-only.yml", job: "j6", runsOn: { group: "self-hosted" } },
        {
          file: "obj-hosted.yml",
          job: "j7",
          runsOn: { group: "default", labels: "ubuntu-latest" },
        },
        { file: "expr.yml", job: "j8", runsOn: ghaExpr("matrix.os") },
        { file: "padded.yml", job: "j9", runsOn: " self-hosted " },
        { file: "cased.yml", job: "j10", runsOn: "Self-Hosted" },
      ]),
    ).toEqual({
      ok: false,
      violations: [
        "check.yml:check uses non-self-hosted runner",
        "deploy.yml:ship uses non-self-hosted runner",
        "broken.yml:missing uses non-self-hosted runner",
        "bad-arr.yml:j1 uses non-self-hosted runner",
        "blank-arr.yml:j2 uses non-self-hosted runner",
        "bad-group.yml:j3 uses non-self-hosted runner",
        "blank-group.yml:j4 uses non-self-hosted runner",
        "extra-key.yml:j5 uses non-self-hosted runner",
        "group-only.yml:j6 uses non-self-hosted runner",
        "obj-hosted.yml:j7 uses non-self-hosted runner",
        "expr.yml:j8 uses non-self-hosted runner",
        "padded.yml:j9 uses non-self-hosted runner",
        "cased.yml:j10 uses non-self-hosted runner",
      ],
    });
    expect(
      checkWorkflowRunners([
        { file: "a.yml", job: "j1", runsOn: "self-hosted" },
        { file: "b.yml", job: "j2", runsOn: ["self-hosted", "linux", "x64"] },
        { file: "c.yml", job: "j3", runsOn: { group: "default", labels: ["self-hosted"] } },
        { file: "d.yml", job: "j4", runsOn: { group: "default", labels: "self-hosted" } },
      ]),
    ).toEqual({ ok: true, checked: 4 });
    expect(
      inspectWorkflowFile(
        "caller.yml",
        "jobs:\n  call:\n    uses: ./.github/workflows/check.yml\n  run:\n    runs-on: self-hosted\n",
      ),
    ).toEqual({
      jobs: [{ file: "caller.yml", job: "run", runsOn: "self-hosted" }],
      localRefs: [{ caller: "caller.yml:call", target: "check.yml" }],
      violations: [],
    });
    expect(
      checkWorkflowFiles([
        { file: "check.yml", yamlText: "jobs:\n  check:\n    runs-on: self-hosted\n" },
        {
          file: "caller.yml",
          yamlText: "jobs:\n  call:\n    uses: ./.github/workflows/unscanned.yml\n",
        },
      ]),
    ).toEqual({
      ok: false,
      violations: ["caller.yml:call references unscanned workflow unscanned.yml"],
    });
    expect(
      checkWorkflowFiles([
        { file: "syntax.yml", yamlText: "jobs:\n  bad: [\n" },
        {
          file: "multi.yml",
          yamlText:
            "---\njobs:\n  a:\n    runs-on: self-hosted\n---\njobs:\n  b:\n    runs-on: ubuntu-latest\n",
        },
        { file: "typo.yml", yamlText: "job:\n  ship:\n    runs-on: ubuntu-latest\n" },
        { file: "null-jobs.yml", yamlText: "jobs: null\n" },
        { file: "empty-jobs.yml", yamlText: "jobs: {}\n" },
        { file: "scalar.yml", yamlText: "jobs:\n  ship: ubuntu-latest\n" },
        {
          file: "ext.yml",
          yamlText: "jobs:\n  call:\n    uses: other/repo/.github/workflows/ci.yml@main\n",
        },
        { file: "empty-uses.yml", yamlText: "jobs:\n  call:\n    uses: ''\n" },
        {
          file: "traversal.yml",
          yamlText: "jobs:\n  call:\n    uses: ./.github/workflows/../evil.yml\n",
        },
        {
          file: "nested.yml",
          yamlText: "jobs:\n  call:\n    uses: ./.github/workflows/sub/hosted.yml\n",
        },
        {
          file: "spaces.yml",
          yamlText: "jobs:\n  call:\n    uses: './.github/workflows/   '\n",
        },
        {
          file: "upper-ext.yml",
          yamlText: "jobs:\n  call:\n    uses: ./.github/workflows/hosted.YML\n",
        },
        {
          file: "at-ref.yml",
          yamlText: "jobs:\n  call:\n    uses: ./.github/workflows/check.yml@main\n",
        },
        {
          file: "uses-and-runs-on.yml",
          yamlText:
            "jobs:\n  call:\n    uses: ./.github/workflows/check.yml\n    runs-on: self-hosted\n",
        },
      ]),
    ).toEqual({
      ok: false,
      violations: [
        "syntax.yml: invalid workflow YAML",
        "multi.yml: workflow must be a single YAML mapping",
        "typo.yml: workflow declares no jobs mapping",
        "null-jobs.yml: workflow declares no jobs mapping",
        "empty-jobs.yml: workflow declares no jobs mapping",
        "scalar.yml:ship is not a job mapping",
        "ext.yml:call uses external or invalid reusable workflow",
        "empty-uses.yml:call uses external or invalid reusable workflow",
        "traversal.yml:call uses external or invalid reusable workflow",
        "nested.yml:call uses external or invalid reusable workflow",
        "spaces.yml:call uses external or invalid reusable workflow",
        "upper-ext.yml:call uses external or invalid reusable workflow",
        "at-ref.yml:call uses external or invalid reusable workflow",
        "uses-and-runs-on.yml:call uses external or invalid reusable workflow",
      ],
    });
  });
});

// `bun run test` is `turbo test`. turbo hashes a task by its own package's files, so a cached pass
// of a test that reads the database would be replayed with the stack stopped, or after a CHECK
// changed in SQL only (AGENTS.md §9, "turbo replays a whole-repository gate from cache"). Each
// package whose tests read the database turns caching off for `test` in its own turbo.json.
describe("the database-backed tests under `bun run test`", () => {
  test("turbo never replays @nech/api's, @nech/db's or tooling's tests from cache", () => {
    for (const name of ["@nech/api", "@nech/db", "@nech/tooling"]) {
      expect([name, resolvedTestTask(name).cache]).toEqual([name, false]);
    }
  });

  test("the db and api tests are given DATABASE_URL, and the api tests CI, which turbo's strict mode otherwise withholds", () => {
    // packages/db/src/test/database.ts reads DATABASE_URL and falls back to the default stack.
    // Without this the tests of a shell that names another database ran, green, against the default
    // stack.
    const passed = [
      ["@nech/api", ["CI", "DATABASE_URL"]],
      ["@nech/db", ["DATABASE_URL"]],
    ] as const;
    for (const [name, variables] of passed) {
      const { envMode, passThroughEnv } = resolvedTestTask(name);
      expect([name, envMode, passThroughEnv]).toEqual([name, "strict", variables]);
    }
  });
});
