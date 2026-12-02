import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitEnv } from "./never-name";
import { emptyMetrics, listMeasuredFiles, measureRepository, measureSource } from "./pr-metrics";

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
  const root = mkdtempSync(join(tmpdir(), "sumdoor-pr-metrics-"));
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

  test(".mts and .cts modules are parsed; a declaration file counts its directives, never its escape hatches", () => {
    const root = mkdtempSync(join(tmpdir(), "sumdoor-pr-metrics-"));
    roots.push(root);
    const files = {
      "a.ts": "export const a = 1 as number;\n",
      "b.mts": "export const b = 1 as unknown as string;\n",
      "c.cts": "export const c = 2 as any;\n",
      "d.tsx": "export const d = <i>{e!}</i>;\n",
      "e.d.ts": `// ${biomeIgnore} lint: probe\nexport declare const e: any;\n`,
      "f.d.mts": `// ${biomeIgnore} lint: probe\nexport declare const f: any;\n`,
      "g.d.cts": `// ${biomeIgnore} lint: probe\nexport declare const g: any;\n`,
    };
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore", env: gitEnv() });
    execFileSync("git", ["-C", root, "add", "."], { stdio: "ignore", env: gitEnv() });
    expect(listMeasuredFiles(root)).toEqual(Object.keys(files).sort());
    expect(measureRepository(root)).toMatchObject({
      files: 7,
      nonConstAsCasts: 4,
      doubleCastsViaUnknown: 1,
      explicitAny: 1,
      nonNullAssertions: 1,
      suppressionComments: 3,
      parseErrors: [],
    });
  });

  test("JavaScript files parse as Biome parses them, JSX-enabled modules or scripts, directives in comments only", () => {
    for (const file of ["probe.js", "probe.jsx", "probe.mjs", "probe.cjs"]) {
      const asModule = measure(
        [
          `// ${biomeIgnore} lint: probe`,
          `const a = "${biomeIgnore} ${tsIgnore}";`,
          `export const b = <i>{/* ${eslintDisable} */}{a}</i>;`,
        ].join("\n"),
        file,
      );
      expect({ file, ...asModule }).toMatchObject({
        file,
        suppressionComments: 2,
        parseErrors: [],
      });
      // A script (await as a name, a with statement, no import or export) is one Biome parses in a
      // .cjs file, or in a .js file under package.json "type": "commonjs"; a module parse refuses it.
      const asScript = measure(
        [
          `// ${biomeIgnore} lint: probe`,
          "var await = <i />;",
          "with (o) { module.exports = await; }",
        ].join("\n"),
        file,
      );
      expect({ file, ...asScript }).toMatchObject({
        file,
        suppressionComments: 1,
        parseErrors: [],
      });
    }
  });

  test("every measured file kind counts its directives; kinds outside MEASURED are not read", () => {
    const marker = `${biomeIgnore} lint: probe`;
    const checked = {
      "a.js": `// ${marker}\nexport const a = "${marker}";\n`,
      "b.jsx": `export const B = () => <i title="${marker}">{/* ${marker} */}</i>;\n`,
      "c.mjs": `// ${marker}\nexport const c = \`${marker}\`;\n`,
      "d.cjs": `// ${marker}\nmodule.exports = /${marker}/;\n`,
      "e.d.ts": `// ${marker}\nexport declare const e: any;\n`,
      "f.css": `/* ${marker} */\na { color: red; }\n`,
      "g.graphql": `# ${marker}\ntype Q { a: String }\n`,
      "h.gql": `# ${marker}\ntype Q { a: String }\n`,
      "i.html": `<!-- ${marker} -->\n<p></p>\n`,
      "j.vue": `<script>\n// ${marker}\nexport default {};\n</script>\n`,
      "k.svelte": `<script>\n// ${marker}\nlet k = 1;\n</script>\n`,
      "l.astro": `---\n// ${marker}\nconst l = 1;\n---\n<p>{l}</p>\n`,
      "m.grit": `// ${marker}\n\`console.log($_)\`\n`,
      "n.jsonc": `{\n  // ${marker}\n  "n": 1\n}\n`,
      "tsconfig.json": `{\n  // ${marker}\n  "compilerOptions": {}\n}\n`,
    };
    const unchecked = {
      "o.md": `<!-- ${marker} -->\n`,
      "p.yml": `# ${marker}\n`,
      "q.json5": `// ${marker}\n{}\n`,
      "r.htm": `<!-- ${marker} -->\n`,
      "s.toml": `# ${marker}\n`,
    };
    // Each JavaScript module also holds the marker in a string, a template or a regex, which a
    // parsed file does not count; every file holds exactly one directive.
    const root = plantRepository({ ...checked, ...unchecked });
    expect(listMeasuredFiles(root)).toEqual(Object.keys(checked).sort());
    expect(measureRepository(root)).toEqual({
      ...emptyMetrics(),
      files: Object.keys(checked).length,
      suppressionComments: Object.keys(checked).length,
    });
  });

  test("a JavaScript file parses as a module or, failing that, as a script", () => {
    // Module-only syntax: top-level await. Script-only syntax: a `with` statement.
    expect(measure("await Promise.resolve(1);\n", "probe.mjs").parseErrors).toEqual([]);
    expect(measure("with (Math) { max(1, 2); }\n", "probe.cjs").parseErrors).toEqual([]);
    expect(measure("await Promise.resolve(1);\n", "probe.js").parseErrors).toEqual([]);
    // A file neither reading accepts is still reported.
    expect(measure("const = ;\n", "probe.js").parseErrors).toEqual(["probe.js"]);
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
    // Its JavaScript stub and its JSONC tsconfig files are linted by Biome, so they are measured.
    expect(listMeasuredFiles(join(import.meta.dir, ".."))).toEqual(
      expect.arrayContaining(["tooling/stubs/sharp/index.js", "tooling/tsconfig.json"]),
    );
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
