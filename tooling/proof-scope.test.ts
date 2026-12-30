import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";

import { gitEnv, REPO_ROOT } from "./never-name";
import { baseRef, proofScope } from "./proof-scope";

const SCRIPT = join(import.meta.dir, "proof-scope.ts");
const RUN_FILE =
  /(?<![\w./:$-])(?:\.{1,2}\/)*((?:[\w@-][\w.@-]*\/)+[\w.@-]+\.(?:ts|tsx|mts|cts|js|mjs|cjs|sh))(?![\w.])/g;

function jsonObject(file: string, key: string): object {
  const parsed: unknown = JSON.parse(readFileSync(join(REPO_ROOT, file), "utf8"));
  const value =
    typeof parsed === "object" && parsed !== null && key in parsed
      ? Reflect.get(parsed, key)
      : undefined;
  if (typeof value !== "object" || value === null) throw new Error(`${file} has no ${key} object`);
  return value;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? Reflect.get(value, key)
    : undefined;
}

function yamlList(file: string, keys: readonly string[]): readonly unknown[] {
  const value = keys.reduce(field, Bun.YAML.parse(readFileSync(join(REPO_ROOT, file), "utf8")));
  if (!Array.isArray(value)) throw new Error(`${file} has no list at ${keys.join(".")}`);
  const list: readonly unknown[] = value;
  return list;
}

function scriptsOf(file: string): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(jsonObject(file, "scripts")).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

describe("proofScope", () => {
  test("[control:P-scope] a changed gate file, proof record or formal model needs the proof, and no other change does", () => {
    for (const path of [
      ".github/workflows/check.yml",
      ".github/PULL_REQUEST_TEMPLATE.md",
      ".astack/proof.json",
      ".astack/profile.json",
      "formal/review-loop/ReviewLoop.tla",
      "tooling/gates.ts",
      "tooling/pg-tap.ts",
      "tooling/turbo.json",
      "tooling/package.json",
      "tooling/never-name.sha256",
      "package.json",
      "apps/api/package.json",
      "turbo.json",
      "packages/db/turbo.json",
      "biome.json",
      ".oxlintrc.json",
      "apps/jobs/.oxlintrc.json",
      "bunfig.toml",
      "lefthook.yml",
      "apps/api/tsconfig.json",
      "packages/tsconfig/base.json",
    ]) {
      expect(proofScope(["docs/product/programme.md", path, "apps/api/src/index.ts"])).toEqual({
        kind: "required",
        paths: [path],
      });
    }
    expect(
      proofScope([
        "docs/product/decision-log.md",
        "AGENTS.md",
        "apps/api/src/index.ts",
        "packages/db/src/client.ts",
      ]),
    ).toEqual({ kind: "not_required" });
    expect(proofScope([])).toEqual({ kind: "not_required" });
  });

  test("[control:P-cover] the proof paths cover every script file that a CI step or a gate script names by path, and every module that such a file imports by a relative path", () => {
    const root = scriptsOf("package.json");
    const rootTasks = Object.keys(jsonObject("turbo.json", "tasks")).flatMap((task) =>
      task.startsWith("//#") ? [task.slice(3)] : [],
    );
    const commands = [
      ...[
        ...new Bun.Glob("{.github,.astack}/**/*.{yml,yaml}").scanSync({
          cwd: REPO_ROOT,
          dot: true,
        }),
      ].map((file) => readFileSync(join(REPO_ROOT, file), "utf8")),
      ...scriptsOf("tooling/package.json").values(),
    ];
    const called = (command: string) =>
      [...command.matchAll(/\bbun run ([\w:-]+)/g)].map((match) => match[1] ?? "");
    const reached = new Set<string>();
    const pending = ["docs:check", ...rootTasks, ...commands.flatMap(called)];
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
      if (reached.has(name)) continue;
      reached.add(name);
      const script = root.get(name);
      expect(script, `the root package.json has the script ${name}`).toBeDefined();
      if (script === undefined) continue;
      commands.push(script);
      pending.push(...called(script));
    }
    const run = [
      ...new Set(
        commands.flatMap((command) =>
          [...command.matchAll(RUN_FILE)].map((match) => match[1] ?? ""),
        ),
      ),
    ];
    for (const file of run) expect(existsSync(join(REPO_ROOT, file)), `${file} exists`).toBe(true);
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const queue = run.filter((file) => /\.[mc]?tsx?$/.test(file));
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(join(REPO_ROOT, file), "utf8");
      for (const { path } of transpiler.scanImports(source)) {
        if (!path.startsWith(".")) continue;
        const stem = normalize(join(dirname(file), path));
        const module = [`${stem}.ts`, `${stem}.tsx`, join(stem, "index.ts"), stem].find(
          (candidate) => existsSync(join(REPO_ROOT, candidate)),
        );
        expect(module, `${file} imports ${path}`).toBeDefined();
        if (module !== undefined) queue.push(module);
      }
    }
    expect([...reached]).toEqual(
      expect.arrayContaining(["build", "docs:check", "lint", "lint:root", "test", "typecheck"]),
    );
    expect(run).toEqual(
      expect.arrayContaining([
        "tooling/gates.ts",
        "tooling/pg-tap.ts",
        "tooling/proof-scope.ts",
        "tooling/docs-check.test.ts",
        "tooling/licenses.test.ts",
      ]),
    );
    expect(seen).toContain("tooling/docs-check/adr.ts");
    expect(seen).toContain("tooling/stack/lanes.ts");
    expect(
      [...new Set([...run, ...seen])].filter((file) => proofScope([file]).kind === "not_required"),
    ).toEqual([]);
  });
});

