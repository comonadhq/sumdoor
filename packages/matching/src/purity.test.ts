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
  "setImmediate",
  "Worker",
  "EventSource",
  "WebSocket",
  "XMLHttpRequest",
  "eval",
  "Function",
]);

function violations(source: string) {
  const { program, errors } = parseSync("module.ts", source);
  const issues = errors.map((e) => e.message);
  function checkModule(name: string) {
    if (
      name === "@sumdoor/ledger/candidates" ||
      name === "@sumdoor/ledger/fingerprint" ||
      /^\.\/[a-z-]+$/.test(name)
    )
      return;
    issues.push(name);
  }
  const directUses = new Set<number>();
  new Visitor({
    ImportDeclaration: (node) => checkModule(node.source.value),
    ExportNamedDeclaration: (node) => {
      if (node.source) checkModule(node.source.value);
    },
    ExportAllDeclaration: (node) => checkModule(node.source.value),
    ImportExpression: () => issues.push("dynamic import"),
    TSImportType: () => issues.push("inline type import"),
    TSImportEqualsDeclaration: () => issues.push("import alias"),
    MetaProperty: () => issues.push("import.meta"),
    CallExpression: ({ callee }) => {
      if (callee.type === "Identifier" && callee.name === "Number") directUses.add(callee.start);
    },
    MemberExpression: ({ computed, object, property }) => {
      if (!computed && object.type === "Identifier") directUses.add(object.start);
      if (property.type === "Literal" && property.value === floatParser) issues.push(floatParser);
    },
    Identifier: ({ name, start }) => {
      if (impure.has(name) || name === "random" || name === "randomUUID") issues.push(name);
      if ((name === "Math" || name === "Number") && !directUses.has(start)) issues.push(name);
    },
  }).visit(program);
  return issues;
}

const files = [
  ...new Bun.Glob("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}").scanSync(import.meta.dir),
].filter((path) => !path.match(/\.test\.[mc]?[jt]sx?$/));
test("[control:P8-PURE] every matching source uses only pure dependencies and exact money", () => {
  expect(files).toContain("dedup.ts");
  for (const path of files)
    expect(violations(readFileSync(join(import.meta.dir, path), "utf8"))).toEqual([]);
});
test("allows direct numeric operations and indexing", () => {
  expect(violations("Number.isSafeInteger(Math.abs(Number(rows[i])))")).toEqual([]);
});

test.each([
  'import {db} from "@sumdoor/db/client"',
  'import type {accounts} from "@sumdoor/db/schema"',
  'import {SIGN} from "@sumdoor/db/vocabularies"',
  'import "@sumdoor/supabase"',
  'import "node:fs"',
  'import rules from "../goldens/dedup/thresholds.json"',
  'import("node:fs")',
  'export * from "@sumdoor/db"',
  'import "cross-fetch"',
  "fetch(url)",
  "process.env.X",
  "setImmediate(work)",
  "new Worker(url)",
  "new EventSource(url)",
  'const n = Number; n["parse" + "Float"](text)',
  'const m = Math; m["ran" + "dom"]()',
  "Date.now()",
  "new Date()",
  "Math.random()",
  "crypto.randomUUID()",
  "Bun.env.PORT",
  `${floatParser}(text)`,
  `Number.${floatParser}(text)`,
  `Number["${floatParser}"](text)`,
])("rejects planted %s", (source) => expect(violations(source).length).toBeGreaterThan(0));
