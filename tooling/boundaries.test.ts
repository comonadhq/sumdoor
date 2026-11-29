import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCHEMA_DIR = join(REPO_ROOT, "packages/db/src/schema");
const LEDGER_SRC_DIR = join(REPO_ROOT, "packages/ledger/src");
const CONTEXT_MAP = join(REPO_ROOT, "docs/product/domain/context-map.md");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");

type AstNode = { readonly type?: unknown; readonly [key: string]: unknown };

const tempRoots: string[] = [];
afterAll(() => {
  for (const root of tempRoots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function walkAst(root: unknown, onNode: (node: AstNode) => void): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push(current[i]);
      }
      continue;
    }
    if (!isNode(current)) continue;
    onNode(current);
    const entries = Object.entries(current);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const [key, child] = entry;
      if (key !== "type" && typeof child === "object" && child !== null) {
        stack.push(child);
      }
    }
  }
}

function plantFiles(prefix: string, files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath);
    mkdirSync(resolve(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return root;
}

function collectTsFiles(rootDir: string, options: { readonly includeTests: boolean }): string[] {
  const results: string[] = [];
  function walk(currentDir: string): void {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!/\.(?:ts|tsx|mts|cts)$/.test(entry.name)) continue;
      if (!options.includeTests && /\.(?:test|test-d|spec)\.(?:ts|tsx|mts|cts)$/.test(entry.name)) {
        continue;
      }
      results.push(fullPath);
    }
  }
  walk(rootDir);
  return results.sort();
}

function parseTs(filePath: string, content: string): ReturnType<typeof parseSync> {
  return parseSync(filePath, content, {
    lang: filePath.endsWith(".tsx") ? "tsx" : "ts",
    sourceType: "module",
  });
}

function stringLiteralValue(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (
    node.type === "TemplateLiteral" &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0
  ) {
    const quasis = node.quasis;
    if (
      Array.isArray(quasis) &&
      quasis.length === 1 &&
      isNode(quasis[0]) &&
      isNode(quasis[0].value)
    ) {
      const cooked = quasis[0].value.cooked;
      if (typeof cooked === "string") return cooked;
    }
  }
  return null;
}

function identifierName(node: unknown): string | null {
  if (isNode(node) && node.type === "Identifier" && typeof node.name === "string") {
    return node.name;
  }
  return null;
}

function propertyName(node: unknown, computed: boolean): string | null {
  if (!computed) return identifierName(node);
  return stringLiteralValue(node);
}

function calleeName(node: unknown): string | null {
  const direct = identifierName(node);
  if (direct !== null) return direct;
  if (isNode(node) && node.type === "MemberExpression") {
    return propertyName(node.property, node.computed === true);
  }
  return null;
}

function numericOptionValue(node: unknown, key: string): number | null {
  if (!isNode(node) || node.type !== "ObjectExpression" || !Array.isArray(node.properties)) {
    return null;
  }
  for (const prop of node.properties) {
    if (!isNode(prop) || prop.type !== "Property") continue;
    const propKey = identifierName(prop.key) ?? stringLiteralValue(prop.key);
    if (propKey !== key) continue;
    if (
      isNode(prop.value) &&
      prop.value.type === "Literal" &&
      typeof prop.value.value === "number"
    ) {
      return prop.value.value;
    }
  }
  return null;
}

const COLUMN_BUILDERS = new Set([
  "minorUnits",
  "safeInteger",
  "fxRate",
  "bytea",
  "jsonbValue",
  "bigint",
  "bigserial",
  "boolean",
  "char",
  "date",
  "decimal",
  "doublePrecision",
  "integer",
  "json",
  "jsonb",
  "numeric",
  "real",
  "serial",
  "smallint",
  "smallserial",
  "text",
  "time",
  "timestamp",
  "uuid",
  "varchar",
]);

