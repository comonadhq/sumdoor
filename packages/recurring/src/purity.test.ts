import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseSync, Visitor } from "oxc-parser";

function violations(source: string) {
  const { program, errors } = parseSync("module.ts", source);
  const issues = errors.map((error) => error.message);
  function dependency(name: string) {
    if (
      name === "@sumdoor/ledger/candidates" ||
      name === "@sumdoor/merchants" ||
      /^\.\/[a-z-]+$/.test(name)
    )
      return;
    issues.push(name);
  }
  const globals = new Set([
    "require",
    "Bun",
    "process",
    "fetch",
    "Date",
    "Temporal",
    "performance",
    "crypto",
    "globalThis",
    "random",
    "eval",
    "Function",
  ]);
  new Visitor({
    ImportDeclaration: (node) => {
      if (node.importKind === "type" && node.source.value === "@sumdoor/categories") return;
      dependency(node.source.value);
    },
    ExportNamedDeclaration: (node) => {
      if (node.source) dependency(node.source.value);
    },
    ExportAllDeclaration: (node) => dependency(node.source.value),
    ImportExpression: () => issues.push("dynamic import"),
    TSImportType: () => issues.push("inline import"),
    TSImportEqualsDeclaration: () => issues.push("alias"),
    MetaProperty: () => issues.push("meta"),
    Identifier: ({ name }) => {
      if (globals.has(name)) issues.push(name);
    },
  }).visit(program);
  return issues;
}

test("[control:I8-PURE] the detector imports only local rules and pure helpers", () => {
  const files = [
    ...new Bun.Glob("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}").scanSync(import.meta.dir),
  ].filter((file) => !file.match(/\.test\.[mc]?[jt]sx?$/));
  expect(files).toContain("detect.ts");
  expect(violations('import type { CadenceHint } from "@sumdoor/categories";')).toEqual([]);
  expect(violations('import "@sumdoor/categories";')).toEqual(["@sumdoor/categories"]);
  for (const file of files)
    expect(violations(readFileSync(join(import.meta.dir, file), "utf8")), file).toEqual([]);
  expect(
    violations('import "node:fs"; export * from "some-client"; import("./local"); Date.now();'),
  ).toEqual(["node:fs", "some-client", "dynamic import", "Date"]);
});
