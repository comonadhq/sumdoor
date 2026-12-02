import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnv, REPO_ROOT } from "../never-name";
import { type HooksConfigInput, verifyHooksConfig } from "./hooks-config";

function readRepoHooksConfig(): HooksConfigInput {
  const pkg: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  const scripts =
    typeof pkg === "object" && pkg !== null && "scripts" in pkg
      ? Reflect.get(pkg, "scripts")
      : undefined;
  const prepareScript =
    typeof scripts === "object" &&
    scripts !== null &&
    typeof Reflect.get(scripts, "prepare") === "string"
      ? String(Reflect.get(scripts, "prepare"))
      : undefined;

  const preCommitPath = join(REPO_ROOT, ".githooks/pre-commit");
  const prePushPath = join(REPO_ROOT, ".githooks/pre-push");
  const preCommitExists = existsSync(preCommitPath);
  const prePushExists = existsSync(prePushPath);

  const fullRunRaw: unknown = JSON.parse(
    readFileSync(join(REPO_ROOT, "tooling/ci/full-run-inputs.json"), "utf8"),
  );
  const globsRaw =
    typeof fullRunRaw === "object" && fullRunRaw !== null && "globs" in fullRunRaw
      ? Reflect.get(fullRunRaw, "globs")
      : [];
  const fullRunGlobs = Array.isArray(globsRaw)
    ? globsRaw.filter((value): value is string => typeof value === "string")
    : [];

  return {
    prepareScript,
    preCommitScript: preCommitExists ? readFileSync(preCommitPath, "utf8") : undefined,
    preCommitExecutable: preCommitExists ? (statSync(preCommitPath).mode & 0o111) !== 0 : false,
    prePushScript: prePushExists ? readFileSync(prePushPath, "utf8") : undefined,
    prePushExecutable: prePushExists ? (statSync(prePushPath).mode & 0o111) !== 0 : false,
    checkWorkflowYaml: readFileSync(join(REPO_ROOT, ".github/workflows/check.yml"), "utf8"),
    fullRunGlobs,
  };
}

describe("verifyHooksConfig", () => {
  test("[control:CI-HOOKS-CONFIG] admits the repository git hooks configuration", () => {
    expect(verifyHooksConfig(readRepoHooksConfig())).toEqual({ kind: "valid" });
  });

  test("rejects missing prepare, non-executable hooks, uncomposed pre-push, or missing index snapshot guard", () => {
    const base = readRepoHooksConfig();

    expect(verifyHooksConfig({ ...base, prepareScript: undefined }).kind).toBe("invalid");
    expect(verifyHooksConfig({ ...base, preCommitExecutable: false }).kind).toBe("invalid");

    const relaxedPreCommit = verifyHooksConfig({
      ...base,
      preCommitScript: "#!/usr/bin/env bash\nbiome check .\n",
    });
    expect(relaxedPreCommit.kind).toBe("invalid");
    if (relaxedPreCommit.kind === "invalid") {
      expect(relaxedPreCommit.violations).toContain(
        ".githooks/pre-commit must inspect staged files only",
      );
      expect(relaxedPreCommit.violations).toContain(
        ".githooks/pre-commit must format staged files with bun fmt",
      );
      expect(relaxedPreCommit.violations).toContain(
        ".githooks/pre-commit must check staged index snapshots for partially staged files",
      );
    }

    const chainedPrePush = verifyHooksConfig({
      ...base,
      prePushScript:
        "#!/usr/bin/env bash\nbun fmt --check\nbiome check --error-on-warnings .\nturbo typecheck\n# 0000000000000000000000000000000000000000\n",
    });
    expect(chainedPrePush.kind).toBe("invalid");
    if (chainedPrePush.kind === "invalid") {
      expect(chainedPrePush.violations).toContain(
        ".githooks/pre-push must compose format, lint, and typecheck via tooling/gates.ts",
      );
    }
  });

  test("[control:CI-HOOKS-PARITY] rejects hooks that run checks not enforced in CI", () => {
    const base = readRepoHooksConfig();
    const withoutCiLint = verifyHooksConfig({
      ...base,
      checkWorkflowYaml: base.checkWorkflowYaml.replaceAll("bun run lint", "echo skipped"),
    });
    expect(withoutCiLint.kind).toBe("invalid");
    if (withoutCiLint.kind === "invalid") {
      expect(withoutCiLint.violations).toContain(
        "CI check.yml must enforce lint to match local hooks",
      );
    }
  });
});