/** Enforces `money-through-minor-units` over derived schema files (context-map.md §5). */
export function checkMoneyThroughMinorUnits(schemaDir: string): string[] {
  const violations: string[] = [];
  const files = collectTsFiles(schemaDir, { includeTests: false }).filter(
    (filePath) => !filePath.endsWith("/index.ts"),
  );

  for (const filePath of files) {
    const rel = relative(schemaDir, filePath);
    const content = readFileSync(filePath, "utf8");
    const parsed = parseTs(filePath, content);
    if (parsed.errors.length > 0) {
      violations.push(`${rel}: failed to parse schema file`);
      continue;
    }

    walkAst(parsed.program, (node) => {
      if (node.type === "CallExpression") {
        const callee = calleeName(node.callee);
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        if (callee === "parseFloat") {
          violations.push(`${rel}: forbidden parseFloat() call in schema file`);
        } else if (callee === "Number") {
          violations.push(`${rel}: forbidden Number() conversion in schema file`);
        } else if (callee !== null && COLUMN_BUILDERS.has(callee)) {
          const sqlColumn = stringLiteralValue(args[0]);
          if (sqlColumn !== null) {
            if (sqlColumn.endsWith("_minor") && callee !== "minorUnits") {
              violations.push(
                `${rel}: *_minor column "${sqlColumn}" must use minorUnits(), got ${callee}()`,
              );
            }
            if (callee === "minorUnits" && !sqlColumn.endsWith("_minor")) {
              violations.push(`${rel}: minorUnits("${sqlColumn}") must use a *_minor column name`);
            }
            if (callee === "numeric" || callee === "decimal") {
              const precision = numericOptionValue(args[1], "precision");
              const scale = numericOptionValue(args[1], "scale");
              if (precision === 10 && scale === 2) {
                violations.push(`${rel}: forbidden numeric(10,2) money column "${sqlColumn}"`);
              }
            }
          }
        }
      }

      if (
        node.type === "Literal" &&
        typeof node.value === "string" &&
        /numeric\s*\(\s*10\s*,\s*2\s*\)/i.test(node.value)
      ) {
        violations.push(`${rel}: forbidden numeric(10,2) literal in schema file`);
      }

      if (
        node.type === "TemplateElement" &&
        isNode(node.value) &&
        typeof node.value.raw === "string" &&
        /numeric\s*\(\s*10\s*,\s*2\s*\)/i.test(node.value.raw)
      ) {
        violations.push(`${rel}: forbidden numeric(10,2) literal in schema file`);
      }
    });
  }

  return violations;
}

const BARE_NODE_IO_MODULES = new Set([
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "dns",
  "fs",
  "http",
  "http2",
  "https",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "readline",
  "stream",
  "tls",
  "url",
  "worker_threads",
]);

const FORBIDDEN_PACKAGES = [
  "@nech/supabase",
  "@nech/api",
  "@nech/dashboard",
  "@nech/website",
  "@nech/jobs",
  "@nech/jobs-worker",
  "postgres",
  "pg",
  "drizzle-orm",
  "plaid",
  "@plaid/",
  "saltedge",
  "@saltedge/",
];

function isTypeOnlyImport(node: AstNode): boolean {
  if (node.importKind === "type") return true;
  const specifiers = node.specifiers;
  if (!Array.isArray(specifiers) || specifiers.length === 0) return false;
  return specifiers.every(
    (spec) => isNode(spec) && spec.type === "ImportSpecifier" && spec.importKind === "type",
  );
}

function isTypeOnlyExport(node: AstNode): boolean {
  if (node.exportKind === "type") return true;
  const specifiers = node.specifiers;
  if (!Array.isArray(specifiers) || specifiers.length === 0) return false;
  return specifiers.every(
    (spec) => isNode(spec) && spec.type === "ExportSpecifier" && spec.exportKind === "type",
  );
}

function checkPureImportSpecifier(
  rel: string,
  specifier: string,
  isTypeOnly: boolean,
  violations: string[],
): void {
  if (specifier === "@nech/db/vocabularies") {
    if (!isTypeOnly) {
      violations.push(
        `${rel}: only type-only imports from "@nech/db/vocabularies" are permitted in pure packages`,
      );
    }
    return;
  }
  if (specifier === "@nech/db" || specifier.startsWith("@nech/db/")) {
    violations.push(`${rel}: forbidden @nech/db import "${specifier}" in pure package`);
    return;
  }
  if (specifier.startsWith("node:") || BARE_NODE_IO_MODULES.has(specifier)) {
    violations.push(`${rel}: forbidden Node runtime import "${specifier}" in pure package`);
    return;
  }
  if (/(?:^|\/)apps\//.test(specifier)) {
    violations.push(`${rel}: forbidden apps/ import "${specifier}" in pure package`);
    return;
  }
  for (const pkg of FORBIDDEN_PACKAGES) {
    if (pkg.endsWith("/")) {
      if (specifier.startsWith(pkg)) {
        violations.push(`${rel}: forbidden import "${specifier}" in pure package`);
        return;
      }
    } else if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
      violations.push(`${rel}: forbidden import "${specifier}" in pure package`);
      return;
    }
  }
}

