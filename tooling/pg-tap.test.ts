import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PROJECT_ID, laneProjectId } from "./stack/lanes";

const REPO = join(import.meta.dir, "..");
const GATES = join(import.meta.dir, "gates.ts");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scriptAt(file: string, name: string): string {
  const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
  const scripts = isRecord(manifest) ? manifest.scripts : undefined;
  const script = isRecord(scripts) ? scripts[name] : undefined;
  if (typeof script !== "string") throw new Error(`No ${name} script in ${file}`);
  return script;
}

const COMMAND = /"pgTAP=([^"]+)"/.exec(scriptAt(join(REPO, "package.json"), "test"))?.[1];
if (COMMAND === undefined) throw new Error("The root test has no pgTAP leg.");

type Scenario = {
  lane?: string;
  ci?: boolean;
  projectId?: string;
  rendered?: boolean;
  outcome?: { kind: "signal" } | { kind: "exit"; code: number };
};

function fixture(scenario: Scenario = {}) {
  const root = mkdtempSync(join(tmpdir(), "sumdoor-pgtap-target-"));
  try {
    const pkg = join(root, "packages/supabase");
    const bin = join(root, "bin");
    mkdirSync(join(pkg, "supabase"), { recursive: true });
    mkdirSync(join(pkg, ".stack/b/supabase"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({
        scripts: { "db:test": scriptAt(join(REPO, "packages/supabase/package.json"), "db:test") },
      }),
    );
    writeFileSync(join(pkg, "supabase/config.toml"), `project_id = "${DEFAULT_PROJECT_ID}"\n`);
    if (scenario.rendered !== false)
      writeFileSync(
        join(pkg, ".stack/b/supabase/config.toml"),
        `project_id = "${scenario.projectId ?? laneProjectId("b")}"\n`,
      );
    symlinkSync(join(REPO, "tooling"), join(root, "tooling"), "dir");
    symlinkSync(process.execPath, join(bin, "bun"));
    const cli = join(bin, "supabase");
    writeFileSync(
      cli,
      `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
const trace = process.env.PGTAP_TRACE;
if (!trace) throw new Error("The fixture has no trace path.");
writeFileSync(trace, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
if (process.env.PGTAP_SIGNAL === "1") process.kill(process.pid, "SIGTERM");
else if (process.env.PGTAP_EXIT) process.exit(Number(process.env.PGTAP_EXIT));
`,
    );
    chmodSync(cli, 0o755);
    const traceFile = join(root, "trace.json");
    const run = Bun.spawnSync([process.execPath, GATES, `pgTAP=${COMMAND}`], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        CI: scenario.ci ? "true" : "false",
        SUMDOOR_STACK_LANE: scenario.lane,
        PGTAP_TRACE: traceFile,
        PGTAP_SIGNAL: scenario.outcome?.kind === "signal" ? "1" : "",
        PGTAP_EXIT: scenario.outcome?.kind === "exit" ? String(scenario.outcome.code) : "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    let trace: { args: string[]; cwd: string } | null = null;
    if (existsSync(traceFile)) {
      const raw: unknown = JSON.parse(readFileSync(traceFile, "utf8"));
      if (!isRecord(raw) || typeof raw.cwd !== "string" || !Array.isArray(raw.args))
        throw new Error("Invalid fixture trace.");
      const args = raw.args.map((value: unknown) => {
        if (typeof value !== "string") throw new Error("Invalid fixture argument.");
        return value;
      });
      trace = { args, cwd: realpathSync(raw.cwd) };
    }
    return {
      exit: run.exitCode,
      stdout: run.stdout.toString(),
      stderr: run.stderr.toString(),
      trace,
      expectedCwd: realpathSync(pkg),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function invoked(result: ReturnType<typeof fixture>) {
  if (result.trace === null) throw new Error("The expected fixture CLI was not called.");
  return result.trace;
}

describe("the root pgTAP leg", () => {
  test("a rendered worktree lane selects its own project instead of the shared default [control:B03-lane]", () => {
    const result = fixture({ lane: "b" });
    expect(result.exit).toBe(0);
    expect(invoked(result)).toEqual({
      args: ["test", "db", "--workdir", ".stack/b"],
      cwd: result.expectedCwd,
    });
  });

  test("CI without a lane retains the default local project [control:B03-ci]", () => {
    const result = fixture({ ci: true });
    expect(result.exit).toBe(0);
    expect(invoked(result)).toEqual({ args: ["test", "db"], cwd: result.expectedCwd });
  });

  test("an unconfigured local worktree refuses before calling Supabase [control:B03-refuse]", () => {
    const result = fixture();
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain("SUMDOOR_STACK_LANE");
    expect(result.trace).toBeNull();
  });

  test("an invalid lane refuses before choosing a project", () => {
    const result = fixture({ lane: "default" });
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain("SUMDOOR_STACK_LANE");
    expect(result.trace).toBeNull();
  });

  test("a lane config cannot name the shared default project", () => {
    const result = fixture({ lane: "b", projectId: DEFAULT_PROJECT_ID });
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain("project_id");
    expect(result.trace).toBeNull();
  });

  test("a lane without its rendered config refuses before calling Supabase", () => {
    const result = fixture({ lane: "b", rendered: false });
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain("config.toml");
    expect(result.trace).toBeNull();
  });

  test("a Supabase signal stays a signal at the gate runner", () => {
    const result = fixture({ ci: true, outcome: { kind: "signal" } });
    expect(result.exit).toBe(1);
    expect(result.stdout).toContain("FAIL pgTAP: killed by SIGTERM");
    expect(invoked(result).args).toEqual(["test", "db"]);
  });

  test("an ordinary Supabase exit 143 stays an ordinary gate failure", () => {
    const result = fixture({ ci: true, outcome: { kind: "exit", code: 143 } });
    expect(result.exit).toBe(1);
    expect(result.stdout).toContain("FAIL pgTAP: exit 143");
    expect(invoked(result).args).toEqual(["test", "db"]);
  });
});