describe("[control:CI-HOOKS-RUNTIME] live git hook execution", () => {
  test("pre-commit formats clean files with bun fmt, checks index snapshots for partial staging, and rejects staged warnings", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "sumdoor-hooks-commit-"));
    const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) =>
      spawnSync(
        "git",
        ["-C", sandbox, "-c", "user.name=sumdoor", "-c", "user.email=s@example.invalid", ...args],
        { encoding: "utf8", env },
      );

    try {
      expect(git("init", "-q", "-b", "main").status).toBe(0);
      mkdirSync(join(sandbox, ".githooks"), { recursive: true });
      copyFileSync(join(REPO_ROOT, ".githooks/pre-commit"), join(sandbox, ".githooks/pre-commit"));
      chmodSync(join(sandbox, ".githooks/pre-commit"), 0o755);
      copyFileSync(join(REPO_ROOT, "bunfig.toml"), join(sandbox, "bunfig.toml"));
      copyFileSync(join(REPO_ROOT, ".prettierignore"), join(sandbox, ".prettierignore"));
      copyFileSync(join(REPO_ROOT, "biome.json"), join(sandbox, "biome.json"));
      symlinkSync(join(REPO_ROOT, "node_modules"), join(sandbox, "node_modules"));
      expect(git("config", "core.hooksPath", ".githooks").status).toBe(0);

      writeFileSync(join(sandbox, "clean.ts"), "export const   answer=42\n");
      expect(git("add", "clean.ts").status).toBe(0);
      const t0 = performance.now();
      const cleanCommit = git("commit", "-m", "format clean file");
      expect(cleanCommit.status).toBe(0);
      expect(performance.now() - t0).toBeLessThan(9000);
      expect(readFileSync(join(sandbox, "clean.ts"), "utf8")).toBe("export const answer = 42;\n");

      writeFileSync(join(sandbox, "partial-ok.ts"), "export const validStaged = 1;\n");
      expect(git("add", "partial-ok.ts").status).toBe(0);
      writeFileSync(
        join(sandbox, "partial-ok.ts"),
        "export function brokenUnstaged(unused: number): number { return 1; }\n",
      );
      const validIndexCommit = git("commit", "-m", "valid index ignores broken unstaged edit");
      expect(validIndexCommit.status).toBe(0);
      expect(git("show", "HEAD:partial-ok.ts").stdout).toBe("export const validStaged = 1;\n");
      expect(readFileSync(join(sandbox, "partial-ok.ts"), "utf8")).toContain("brokenUnstaged");

      writeFileSync(
        join(sandbox, "partial-bad.ts"),
        "export function badStaged(unused: number): number { return 1; }\n",
      );
      expect(git("add", "partial-bad.ts").status).toBe(0);
      writeFileSync(join(sandbox, "partial-bad.ts"), "export const fixedUnstaged = 2;\n");
      const badIndexCommit = git("commit", "-m", "broken index fails even if working tree fixed");
      expect(badIndexCommit.status).not.toBe(0);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("pre-push skips delete-only pushes and composes format, lint, and typecheck without short-circuiting", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "sumdoor-hooks-push-"));
    const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) =>
      spawnSync(
        "git",
        ["-C", sandbox, "-c", "user.name=sumdoor", "-c", "user.email=s@example.invalid", ...args],
        { encoding: "utf8", env },
      );

    try {
      expect(git("init", "-q", "-b", "main").status).toBe(0);
      mkdirSync(join(sandbox, ".githooks"), { recursive: true });
      mkdirSync(join(sandbox, "tooling"), { recursive: true });
      mkdirSync(join(sandbox, "packages/sample"), { recursive: true });
      copyFileSync(join(REPO_ROOT, ".githooks/pre-push"), join(sandbox, ".githooks/pre-push"));
      chmodSync(join(sandbox, ".githooks/pre-push"), 0o755);
      copyFileSync(join(REPO_ROOT, "bunfig.toml"), join(sandbox, "bunfig.toml"));
      copyFileSync(join(REPO_ROOT, ".prettierignore"), join(sandbox, ".prettierignore"));
      copyFileSync(join(REPO_ROOT, "biome.json"), join(sandbox, "biome.json"));
      copyFileSync(join(REPO_ROOT, "tooling/gates.ts"), join(sandbox, "tooling/gates.ts"));
      symlinkSync(join(REPO_ROOT, "node_modules"), join(sandbox, "node_modules"));
      writeFileSync(
        join(sandbox, "package.json"),
        `${JSON.stringify(
          {
            name: "sandbox",
            private: true,
            packageManager: "bun@1.4.5",
            workspaces: ["packages/*"],
          },
          null,
          2,
        )}\n`,
      );
      writeFileSync(
        join(sandbox, "turbo.json"),
        `${JSON.stringify({ $schema: "https://turborepo.dev/schema.json", tasks: { typecheck: {} } }, null, 2)}\n`,
      );
      writeFileSync(
        join(sandbox, "packages/sample/package.json"),
        `${JSON.stringify({ name: "@sandbox/sample", scripts: { typecheck: "echo typecheck-ok" } }, null, 2)}\n`,
      );
      writeFileSync(join(sandbox, "packages/sample/index.ts"), "export const ok = 1;\n");
      expect(git("add", "-A").status).toBe(0);
      expect(git("commit", "-q", "-m", "init").status).toBe(0);

      const deleteRun = spawnSync(join(sandbox, ".githooks/pre-push"), [], {
        cwd: sandbox,
        encoding: "utf8",
        env,
        input:
          "(delete) 0000000000000000000000000000000000000000 refs/heads/old 1111111111111111111111111111111111111111\n",
      });
      expect(deleteRun.status).toBe(0);

      const t0 = performance.now();
      const passRun = spawnSync(join(sandbox, ".githooks/pre-push"), [], {
        cwd: sandbox,
        encoding: "utf8",
        env,
        input:
          "refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 0000000000000000000000000000000000000000\n",
      });
      expect(passRun.status).toBe(0);
      expect(performance.now() - t0).toBeLessThan(9000);
      expect(passRun.stdout).toContain("=== gates: 3 PASS, 0 FAIL, 0 SKIP");

      writeFileSync(
        join(sandbox, "packages/sample/index.ts"),
        "export function bad(unused: number): number {\n  return 1;\n}\n",
      );
      const composedFailRun = spawnSync(join(sandbox, ".githooks/pre-push"), [], {
        cwd: sandbox,
        encoding: "utf8",
        env,
        input:
          "refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 0000000000000000000000000000000000000000\n",
      });
      expect(composedFailRun.status).not.toBe(0);
      expect(composedFailRun.stdout).toContain("PASS format");
      expect(composedFailRun.stdout).toContain("FAIL lint");
      expect(composedFailRun.stdout).toContain("PASS typecheck");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