/** Enforces `pure-packages-have-no-io` over a pure package's source tree (context-map.md §5). */
export function checkPurePackageHasNoIo(packageSrcDir: string): string[] {
  const violations: string[] = [];
  const files = collectTsFiles(packageSrcDir, { includeTests: false });

  for (const filePath of files) {
    const rel = relative(packageSrcDir, filePath);
    const content = readFileSync(filePath, "utf8");
    const parsed = parseTs(filePath, content);
    if (parsed.errors.length > 0) {
      violations.push(`${rel}: failed to parse pure package file`);
      continue;
    }

    walkAst(parsed.program, (node) => {
      if (node.type === "ImportDeclaration") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(rel, spec, isTypeOnlyImport(node), violations);
        }
        return;
      }

      if (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(rel, spec, isTypeOnlyExport(node), violations);
        }
        return;
      }

      if (
        node.type === "TSImportEqualsDeclaration" &&
        isNode(node.moduleReference) &&
        node.moduleReference.type === "TSExternalModuleReference"
      ) {
        const spec = stringLiteralValue(node.moduleReference.expression);
        if (spec !== null) {
          checkPureImportSpecifier(rel, spec, node.importKind === "type", violations);
        } else {
          violations.push(`${rel}: forbidden dynamic import= reference in pure package`);
        }
        return;
      }

      if (node.type === "ImportExpression") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(rel, spec, false, violations);
        } else {
          violations.push(`${rel}: forbidden dynamic import() in pure package`);
        }
        return;
      }

      if (node.type === "CallExpression") {
        const direct = identifierName(node.callee);
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        if (direct === "require") {
          const spec = stringLiteralValue(args[0]);
          if (spec !== null) {
            checkPureImportSpecifier(rel, spec, false, violations);
          } else {
            violations.push(`${rel}: forbidden dynamic require() in pure package`);
          }
        } else if (direct === "fetch") {
          violations.push(`${rel}: forbidden fetch() call in pure package`);
        } else if (direct === "parseFloat") {
          violations.push(`${rel}: forbidden parseFloat() call in pure package`);
        } else if (isNode(node.callee) && node.callee.type === "MemberExpression") {
          const obj = identifierName(node.callee.object);
          const prop = propertyName(node.callee.property, node.callee.computed === true);
          if (
            obj !== null &&
            prop !== null &&
            ((obj === "globalThis" && prop === "fetch") ||
              (obj === "window" && prop === "fetch") ||
              (obj === "Date" && (prop === "now" || prop === "parse" || prop === "UTC")) ||
              (obj === "performance" && prop === "now") ||
              (obj === "Math" && prop === "random") ||
              (obj === "crypto" && (prop === "randomUUID" || prop === "getRandomValues")))
          ) {
            violations.push(`${rel}: forbidden ${obj}.${prop}() call in pure package`);
          }
        }
        return;
      }

      if (node.type === "NewExpression") {
        if (identifierName(node.callee) === "Date") {
          violations.push(`${rel}: forbidden new Date() clock access in pure package`);
        }
        return;
      }

      if (node.type === "MemberExpression") {
        const obj = identifierName(node.object);
        const prop = propertyName(node.property, node.computed === true);
        if (
          obj !== null &&
          prop !== null &&
          ((obj === "process" && prop === "env") ||
            (obj === "Bun" && prop === "env") ||
            (obj === "crypto" && prop === "subtle"))
        ) {
          violations.push(`${rel}: forbidden ${obj}.${prop} access in pure package`);
        }
        if (isNode(node.object) && node.object.type === "MetaProperty" && prop === "env") {
          violations.push(`${rel}: forbidden import.meta.env access in pure package`);
        }
      }
    });
  }

  return violations;
}

