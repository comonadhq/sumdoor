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
import { type HooksConfigInput, type LefthookJob, verifyHooksConfig } from "./hooks-config";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJobs(value: unknown): LefthookJob[] {
  if (!Array.isArray(value)) return [];
  const jobs: LefthookJob[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === "string" ? item.name : "";
    const run = typeof item.run === "string" ? item.run : "";
    const glob = typeof item.glob === "string" ? item.glob : undefined;
    const stageFixed = item.stage_fixed === true;
    const useStdin = item.use_stdin === true;
    jobs.push({ name, glob, run, stageFixed, useStdin });
  }
  return jobs;
}

function readRepoHooksConfig(): HooksConfigInput {
  const pkg: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : {};
  const devDeps = isRecord(pkg) && isRecord(pkg.devDependencies) ? pkg.devDependencies : {};
  const prepareScript = typeof scripts.prepare === "string" ? scripts.prepare : undefined;

  const lefthookPath = join(REPO_ROOT, "lefthook.yml");
  const lefthookExists = existsSync(lefthookPath);
  const lefthookRaw: unknown = lefthookExists
    ? Bun.YAML.parse(readFileSync(lefthookPath, "utf8"))
    : {};
  const preCommit =
    isRecord(lefthookRaw) && isRecord(lefthookRaw["pre-commit"]) ? lefthookRaw["pre-commit"] : {};
  const prePush =
    isRecord(lefthookRaw) && isRecord(lefthookRaw["pre-push"]) ? lefthookRaw["pre-push"] : {};

  const prePushPath = join(REPO_ROOT, "tooling/ci/pre-push.sh");
  const prePushExists = existsSync(prePushPath);

  const fullRunRaw: unknown = JSON.parse(
    readFileSync(join(REPO_ROOT, "tooling/ci/full-run-inputs.json"), "utf8"),
  );
  const globsRaw = isRecord(fullRunRaw) ? fullRunRaw.globs : [];
  const fullRunGlobs = Array.isArray(globsRaw)
    ? globsRaw.filter((value): value is string => typeof value === "string")
    : [];

  return {
    prepareScript,
    hasReactDoctorDep: typeof devDeps["react-doctor"] === "string",
    lefthookExists,
    preCommitPiped: preCommit.piped === true,
    preCommitJobs: parseJobs(preCommit.jobs),
    prePushJobs: parseJobs(prePush.jobs),
    prePushScript: prePushExists ? readFileSync(prePushPath, "utf8") : undefined,
    prePushExecutable: prePushExists ? (statSync(prePushPath).mode & 0o111) !== 0 : false,
    checkWorkflowYaml: readFileSync(join(REPO_ROOT, ".github/workflows/check.yml"), "utf8"),
    fullRunGlobs,
  };
}

