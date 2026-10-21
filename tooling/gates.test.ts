import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const GATES = join(import.meta.dir, "gates.ts");

function gates(...legs: string[]) {
  const run = Bun.spawnSync([process.execPath, GATES, ...legs], { stdout: "pipe", stderr: "pipe" });
  return {
    code: run.exitCode,
    stdout: run.stdout.toString().replace(/\(\d+\.\d{2} s\)/g, "(t)"),
    stderr: run.stderr.toString(),
  };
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

  test("a failed leg does not stop the run and the runner exits 1, not the leg's own code", () => {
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

  test("a leg killed by a signal stops the run and every later leg prints SKIP", () => {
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

  test.each([
    { legs: [], error: "no leg given" },
    { legs: ["a=true", "noequals"], error: 'argument 2 "noequals" has no "="' },
    { legs: ["=true"], error: 'argument 1 "=true" has an empty name' },
    { legs: ["x= "], error: 'argument 1 "x= " has an empty command' },
    {
      legs: ["x=true", "--filter=@nech/api"],
      error: 'argument 2 "--filter=@nech/api" is a flag, not a leg',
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
