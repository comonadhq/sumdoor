import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { gitEnv, REPO_ROOT } from "./never-name";
import { baseRef, proofScope } from "./proof-scope";

const SCRIPT = join(import.meta.dir, "proof-scope.ts");

describe("proofScope", () => {
  test("[control:P-scope] a changed gate, proof record or formal model needs the proof, and no other change does", () => {
    for (const path of [
      ".github/workflows/check.yml",
      ".github/actions/change-proof/action.yml",
      ".astack/actions/proof/action.yml",
      "tooling/gates.ts",
      "tooling/merge/safe-merge.sh",
      "tooling/docs-check/adr.ts",
      "tooling/forecast/graph.ts",
      ".astack/proof.json",
      "formal/review-loop/ReviewLoop.tla",
    ]) {
      expect(proofScope(["docs/product/programme.md", path, "apps/api/src/index.ts"])).toEqual({
        kind: "required",
        paths: [path],
      });
    }
    expect(
      proofScope([
        "docs/product/decision-log.md",
        "apps/api/src/index.ts",
        "packages/db/src/client.ts",
        "tooling/never-name.sha256",
        "tooling/forecast/schedule.ts",
        "package.json",
        ".github/PULL_REQUEST_TEMPLATE.md",
        ".astack/profile.json",
      ]),
    ).toEqual({ kind: "not_required" });
    expect(proofScope([])).toEqual({ kind: "not_required" });
  });

  test("[control:P-cover] the proof paths cover gates.ts and every module that a docs:check leg imports", () => {
    const manifest = readFileSync(join(REPO_ROOT, "package.json"), "utf8");
    const docsCheck = manifest
      .split("\n")
      .find((line) => line.trimStart().startsWith('"docs:check"'));
    const legs = [...(docsCheck ?? "").matchAll(/bun test \.\/(tooling\/[\w./-]+\.test\.ts)/g)].map(
      (match) => match[1] ?? "",
    );
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const queue = ["tooling/gates.ts", ...legs];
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
    expect(new Set(legs).size).toBe(6);
    expect(seen).toContain("tooling/docs-check/adr.ts");
    expect([...seen].filter((file) => proofScope([file]).kind === "not_required")).toEqual([]);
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
  const identity = ["-c", "user.name=nech", "-c", "user.email=nech@example.invalid"];
  const must = (...args: string[]) => {
    const run = spawnSync("git", ["-C", root, ...identity, ...args], { encoding: "utf8", env });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  };
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const step = (event: string) => {
    writeFileSync(output, "");
    const run = spawnSync(process.execPath, [SCRIPT, event, ""], {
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

  test("a PR that changes only a brief passes with the reason, though its base changed a gate", () => {
    merge("docs", "docs/product/blocks/B07.md");
    expect(step("pull_request")).toEqual({
      code: 0,
      stdout:
        "change-proof: not required (DZ-95): none of the 1 paths changed since HEAD^1 is a gate, a proof record or a formal model\n",
      stderr: "",
      output: "required=false\n",
    });
  });

  test("a PR that changes a gate runs the proof and names the path", () => {
    merge("gate", "tooling/gates.ts");
    expect(step("pull_request")).toEqual({
      code: 0,
      stdout:
        "change-proof: required (DZ-95): 1 of 1 paths changed since HEAD^1 are a gate, a proof record or a formal model:\n  tooling/gates.ts\n",
      stderr: "",
      output: "required=true\n",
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
});