describe("verifyHooksConfig", () => {
  test("[control:CI-HOOKS-CONFIG] admits the repository lefthook and pre-push configuration", () => {
    expect(verifyHooksConfig(readRepoHooksConfig())).toEqual({ kind: "valid" });
  });

  test("rejects missing prepare, non-piped pre-commit, missing react-doctor workspaces, or uncomposed pre-push", () => {
    const base = readRepoHooksConfig();

    expect(verifyHooksConfig({ ...base, prepareScript: undefined }).kind).toBe("invalid");
    expect(verifyHooksConfig({ ...base, preCommitPiped: false }).kind).toBe("invalid");
    expect(verifyHooksConfig({ ...base, prePushExecutable: false }).kind).toBe("invalid");

    expect(verifyHooksConfig({ ...base, hasReactDoctorDep: false }).kind).toBe("invalid");

    const withoutDoctor = verifyHooksConfig({
      ...base,
      preCommitJobs: base.preCommitJobs.filter((job) => !job.run.includes("react-doctor")),
    });
    expect(withoutDoctor.kind).toBe("invalid");
    if (withoutDoctor.kind === "invalid") {
      expect(withoutDoctor.violations).toContain(
        "lefthook.yml pre-commit must include a local react-doctor job for apps/dashboard",
      );
    }

    const unpinnedBunxDoctor = verifyHooksConfig({
      ...base,
      preCommitJobs: base.preCommitJobs.map((job) =>
        job.run.includes("react-doctor")
          ? {
              ...job,
              run: job.run.replace("./node_modules/.bin/react-doctor", "bunx react-doctor@0.9.23"),
            }
          : job,
      ),
    });
    expect(unpinnedBunxDoctor.kind).toBe("invalid");

    const withoutStdin = verifyHooksConfig({
      ...base,
      prePushJobs: base.prePushJobs.map((job) => ({ ...job, useStdin: false })),
    });
    expect(withoutStdin.kind).toBe("invalid");
    if (withoutStdin.kind === "invalid") {
      expect(withoutStdin.violations).toContain(
        "lefthook.yml pre-push gate job must set use_stdin: true",
      );
    }

    const chainedPrePush = verifyHooksConfig({
      ...base,
      prePushScript:
        "#!/usr/bin/env bash\nbun fmt --check\noxlint --deny-warnings .\nturbo typecheck\n# 0000000000000000000000000000000000000000\n",
    });
    expect(chainedPrePush.kind).toBe("invalid");
    if (chainedPrePush.kind === "invalid") {
      expect(chainedPrePush.violations).toContain(
        "tooling/ci/pre-push.sh must compose format, lint, and typecheck via tooling/gates.ts",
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

describe("[control:CI-HOOKS-RUNTIME] live lefthook and pre-push execution", () => {
  test("lefthook pre-commit formats and stages clean files with bun fmt, preserves partial staging, and rejects staged oxlint errors", () => {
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
      writeFileSync(join(sandbox, ".gitignore"), "node_modules/\n.turbo/\n");
      copyFileSync(join(REPO_ROOT, "bunfig.toml"), join(sandbox, "bunfig.toml"));
      copyFileSync(join(REPO_ROOT, ".prettierignore"), join(sandbox, ".prettierignore"));
      copyFileSync(join(REPO_ROOT, ".oxlintrc.json"), join(sandbox, ".oxlintrc.json"));
      copyFileSync(join(REPO_ROOT, "lefthook.yml"), join(sandbox, "lefthook.yml"));
      symlinkSync(join(REPO_ROOT, "node_modules"), join(sandbox, "node_modules"));

      const install = spawnSync(
        join(sandbox, "node_modules/.bin/lefthook"),
        ["install", "--reset-hooks-path"],
        { cwd: sandbox, encoding: "utf8", env },
      );
      expect(install.status).toBe(0);

      writeFileSync(join(sandbox, "clean.ts"), "export const   answer=42\n");
      expect(git("add", "clean.ts").status).toBe(0);
      const t0 = performance.now();
      const cleanCommit = git("commit", "-m", "format clean file");
      expect(cleanCommit.status).toBe(0);
      expect(performance.now() - t0).toBeLessThan(9000);
      expect(readFileSync(join(sandbox, "clean.ts"), "utf8")).toBe("export const answer = 42;\n");

      writeFileSync(join(sandbox, "partial-ok.ts"), "export const validStaged = 1;\n");
      expect(git("add", "partial-ok.ts").status).toBe(0);
      writeFileSync(join(sandbox, "partial-ok.ts"), "export const badUnstaged: any = 1;\n");
      const validIndexCommit = git("commit", "-m", "valid index ignores broken unstaged edit");
      expect(validIndexCommit.status).toBe(0);
      expect(git("show", "HEAD:partial-ok.ts").stdout).toBe("export const validStaged = 1;\n");
      expect(readFileSync(join(sandbox, "partial-ok.ts"), "utf8")).toContain("badUnstaged");

      writeFileSync(join(sandbox, "partial-bad.ts"), "export const badStaged: any = 1;\n");
      expect(git("add", "partial-bad.ts").status).toBe(0);
      writeFileSync(join(sandbox, "partial-bad.ts"), "export const fixedUnstaged = 2;\n");
      const badIndexCommit = git("commit", "-m", "broken index fails even if working tree fixed");
      expect(badIndexCommit.status).not.toBe(0);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("pre-push skips delete-only pushes and composes format, oxlint, and typecheck without short-circuiting", () => {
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
      writeFileSync(join(sandbox, ".gitignore"), "node_modules/\n.turbo/\n");
      mkdirSync(join(sandbox, "tooling/ci"), { recursive: true });
      mkdirSync(join(sandbox, "packages/sample"), { recursive: true });
      copyFileSync(
        join(REPO_ROOT, "tooling/ci/pre-push.sh"),
        join(sandbox, "tooling/ci/pre-push.sh"),
      );
      copyFileSync(
        join(REPO_ROOT, "tooling/ci/check-commit-messages.ts"),
        join(sandbox, "tooling/ci/check-commit-messages.ts"),
      );
      chmodSync(join(sandbox, "tooling/ci/pre-push.sh"), 0o755);
      copyFileSync(join(REPO_ROOT, "bunfig.toml"), join(sandbox, "bunfig.toml"));
      copyFileSync(join(REPO_ROOT, ".prettierignore"), join(sandbox, ".prettierignore"));
      copyFileSync(join(REPO_ROOT, ".oxlintrc.json"), join(sandbox, ".oxlintrc.json"));
      copyFileSync(join(REPO_ROOT, "lefthook.yml"), join(sandbox, "lefthook.yml"));
      copyFileSync(join(REPO_ROOT, "tooling/gates.ts"), join(sandbox, "tooling/gates.ts"));
      symlinkSync(join(REPO_ROOT, "node_modules"), join(sandbox, "node_modules"));
      const install = spawnSync(
        join(sandbox, "node_modules/.bin/lefthook"),
        ["install", "--reset-hooks-path"],
        { cwd: sandbox, encoding: "utf8", env },
      );
      expect(install.status).toBe(0);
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
      expect(spawnSync("bun", ["fmt"], { cwd: sandbox, encoding: "utf8", env }).status).toBe(0);
      expect(git("add", "-A").status).toBe(0);
      expect(git("commit", "-q", "--no-verify", "-m", "init").status).toBe(0);

      const t0 = performance.now();
      const passRun = spawnSync(
        join(sandbox, ".git/hooks/pre-push"),
        ["origin", "https://example.invalid/repo.git"],
        {
          cwd: sandbox,
          encoding: "utf8",
          env,
          input:
            "refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 0000000000000000000000000000000000000000\n",
        },
      );
      expect(passRun.status).toBe(0);
      expect(performance.now() - t0).toBeLessThan(9000);
      expect(passRun.stdout).toContain("=== gates: 4 PASS, 0 FAIL, 0 SKIP");

      expect(git("checkout", "-q", "-b", "feature-skip-ci").status).toBe(0);
      writeFileSync(join(sandbox, "packages/sample/note.ts"), "export const note = 2;\n");
      expect(git("add", "packages/sample/note.ts").status).toBe(0);
      const skipToken = `[${"skip ci"}]`;
      expect(
        git("commit", "-q", "--no-verify", "-m", `chore: accidental ${skipToken} in body`).status,
      ).toBe(0);
      const badCommitSha = git("rev-parse", "HEAD").stdout.trim();

      const skipCiFailRun = spawnSync(
        join(sandbox, ".git/hooks/pre-push"),
        ["origin", "https://example.invalid/repo.git"],
        {
          cwd: sandbox,
          encoding: "utf8",
          env,
          input: `refs/heads/feature-skip-ci ${badCommitSha} refs/heads/feature-skip-ci 0000000000000000000000000000000000000000\n`,
        },
      );
      expect(skipCiFailRun.status).not.toBe(0);
      expect(skipCiFailRun.stdout).toContain("FAIL commit-messages");
      expect(skipCiFailRun.stdout).toContain("PASS format");
      expect(skipCiFailRun.stdout).toContain("PASS lint");
      expect(skipCiFailRun.stdout).toContain("PASS typecheck");

      writeFileSync(join(sandbox, "packages/sample/index.ts"), "export const bad: any = 1;\n");

      const deleteRun = spawnSync(
        join(sandbox, ".git/hooks/pre-push"),
        ["origin", "https://example.invalid/repo.git"],
        {
          cwd: sandbox,
          encoding: "utf8",
          env,
          input:
            "(delete) 0000000000000000000000000000000000000000 refs/heads/old 1111111111111111111111111111111111111111\n",
        },
      );
      expect(deleteRun.status).toBe(0);

      const composedFailRun = spawnSync(
        join(sandbox, ".git/hooks/pre-push"),
        ["origin", "https://example.invalid/repo.git"],
        {
          cwd: sandbox,
          encoding: "utf8",
          env,
          input:
            "refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 0000000000000000000000000000000000000000\n",
        },
      );
      expect(composedFailRun.status).not.toBe(0);
      expect(composedFailRun.stdout).toContain("PASS format");
      expect(composedFailRun.stdout).toContain("FAIL lint");
      expect(composedFailRun.stdout).toContain("PASS typecheck");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