describe("baseRef", () => {
  test("[control:P-base] a pull_request run measures the merge commit against its first parent, and a push run against the commit before the push", () => {
    const before = "a".repeat(40);
    expect(baseRef("pull_request", "", 2)).toEqual({ kind: "base", ref: "HEAD^1" });
    expect(baseRef("pull_request", "", 1)).toEqual({
      kind: "refused",
      reason: "a pull_request run checks out the merge commit of the PR, and HEAD has 1 parents",
    });
    expect(baseRef("merge_group", before, 1)).toEqual({ kind: "base", ref: before });
    expect(baseRef("merge_group", "0".repeat(40), 1)).toEqual({
      kind: "refused",
      reason: `a merge_group run needs the base_sha, not "${"0".repeat(40)}"`,
    });
    expect(baseRef("push", before, 1)).toEqual({ kind: "base", ref: before });
    expect(baseRef("push", "0".repeat(40), 1)).toEqual({
      kind: "refused",
      reason: `a push run needs the commit before the push, not "${"0".repeat(40)}"`,
    });
    expect(baseRef("workflow_dispatch", before, 1)).toEqual({
      kind: "refused",
      reason: 'the event "workflow_dispatch" names no base',
    });
  });
});

describe("[control:P-step] the change-proof step on a test merge commit", () => {
  const root = mkdtempSync(join(tmpdir(), "proof-scope-"));
  const output = join(mkdtempSync(join(tmpdir(), "proof-scope-output-")), "output");
  const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const identity = ["-c", "user.name=sumdoor", "-c", "user.email=sumdoor@example.invalid"];
  const must = (...args: string[]) => {
    const run = spawnSync("git", ["-C", root, ...identity, ...args], { encoding: "utf8", env });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  };
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = (ref: string) => {
    const run = spawnSync("git", ["-C", root, "rev-parse", `${ref}^{commit}`], {
      encoding: "utf8",
      env,
    });
    if (run.status !== 0) throw new Error(`git rev-parse ${ref}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const step = (event: string, before = "") => {
    writeFileSync(output, "");
    const run = spawnSync(process.execPath, [SCRIPT, event, before], {
      cwd: root,
      encoding: "utf8",
      env: { ...gitEnv(), GITHUB_OUTPUT: output },
    });
    return {
      code: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      output: readFileSync(output, "utf8"),
    };
  };
  const merge = (branch: string, path: string) => {
    must("checkout", "-q", "-b", branch, "base");
    write(path, `${branch}\n`);
    must("add", "-A");
    must("commit", "-q", "-m", branch);
    must("checkout", "-q", "main");
    must("merge", "-q", "--no-ff", "--no-edit", branch);
  };

  must("init", "-q", "-b", "main");
  write("README.md", "base\n");
  must("add", "-A");
  must("commit", "-q", "-m", "base");
  must("branch", "base");
  write(".github/workflows/check.yml", "main moved\n");
  must("add", "-A");
  must("commit", "-q", "-m", "a gate change on the base after the PR branched");

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(dirname(output), { recursive: true, force: true });
  });

  test("the change-proof step of check.yml runs in static, is required by check, and runs proof only when required=true", () => {
    const staticSteps = yamlList(".github/workflows/check.yml", ["jobs", "static", "steps"]);
    expect(
      staticSteps
        .filter((step) => field(step, "name") === "change-proof")
        .map((step) => field(step, "uses")),
    ).toEqual(["./.github/actions/change-proof"]);
    const checkNeeds = yamlList(".github/workflows/check.yml", ["jobs", "check", "needs"]);
    expect(checkNeeds).toContain("static");
    const action = yamlList(".github/actions/change-proof/action.yml", ["runs", "steps"]);
    const expression = (body: string) => `\${{ ${body} }}`;
    expect(
      action.map((step) => [
        field(step, "id"),
        field(step, "if"),
        field(step, "env"),
        field(step, "run"),
        field(step, "uses"),
        field(step, "with"),
      ]),
    ).toEqual([
      [
        "scope",
        expression("!cancelled()"),
        {
          EVENT: expression("github.event_name"),
          BEFORE: expression("github.event.before || github.event.merge_group.base_sha"),
        },
        'bun tooling/proof-scope.ts "$EVENT" "$BEFORE"',
        undefined,
        undefined,
      ],
      [
        undefined,
        expression("!cancelled() && steps.scope.outputs.required == 'true'"),
        undefined,
        undefined,
        "./.astack/actions/proof",
        { base: expression("steps.scope.outputs.base") },
      ],
    ]);
  });

  test("[control:NOISE-BASE] the proof action needs the base of the event and gives it to the proof command", () => {
    const file = ".astack/actions/proof/action.yml";
    const input = ["inputs", "base", "required"].reduce(
      field,
      Bun.YAML.parse(readFileSync(join(REPO_ROOT, file), "utf8")),
    );
    expect(input).toBe(true);
    const proof = yamlList(file, ["runs", "steps"]).find(
      (candidate) => field(candidate, "name") === "change-proof",
    );
    expect(field(proof, "if")).toBe("${{ !cancelled() }}");
    const bin = join(dirname(output), "bin");
    const seen = join(dirname(output), "arguments");
    mkdirSync(bin, { recursive: true });
    const [command = ""] = String(field(proof, "run")).split(" ");
    writeFileSync(join(bin, command), '#!/bin/sh\nprintf "%s\\n" "$@" > "$SEEN"\n', {
      mode: 0o755,
    });
    const run = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", String(field(proof, "run"))],
      { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, SEEN: seen, BASE: commit("main") } },
    );
    expect(run.status).toBe(0);
    expect(readFileSync(seen, "utf8")).toBe(`check\nproof\n--base\n${commit("main")}\n`);
    expect(field(proof, "env")).toEqual({ BASE: "${{ inputs.base }}" });
  });

  test("[control:NOISE-BASE-PUSH] a push run gives the commit before the push, not a base that main has passed", () => {
    must("checkout", "-q", "-b", "push", "main");
    const before = commit("HEAD");
    write("tooling/gates.ts", "push\n");
    must("add", "-A");
    must("commit", "-q", "-m", "a squash merge");
    expect(step("push", before)).toMatchObject({
      code: 0,
      output: `required=true\nbase=${before}\n`,
    });
    must("checkout", "-q", "main");
  });

  test("a PR that changes only a brief passes with the reason, though its base changed a gate", () => {
    merge("docs", "docs/product/blocks/B07.md");
    expect(step("pull_request")).toEqual({
      code: 0,
      stdout:
        "change-proof: not required (DZ-95): none of the 1 paths changed since HEAD^1 is a gate, a proof record or a formal model\n",
      stderr: "",
      output: `required=false\nbase=${commit("HEAD^1")}\n`,
    });
  });

  test("a PR that changes a gate runs the proof and names the path", () => {
    merge("gate", "tooling/gates.ts");
    expect(step("pull_request")).toEqual({
      code: 0,
      stdout:
        "change-proof: required (DZ-95): 1 of 1 paths changed since HEAD^1 are a gate, a proof record or a formal model:\n  tooling/gates.ts\n",
      stderr: "",
      output: `required=true\nbase=${commit("HEAD^1")}\n`,
    });
  });

  test("a pull_request run on a commit that is not a merge fails and writes no output", () => {
    must("checkout", "-q", "gate");
    expect(step("pull_request")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "change-proof: a pull_request run checks out the merge commit of the PR, and HEAD has 1 parents\n",
      output: "",
    });
  });

  test("a PR that moves a gate file out of the proof paths runs the proof and names the old path", () => {
    must("checkout", "-q", "-b", "move", "main");
    mkdirSync(join(root, "ci"), { recursive: true });
    must("mv", ".github/workflows/check.yml", "ci/check.yml");
    must("commit", "-q", "-m", "move");
    must("checkout", "-q", "main");
    must("merge", "-q", "--no-ff", "--no-edit", "move");
    expect(step("pull_request")).toEqual({
      code: 0,
      stdout:
        "change-proof: required (DZ-95): 1 of 2 paths changed since HEAD^1 are a gate, a proof record or a formal model:\n  .github/workflows/check.yml\n",
      stderr: "",
      output: `required=true\nbase=${commit("HEAD^1")}\n`,
    });
  });
});
