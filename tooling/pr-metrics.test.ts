import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnv } from "./never-name";
import { emptyMetrics, listTypeScriptFiles, measureRepository, measureSource } from "./pr-metrics";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Suppression markers are assembled at runtime, so the probes below spell them only in the
// source they measure.
const tsIgnore = `@ts-${"ignore"}`;
const biomeIgnore = `biome-${"ignore"}`;
const eslintDisable = `eslint-${"disable"}`;
const tsExpectError = `@ts-${"expect-error"}`;
const tsNocheck = `@ts-${"nocheck"}`;
const typeCoverageIgnore = `type-coverage:${"ignore"}`;
const oxlintDisable = `oxlint-${"disable"}`;

function measure(text: string, file = "probe.ts") {
  const metrics = emptyMetrics();
  measureSource(file, text, metrics);
  return metrics;
}

// A throwaway git repository holding `files`, all of them added, for the command to measure.
function plantRepository(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nech-pr-metrics-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore", env: gitEnv() });
  execFileSync("git", ["-C", root, "add", "."], { stdio: "ignore", env: gitEnv() });
  return root;
}

function runCommand(root: string) {
  return spawnSync(process.execPath, [join(import.meta.dir, "pr-metrics.ts"), "--root", root], {
    encoding: "utf8",
    env: gitEnv(),
  });
}

describe("pr-metrics", () => {
  test("counts each escape hatch once", () => {
    const metrics = measure(
      [
        "const a = b as Foo;",
        "const c = d as unknown as Bar;",
        "const e = [1] as const;",
        "const f = <Baz>g;",
        "const h = i!;",
        "let j!: number;",
        "class K { l!: string; }",
        "function m(n: any): any { return n; }",
        `// ${tsIgnore}`,
        `// ${biomeIgnore} lint: reason`,
      ].join("\n"),
    );
    expect(metrics).toMatchObject({
      files: 1,
      nonConstAsCasts: 3,
      doubleCastsViaUnknown: 1,
      angleBracketCasts: 1,
      nonNullAssertions: 3,
      explicitAny: 2,
      suppressionComments: 2,
      parseErrors: [],
    });
  });

  test("a suppression marker counts only in a comment, never in a string, template or regex", () => {
    expect(
      measure(
        [
          `const a = "${tsIgnore}";`,
          `const b = \`${biomeIgnore} \${a}\`;`,
          `const c = /${eslintDisable}/;`,
          `const e = "${tsExpectError} ${tsNocheck} ${typeCoverageIgnore} ${oxlintDisable}";`,
        ].join("\n"),
      ).suppressionComments,
    ).toBe(0);
    expect(
      measure(
        [
          `// ${tsIgnore}`,
          `/* ${eslintDisable} */`,
          `/**\n * ${biomeIgnore} lint: reason\n */`,
          `const d = <div>{/* ${biomeIgnore} */}</div>;`,
          `// ${tsExpectError}`,
          `// ${tsNocheck}`,
          `/* ${typeCoverageIgnore} */`,
          `// ${oxlintDisable}`,
        ].join("\n"),
        "probe.tsx",
      ).suppressionComments,
    ).toBe(8);
  });

  test("as const and satisfies are not casts", () => {
    expect(measure("const a = { b: 1 } as const satisfies Record<string, number>;")).toMatchObject({
      nonConstAsCasts: 0,
      angleBracketCasts: 0,
    });
  });

  test("tsx files parse as tsx", () => {
    expect(measure("const a = <div>{b!}</div>;", "probe.tsx")).toMatchObject({
      nonNullAssertions: 1,
      angleBracketCasts: 0,
      parseErrors: [],
    });
  });

  test("a file that does not parse is reported", () => {
    expect(measure("const = ;").parseErrors).toEqual(["probe.ts"]);
  });

  test(".mts and .cts modules are measured; declaration files are not", () => {
    const root = mkdtempSync(join(tmpdir(), "nech-pr-metrics-"));
    roots.push(root);
    const files = {
      "a.ts": "export const a = 1 as number;\n",
      "b.mts": "export const b = 1 as unknown as string;\n",
      "c.cts": "export const c = 2 as any;\n",
      "d.tsx": "export const d = <i>{e!}</i>;\n",
      "e.d.ts": "export declare const e: any;\n",
      "f.d.mts": "export declare const f: any;\n",
      "g.d.cts": "export declare const g: any;\n",
    };
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore", env: gitEnv() });
    execFileSync("git", ["-C", root, "add", "."], { stdio: "ignore", env: gitEnv() });
    expect(listTypeScriptFiles(root)).toEqual(["a.ts", "b.mts", "c.cts", "d.tsx"]);
    expect(measureRepository(root)).toMatchObject({
      files: 4,
      nonConstAsCasts: 4,
      doubleCastsViaUnknown: 1,
      explicitAny: 1,
      nonNullAssertions: 1,
      parseErrors: [],
    });
  });

  test("the command measures this repository and exits 0", () => {
    const run = spawnSync(process.execPath, [join(import.meta.dir, "pr-metrics.ts")], {
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const metrics = JSON.parse(run.stdout);
    expect(metrics.files).toBeGreaterThan(0);
    // The repository carries no suppression comment; its marker regex and probes are not ones.
    expect(metrics.suppressionComments).toBe(0);
  });

  test("--root measures the named tree, not this repository", () => {
    const run = runCommand(plantRepository({ "ok.ts": "export const a = 1 as number;\n" }));
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      ...emptyMetrics(),
      files: 1,
      nonConstAsCasts: 1,
    });
  });

  test("the command exits 2 when a file does not parse, naming it", () => {
    // The parser drops bad.ts's own cast along with the error: two casts are written, one is counted.
    const run = runCommand(
      plantRepository({
        "ok.ts": "export const a = 1 as number;\n",
        "bad.ts": "export const b = 2 as string;\nconst = ;\n",
      }),
    );
    expect(run.status).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({ files: 2, parseErrors: ["bad.ts"] });
  });
});
