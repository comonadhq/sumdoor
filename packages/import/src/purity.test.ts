import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseSync, Visitor } from "oxc-parser";

const floatParser = "parse" + "Float";
const impure = new Set([
  floatParser,
  "Bun",
  "Date",
  "Temporal",
  "performance",
  "process",
  "crypto",
  "fetch",
  "global",
  "globalThis",
  "window",
  "self",
  "require",
  "setTimeout",
  "setInterval",
  "WebSocket",
  "XMLHttpRequest",
  "eval",
  "Function",
]);

function violations(source: string) {
  const { program, errors } = parseSync("module.ts", source);
  const issues = errors.map((e) => e.message);
  function checkModule(name: string, typeOnly: boolean) {
    if (typeOnly && (name === "@sumdoor/db/vocabularies" || name === "@sumdoor/llm")) return;
    if (name === "zod" || name === "@sumdoor/ledger/money" || /^\.\/[a-z-]+$/.test(name)) return;
    issues.push(name);
  }
  new Visitor({
    ImportDeclaration: (node) => checkModule(node.source.value, node.importKind === "type"),
    ExportNamedDeclaration: (node) => {
      if (node.source) checkModule(node.source.value, node.exportKind === "type");
    },
    ExportAllDeclaration: (node) => checkModule(node.source.value, node.exportKind === "type"),
    ImportExpression: () => issues.push("dynamic import"),
    TSImportType: () => issues.push("inline type import"),
    TSImportEqualsDeclaration: () => issues.push("import alias"),
    MetaProperty: () => issues.push("import.meta"),
    Identifier: ({ name }) => {
      if (impure.has(name) || name === "random" || name === "randomUUID") issues.push(name);
    },
    MemberExpression: ({ computed, object, property }) => {
      if (computed && object.type === "Identifier" && ["Math", "Number"].includes(object.name))
        issues.push(object.name);
      if (property.type === "Literal" && property.value === floatParser) issues.push(floatParser);
    },
  }).visit(program);
  return issues;
}

const files = [
  ...new Bun.Glob("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}").scanSync(import.meta.dir),
].filter((path) => !path.match(/\.test\.[mc]?[jt]sx?$/));
test("[control:B11-PURE] every import source uses only pure dependencies and exact money", () => {
  expect(files).toContain("parser.ts");
  for (const path of files)
    expect(violations(readFileSync(join(import.meta.dir, path), "utf8"))).toEqual([]);
});
test.each([
  'import {db} from "@sumdoor/db/client"',
  'import type {accounts} from "@sumdoor/db/schema"',
  'import {SIGN} from "@sumdoor/db/vocabularies"',
  'import "@sumdoor/supabase"',
  'import "@sumdoor/llm/gateway"',
  'import "@ai-sdk/gateway"',
  'import "node:fs"',
  'export * from "@ai-sdk/provider"',
  'import "cross-fetch"',
  "fetch(url)",
  "process.env.X",
  "Date.now()",
  "new Date()",
  "Math.random()",
  "crypto.randomUUID()",
  "Bun.env.PORT",
  `${floatParser}(text)`,
  `Number.${floatParser}(text)`,
  `Number["${floatParser}"](text)`,
])("rejects planted %s", (source) => expect(violations(source).length).toBeGreaterThan(0));
