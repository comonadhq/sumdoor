import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GATES = join(import.meta.dir, "gates.ts");
const REPO = join(import.meta.dir, "..");

function gates(...legs: string[]) {
  const run = Bun.spawnSync([process.execPath, GATES, ...legs], { stdout: "pipe", stderr: "pipe" });
  return {
    code: run.exitCode,
    stdout: run.stdout.toString().replace(/\(\d+\.\d{2} s\)/g, "(t)"),
    stderr: run.stderr.toString(),
  };
}

function shellWord(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

describe("gates.ts", () => {
  test("a passing leg's stdout and stderr reach the caller and the argument splits on its first =", () => {
    expect(gates("x=echo a=b; echo e >&2")).toEqual({
      code: 0,
      stdout: [
        "--- x: echo a=b; echo e >&2",
        "a=b",
        "PASS x (t)",
        "=== gates: 1 PASS, 0 FAIL, 0 SKIP",
        "PASS x (t)",
        "",
      ].join("\n"),
      stderr: "e\n",
    });
  });

  test("a leg reads the caller's inherited stdin", () => {
    const run = Bun.spawnSync([process.execPath, GATES, "stdin=cat"], {
      stdin: Buffer.from("control-from-stdin\n"),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect({
      code: run.exitCode,
      stdout: run.stdout.toString().replace(/\(\d+\.\d{2} s\)/g, "(t)"),
      stderr: run.stderr.toString(),
    }).toEqual({
      code: 0,
      stdout: [
        "--- stdin: cat",
        "control-from-stdin",
        "PASS stdin (t)",
        "=== gates: 1 PASS, 0 FAIL, 0 SKIP",
        "PASS stdin (t)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  test("a failed leg does not stop the run and the runner exits 1, not the leg's own code [control:B03-ordinary]", () => {
    expect(gates("a=true", "b=exit 3", "c=true")).toEqual({
      code: 1,
      stdout: [
        "--- a: true",
        "PASS a (t)",
        "--- b: exit 3",
        "FAIL b: exit 3 (t)",
        "--- c: true",
        "PASS c (t)",
        "=== gates: 2 PASS, 1 FAIL, 0 SKIP",
        "PASS a (t)",
        "FAIL b: exit 3 (t)",
        "PASS c (t)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  test("a leg killed by a signal stops the run and every later leg prints SKIP [control:B03-signal]", () => {
    expect(gates("a=true", "b=kill -TERM $$", "c=true", "d=true")).toEqual({
      code: 1,
      stdout: [
        "--- a: true",
        "PASS a (t)",
        "--- b: kill -TERM $$",
        "FAIL b: killed by SIGTERM (t)",
        "SKIP c: not run, an earlier leg was killed (t)",
        "SKIP d: not run, an earlier leg was killed (t)",
        "=== gates: 1 PASS, 1 FAIL, 2 SKIP",
        "PASS a (t)",
        "FAIL b: killed by SIGTERM (t)",
        "SKIP c: not run, an earlier leg was killed (t)",
        "SKIP d: not run, an earlier leg was killed (t)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  test("a signalled executable skips later work when sh would convert its signal to an exit", () => {
    const bin = mkdtempSync(join(tmpdir(), "sumdoor-forking-shell-"));
    try {
      const sh = join(bin, "sh");
      writeFileSync(sh, '#!/bin/sh\n/bin/sh "$@"\nfixture_exit=$?\nexit "$fixture_exit"\n');
      chmodSync(sh, 0o755);
      const command = `${shellWord(process.execPath)} -e ${shellWord('process.kill(process.pid, "SIGTERM")')}`;
      const run = Bun.spawnSync(
        [process.execPath, GATES, `signal=${command}`, "later=echo later-control"],
        {
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const stdout = run.stdout.toString();
      expect(run.exitCode).toBe(1);
      expect(stdout).toContain("FAIL signal: killed by SIGTERM");
      expect(stdout).toContain("SKIP later: not run, an earlier leg was killed");
      expect(stdout).not.toContain("\nlater-control\n");
      const control = gates("later=echo later-control");
      expect(control.code).toBe(0);
      expect(control.stdout).toContain("\nlater-control\n");
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  test("an ordinary exit 143 remains a failure that permits later work", () => {
    const run = gates("exit=exit 143", "later=echo ordinary-control");
    expect(run.code).toBe(1);
    expect(run.stdout).toContain("FAIL exit: exit 143");
    expect(run.stdout).toContain("\nordinary-control\n");
    expect(run.stdout).toContain("PASS later");
  });

  test.each([
    { legs: [], error: "no leg given" },
    { legs: ["a=true", "noequals"], error: 'argument 2 "noequals" has no "="' },
    { legs: ["=true"], error: 'argument 1 "=true" has an empty name' },
    { legs: ["x= "], error: 'argument 1 "x= " has an empty command' },
    {
      legs: ["x=true", "--filter=@sumdoor/api"],
      error: 'argument 2 "--filter=@sumdoor/api" is a flag, not a leg',
    },
    { legs: ["x=true", "x=false"], error: 'argument 2 "x=false" repeats the name "x"' },
  ])("a malformed argument list exits 2 and runs no leg: $error", ({ legs, error }) => {
    expect(gates(...legs)).toEqual({
      code: 2,
      stdout: "",
      stderr: `gates: ${error}\nusage: bun tooling/gates.ts "<name>=<command>" …\n`,
    });
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rootScript(name: string): string {
  const manifest: unknown = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  const scripts = isRecord(manifest) ? manifest.scripts : undefined;
  const script = isRecord(scripts) ? scripts[name] : undefined;
  if (typeof script !== "string") throw new Error(`package.json has no "${name}" script`);
  return script;
}

function legsOf(script: string): { name: string; command: string }[] {
  return [...script.matchAll(/"([^"=]+)=([^"]*)"/g)].map((match) => ({
    name: match[1] ?? "",
    command: match[2] ?? "",
  }));
}

describe.each(["test", "docs:check"])("%s in package.json composes through gates.ts", (name) => {
  test("the script is gates.ts and its quoted legs, and nothing chained before or after them", () => {
    const script = rootScript(name);
    const legs = legsOf(script).map((leg) => `"${leg.name}=${leg.command}"`);
    expect(legs.length).toBeGreaterThan(0);
    expect(script).toBe(`bun tooling/gates.ts ${legs.join(" ")}`);
  });

  test("each leg is one simple command, so a signal that kills it reaches gates.ts as a signal", () => {
    const compound = legsOf(rootScript(name)).filter((leg) => /;|&&|\|/.test(leg.command));
    expect(compound).toEqual([]);
  });
});

describe("test in package.json", () => {
  test("bun run test runs pgTAP on the local stack beside turbo test, so purpose.test.sql runs in it", () => {
    expect(legsOf(rootScript("test"))).toEqual([
      { name: "turbo test", command: "turbo test --continue=dependencies-successful" },
      { name: "pgTAP", command: "bun tooling/pg-tap.ts" },
    ]);
  });
});

describe("docs:check in package.json", () => {
  const script = rootScript("docs:check");
  const legs = legsOf(script);

  test("every top-level describe of docs-check.test.ts runs as the leg of its name", () => {
    const source = readFileSync(join(import.meta.dir, "docs-check.test.ts"), "utf8");
    const describes = [...source.matchAll(/^describe\("([^"]+)"/gm)].map((match) => match[1] ?? "");
    const docsCheck = legs.filter((leg) => leg.command.includes("docs-check.test.ts"));
    expect(docsCheck.map((leg) => leg.command)).toEqual(
      describes.map((name) => `bun test ./tooling/docs-check.test.ts -t '^${name} '`),
    );
    expect(docsCheck.map((leg) => leg.name)).toEqual(describes);
  });

  test("the legs run through gates.ts over the S1 contract's test files, so a dropped leg reds", () => {
    expect(script.startsWith('bun tooling/gates.ts "')).toBe(true);
    const files = legs.map(
      (leg) => /^bun test \.\/tooling\/(\S+\.test\.ts)(?: |$)/.exec(leg.command)?.[1],
    );
    expect([...new Set(files)]).toEqual([
      "docs-check.test.ts",
      "ledger.test.ts",
      "conflict-markers.test.ts",
      "never-build.test.ts",
      "never-name.test.ts",
      "licenses.test.ts",
      "model-ids.test.ts",
      "parity/doors.test.ts",
    ]);
  });
});
