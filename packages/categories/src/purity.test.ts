import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseSync, Visitor } from "oxc-parser";

const VOCABULARIES = "@sumdoor/db/vocabularies";
const IMPURE_NAMES: ReadonlySet<string> = new Set([
  "Bun",
  "Date",
  "EventSource",
  "Function",
  "Intl",
  "Temporal",
  "WebSocket",
  "Worker",
  "XMLHttpRequest",
  "crypto",
  "eval",
  "fetch",
  "global",
  "globalThis",
  "navigator",
  "performance",
  "process",
  "require",
  "self",
  "setImmediate",
  "setInterval",
  "setTimeout",
  "window",
]);

function impurities(source: string): readonly string[] {
  const { program, errors } = parseSync("source.ts", source);
  const found = errors.map(({ message }) => `parse: ${message}`);
  let mathNames = 0;
  let mathMembers = 0;
  const checkImport = (path: string, typeOnly: boolean) => {
    if (/^\.\/[a-z-]+$/.test(path) || (path === VOCABULARIES && typeOnly)) return;
    found.push(`import: ${path}`);
  };
  new Visitor({
    ImportDeclaration: (node) => checkImport(node.source.value, node.importKind === "type"),
    ExportAllDeclaration: (node) => checkImport(node.source.value, node.exportKind === "type"),
    ExportNamedDeclaration: (node) => {
      if (node.source !== null) checkImport(node.source.value, node.exportKind === "type");
    },
    ImportExpression: () => found.push("import()"),
    TSImportType: () => found.push("import type()"),
    TSImportEqualsDeclaration: () => found.push("import ="),
    MetaProperty: () => found.push("import.meta"),
    MemberExpression: ({ object, property, computed }) => {
      if (object.type !== "Identifier" || object.name !== "Math") return;
      if (!computed && property.type === "Identifier" && property.name !== "random") {
        mathMembers += 1;
      }
    },
    Identifier: ({ name }) => {
      if (name === "Math") mathNames += 1;
      if (IMPURE_NAMES.has(name)) found.push(`name: ${name}`);
    },
  }).visit(program);
  if (mathNames !== mathMembers) found.push("name: Math.random");
  return found;
}

const MODULES = new Bun.Glob("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const isSource = (file: string) => MODULES.match(file) && !TEST_FILE.test(file);

const SOURCES = [...MODULES.scanSync(import.meta.dir)].filter(isSource).sort();

describe("[control:B10-S3-PURITY] packages/categories is pure", () => {
  test("reads every source file", () => {
    expect(SOURCES).toEqual([
      "colour.ts",
      "flow-type.ts",
      "hints.ts",
      "index.ts",
      "refund-hook.ts",
      "rules.ts",
      "tree.ts",
    ]);
  });

  test.each(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])(
    "a .%s module is a source file, and its test is not",
    (extension) => {
      expect(isSource(`rules/module.${extension}`)).toBe(true);
      expect(isSource(`rules/module.test.${extension}`)).toBe(false);
    },
  );

  test.each(SOURCES)("%s has no I/O, clock, environment or randomness", (file) => {
    expect(impurities(readFileSync(join(import.meta.dir, file), "utf8"))).toEqual([]);
  });

  test("a type-only import of the vocabularies is plain data", () => {
    expect(impurities(`import type { FlowType } from "${VOCABULARIES}";`)).toEqual([]);
    expect(impurities("export const low = Math.min(1, 2);")).toEqual([]);
  });

  test.each([
    [`import { FLOW_TYPES } from "${VOCABULARIES}";`, `import: ${VOCABULARIES}`],
    [`import { type FlowType } from "${VOCABULARIES}";`, `import: ${VOCABULARIES}`],
    [`export { FLOW_TYPES } from "${VOCABULARIES}";`, `import: ${VOCABULARIES}`],
    [`export * from "${VOCABULARIES}";`, `import: ${VOCABULARIES}`],
    ['import { db } from "@sumdoor/db";', "import: @sumdoor/db"],
    ['import type { Db } from "@sumdoor/db/types";', "import: @sumdoor/db/types"],
    ['import type { users } from "@sumdoor/db/schema";', "import: @sumdoor/db/schema"],
    ['import { createClient } from "@sumdoor/supabase";', "import: @sumdoor/supabase"],
    ['import { PlaidApi } from "plaid";', "import: plaid"],
    ['import { readFileSync } from "node:fs";', "import: node:fs"],
    ['import { rows } from "../../db/src/client";', "import: ../../db/src/client"],
    ['export const db = import("@sumdoor/db");', "import()"],
    ['export type Db = import("@sumdoor/db").Db;', "import type()"],
    ["export const now = Date.now();", "name: Date"],
    ["export const now = new Date();", "name: Date"],
    ["export const now = Temporal.Now.instant();", "name: Temporal"],
    ["export const url = process.env.API_URL;", "name: process"],
    ["export const url = Bun.env.API_URL;", "name: Bun"],
    ["export const url = import.meta.env.API_URL;", "import.meta"],
    ["export const draw = Math.random();", "name: Math.random"],
    ['export const draw = Math["random"]();', "name: Math.random"],
    ["export const { random } = Math;", "name: Math.random"],
    ["export const id = crypto.randomUUID();", "name: crypto"],
    ['export const page = fetch("https://example.com");', "name: fetch"],
    ["export const page = globalThis.fetch;", "name: globalThis"],
  ])("refuses %s", (source, problem) => {
    expect(impurities(source)).toContain(problem);
  });
});