describe("boundary rules (docs/product/domain/context-map.md §5)", () => {
  test("[control:B07-S4-BOUNDARY-MONEY] money-through-minor-units is green on packages/db/src/schema and reds on planted breaches", () => {
    expect(checkMoneyThroughMinorUnits(SCHEMA_DIR)).toEqual([]);

    const plantedBigint = plantFiles("nech-boundary-money-bigint-", {
      "bad.ts": `import { bigint, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", { amountMinor: bigint("amount_minor", { mode: "number" }).notNull() });`,
    });
    expect(checkMoneyThroughMinorUnits(plantedBigint)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
    ]);

    const decimalOpts = ["precision: 10", "scale: 2"].join(", ");
    const plantedNumeric = plantFiles("nech-boundary-money-numeric-", {
      "bad.ts": `import { numeric, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", { amount: numeric("amount", { ${decimalOpts} }).notNull() });`,
    });
    expect(checkMoneyThroughMinorUnits(plantedNumeric)).toEqual([
      'bad.ts: forbidden numeric(10,2) money column "amount"',
    ]);

    const plantedFloat = plantFiles("nech-boundary-money-float-", {
      "bad.ts": `export const x = parseFloat("1.23");
export const y = Number("4.56");`,
    });
    expect(checkMoneyThroughMinorUnits(plantedFloat)).toEqual([
      "bad.ts: forbidden parseFloat() call in schema file",
      "bad.ts: forbidden Number() conversion in schema file",
    ]);
  });

  test("[control:B07-S4-BOUNDARY-PURE] pure-packages-have-no-io is green on packages/ledger and reds on planted breaches", () => {
    expect(checkPurePackageHasNoIo(LEDGER_SRC_DIR)).toEqual([]);

    const plantedDbClient = plantFiles("nech-boundary-pure-db-", {
      "bad.ts": `import { db } from "@nech/db/client";
export const leak = () => db;`,
    });
    expect(checkPurePackageHasNoIo(plantedDbClient)).toEqual([
      'bad.ts: forbidden @nech/db import "@nech/db/client" in pure package',
    ]);

    const plantedIoAndGlobals = plantFiles("nech-boundary-pure-io-", {
      "bad.ts": `import { createClient } from "@nech/supabase";
import { readFileSync } from "node:fs";
export function bad() {
  void createClient;
  void readFileSync;
  const url = process.env.API_URL ?? "";
  const when = Date.now();
  const rnd = Math.random();
  return fetch(url + String(when) + String(rnd));
}`,
    });
    expect(checkPurePackageHasNoIo(plantedIoAndGlobals)).toEqual([
      'bad.ts: forbidden import "@nech/supabase" in pure package',
      'bad.ts: forbidden Node runtime import "node:fs" in pure package',
      "bad.ts: forbidden process.env access in pure package",
      "bad.ts: forbidden Date.now() call in pure package",
      "bad.ts: forbidden Math.random() call in pure package",
      "bad.ts: forbidden fetch() call in pure package",
    ]);

    const plantedVocabTypeOnly = plantFiles("nech-boundary-pure-vocab-", {
      "ok.ts": `import type { FlowType } from "@nech/db/vocabularies";
export const kind = (flow: FlowType): FlowType => flow;`,
    });
    expect(checkPurePackageHasNoIo(plantedVocabTypeOnly)).toEqual([]);

    const plantedVocabValue = plantFiles("nech-boundary-pure-vocab-val-", {
      "bad.ts": `import { FLOW_TYPES } from "@nech/db/vocabularies";
export const list = FLOW_TYPES;`,
    });
    expect(checkPurePackageHasNoIo(plantedVocabValue)).toEqual([
      'bad.ts: only type-only imports from "@nech/db/vocabularies" are permitted in pure packages',
    ]);
  });

  test("context-map.md §5 marks both B07/S4 boundary rules active and @nech/ledger/fingerprint resolves from apps/api", () => {
    const mapText = readFileSync(CONTEXT_MAP, "utf8");
    expect(mapText).toMatch(/\| `money-through-minor-units` \|[^\n]*\| active · B07 \|/);
    expect(mapText).toMatch(
      /\| `pure-packages-have-no-io` \|[^\n]*\| active for `packages\/ledger` · B07/,
    );

    const resolved = Bun.resolveSync("@nech/ledger/fingerprint", API_SRC_DIR);
    expect(resolved).toBe(join(LEDGER_SRC_DIR, "fingerprint.ts"));
  });
});
