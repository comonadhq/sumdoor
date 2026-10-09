import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { emptyMetrics, measureSource } from "./pr-metrics";

// Suppression markers are assembled at runtime, so the probes below spell them only in the
// source they measure.
const tsIgnore = `@ts-${"ignore"}`;
const biomeIgnore = `biome-${"ignore"}`;
const eslintDisable = `eslint-${"disable"}`;

function measure(text: string, file = "probe.ts") {
  const metrics = emptyMetrics();
  measureSource(file, text, metrics);
  return metrics;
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
        ].join("\n"),
        "probe.tsx",
      ).suppressionComments,
    ).toBe(4);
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
});
