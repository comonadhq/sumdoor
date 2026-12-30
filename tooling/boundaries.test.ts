import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseSync } from "oxc-parser";

import dbPackage from "../packages/db/package.json";
import { importTables } from "./stack/derive-schema";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCHEMA_DIR = join(REPO_ROOT, "packages/db/src/schema");
const LEDGER_SRC_DIR = join(REPO_ROOT, "packages/ledger/src");
const CONTEXT_MAP = join(REPO_ROOT, "docs/product/domain/context-map.md");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const SERVICES_DIR = join(API_SRC_DIR, "services");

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

type WalkContext = {
  readonly parent: AstNode | null;
  readonly parentKey: string | null;
  readonly inTypeContext: boolean;
  readonly inBindingPattern: boolean;
};

const TYPE_CHILD_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "implements",
]);

const VALUE_WRAPPING_TS_NODES = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSInstantiationExpression",
  "TSTypeAssertion",
]);

function isExecutableTsValueEdge(parent: AstNode, parentType: string, key: string): boolean {
  if (VALUE_WRAPPING_TS_NODES.has(parentType) && key === "expression") return true;
  if (parentType === "TSModuleDeclaration" && parent.declare !== true && key === "body") {
    return true;
  }
  if (parentType === "TSModuleBlock" && key === "body") return true;
  if (parentType === "TSEnumDeclaration" && parent.declare !== true && key === "body") return true;
  if (parentType === "TSEnumBody" && key === "members") return true;
  if (parentType === "TSEnumMember" && key === "initializer") return true;
  if (parentType === "TSParameterProperty" && key === "parameter") return true;
  if (parentType === "TSExportAssignment" && key === "expression") return true;
  return false;
}

function nextWalkFlags(
  parent: AstNode,
  key: string,
  parentInType: boolean,
  parentInBinding: boolean,
): { readonly inTypeContext: boolean; readonly inBindingPattern: boolean } {
  const parentType = typeof parent.type === "string" ? parent.type : "";
  const inTypeContext =
    parentInType ||
    TYPE_CHILD_KEYS.has(key) ||
    (parentType === "ExportNamedDeclaration" &&
      key === "specifiers" &&
      (parent.exportKind === "type" || parent.source !== null)) ||
    (parentType === "ExportSpecifier" && parent.exportKind === "type") ||
    (parentType.startsWith("TS") && !isExecutableTsValueEdge(parent, parentType, key));

  let inBindingPattern = parentInBinding;
  if (
    (parentType === "VariableDeclarator" && key === "id") ||
    ((parentType === "FunctionDeclaration" ||
      parentType === "FunctionExpression" ||
      parentType === "ArrowFunctionExpression") &&
      key === "params") ||
    (parentType === "CatchClause" && key === "param") ||
    ((parentType === "ForInStatement" || parentType === "ForOfStatement") && key === "left") ||
    (parentType === "AssignmentExpression" &&
      key === "left" &&
      isNode(parent.left) &&
      (parent.left.type === "ObjectPattern" || parent.left.type === "ArrayPattern"))
  ) {
    inBindingPattern = true;
  } else if (
    (parentType === "AssignmentPattern" && key === "right") ||
    (parentType === "Property" && key === "key" && parent.computed === true) ||
    parentType === "MemberExpression"
  ) {
    inBindingPattern = false;
  }

  return { inTypeContext, inBindingPattern };
}

function walkAst(root: unknown, onNode: (node: AstNode, context: WalkContext) => void): void {
  const stack: Array<{
    readonly value: unknown;
    readonly parent: AstNode | null;
    readonly parentKey: string | null;
    readonly inTypeContext: boolean;
    readonly inBindingPattern: boolean;
  }> = [
    {
      value: root,
      parent: null,
      parentKey: null,
      inTypeContext: false,
      inBindingPattern: false,
    },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    const { value: current, parent, parentKey, inTypeContext, inBindingPattern } = frame;
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push({ value: current[i], parent, parentKey, inTypeContext, inBindingPattern });
      }
      continue;
    }
    if (!isNode(current)) continue;
    onNode(current, { parent, parentKey, inTypeContext, inBindingPattern });
    const entries = Object.entries(current);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const [key, child] = entry;
      if (key !== "type" && typeof child === "object" && child !== null) {
        const flags = nextWalkFlags(current, key, inTypeContext, inBindingPattern);
        stack.push({
          value: child,
          parent: current,
          parentKey: key,
          inTypeContext: flags.inTypeContext,
          inBindingPattern: flags.inBindingPattern,
        });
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

function collectSourceFiles(
  rootDir: string,
  options: { readonly includeTests: boolean },
): string[] {
  const results: string[] = [];
  function walk(currentDir: string): void {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!/\.(?:[mc]?[jt]s|[jt]sx)$/.test(entry.name)) continue;
      if (
        !options.includeTests &&
        /\.(?:test|test-d|spec)\.(?:[mc]?[jt]s|[jt]sx)$/.test(entry.name)
      ) {
        continue;
      }
      results.push(fullPath);
    }
  }
  walk(rootDir);
  return results.sort();
}

function parserLangForFile(filePath: string): "ts" | "tsx" | "js" | "jsx" {
  if (filePath.endsWith(".tsx")) return "tsx";
  if (filePath.endsWith(".jsx")) return "jsx";
  if (/\.(?:js|mjs|cjs)$/.test(filePath)) return "js";
  return "ts";
}

function parseModule(filePath: string, content: string): ReturnType<typeof parseSync> {
  return parseSync(filePath, content, {
    lang: parserLangForFile(filePath),
    sourceType: "module",
    preserveParens: false,
  });
}

function unwrapExpression(node: unknown): unknown {
  let current = node;
  while (
    isNode(current) &&
    typeof current.type === "string" &&
    (current.type === "ParenthesizedExpression" ||
      current.type === "ChainExpression" ||
      VALUE_WRAPPING_TS_NODES.has(current.type))
  ) {
    current = current.expression;
  }
  return current;
}

function stringLiteralValue(node: unknown): string | null {
  const unwrapped = unwrapExpression(node);
  if (!isNode(unwrapped)) return null;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
    return unwrapped.value;
  }
  if (
    unwrapped.type === "TemplateLiteral" &&
    Array.isArray(unwrapped.expressions) &&
    unwrapped.expressions.length === 0
  ) {
    const quasis = unwrapped.quasis;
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
  const unwrapped = unwrapExpression(node);
  if (isNode(unwrapped) && unwrapped.type === "Identifier" && typeof unwrapped.name === "string") {
    return unwrapped.name;
  }
  return null;
}

function propertyName(node: unknown, computed: boolean): string | null {
  if (!computed) return identifierName(node) ?? stringLiteralValue(node);
  return stringLiteralValue(node);
}

const GLOBAL_CONTAINERS = new Set(["globalThis", "window", "self", "global"]);

function rawMemberPath(node: unknown): string[] | null {
  const unwrapped = unwrapExpression(node);
  const direct = identifierName(unwrapped);
  if (direct !== null) return [direct];
  if (isNode(unwrapped) && unwrapped.type === "MemberExpression") {
    const base = rawMemberPath(unwrapped.object);
    const prop = propertyName(unwrapped.property, unwrapped.computed === true);
    if (base === null || prop === null) return null;
    return [...base, prop];
  }
  return null;
}

function normalizedGlobalPath(node: unknown): string[] | null {
  const raw = rawMemberPath(node);
  if (raw === null) return null;
  let start = 0;
  while (start < raw.length && GLOBAL_CONTAINERS.has(raw[start] ?? "")) {
    start += 1;
  }
  const stripped = raw.slice(start);
  return stripped.length > 0 ? stripped : null;
}

function isGlobalContainerChain(node: unknown): boolean {
  const raw = rawMemberPath(node);
  return raw !== null && raw.length > 0 && raw.every((part) => GLOBAL_CONTAINERS.has(part));
}

function numericLiteralValue(node: unknown): number | null {
  const unwrapped = unwrapExpression(node);
  if (!isNode(unwrapped)) return null;
  if (unwrapped.type === "Literal" && typeof unwrapped.value === "number") {
    return unwrapped.value;
  }
  if (
    unwrapped.type === "UnaryExpression" &&
    (unwrapped.operator === "+" || unwrapped.operator === "-")
  ) {
    const inner = numericLiteralValue(unwrapped.argument);
    if (inner !== null) {
      return unwrapped.operator === "-" ? -inner : inner;
    }
  }
  return null;
}

function collectConstObjectBindings(program: unknown): Map<string, AstNode> {
  const bindings = new Map<string, AstNode>();
  walkAst(program, (node) => {
    if (node.type !== "VariableDeclaration" || node.kind !== "const") return;
    if (!Array.isArray(node.declarations)) return;
    for (const decl of node.declarations) {
      if (!isNode(decl) || decl.type !== "VariableDeclarator") continue;
      const name = identifierName(decl.id);
      const init = unwrapExpression(decl.init);
      if (name !== null && isNode(init) && init.type === "ObjectExpression") {
        bindings.set(name, init);
      }
    }
  });
  return bindings;
}

function numericOptionValue(
  node: unknown,
  key: string,
  constObjects: ReadonlyMap<string, AstNode>,
): number | null {
  let unwrapped = unwrapExpression(node);
  const ident = identifierName(unwrapped);
  if (ident !== null) {
    const resolvedObj = constObjects.get(ident);
    if (resolvedObj !== undefined) {
      unwrapped = resolvedObj;
    }
  }
  if (
    !isNode(unwrapped) ||
    unwrapped.type !== "ObjectExpression" ||
    !Array.isArray(unwrapped.properties)
  ) {
    return null;
  }
  for (const prop of unwrapped.properties) {
    if (!isNode(prop) || prop.type !== "Property") continue;
    const propKey = propertyName(prop.key, prop.computed === true);
    if (propKey !== key) continue;
    const num = numericLiteralValue(prop.value);
    if (num !== null) return num;
  }
  return null;
}

type ImportBinding = {
  readonly source: string;
  readonly imported: string;
};

type ResolvedCallee = {
  readonly source: string | null;
  readonly imported: string;
  readonly label: string;
};

function isDrizzleSource(source: string | null): boolean {
  return source === "drizzle-orm" || (source?.startsWith("drizzle-orm/") ?? false);
}

function collectImportBindings(program: unknown): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  if (!isNode(program)) return bindings;
  const body = program.body;
  if (!Array.isArray(body)) return bindings;
  for (const stmt of body) {
    if (!isNode(stmt) || stmt.type !== "ImportDeclaration" || stmt.importKind === "type") continue;
    const source = stringLiteralValue(stmt.source);
    if (source === null || !Array.isArray(stmt.specifiers)) continue;
    for (const spec of stmt.specifiers) {
      if (!isNode(spec) || spec.importKind === "type") continue;
      const local = identifierName(spec.local);
      if (local === null) continue;
      if (spec.type === "ImportSpecifier") {
        const imported = identifierName(spec.imported) ?? stringLiteralValue(spec.imported);
        if (imported !== null) {
          bindings.set(local, { source, imported });
        }
      } else if (spec.type === "ImportDefaultSpecifier") {
        bindings.set(local, { source, imported: "default" });
      } else if (spec.type === "ImportNamespaceSpecifier") {
        bindings.set(local, { source, imported: "*" });
      }
    }
  }
  return bindings;
}

function resolveCallee(
  callee: unknown,
  imports: ReadonlyMap<string, ImportBinding>,
  builderParam: string | null = null,
): ResolvedCallee | null {
  const unwrapped = unwrapExpression(callee);
  const direct = identifierName(unwrapped);
  if (direct !== null) {
    const binding = imports.get(direct);
    return {
      source: binding?.source ?? null,
      imported: binding?.imported ?? direct,
      label: direct,
    };
  }
  if (isNode(unwrapped) && unwrapped.type === "MemberExpression") {
    const prop = propertyName(unwrapped.property, unwrapped.computed === true);
    if (prop === null) return null;
    const objName = identifierName(unwrapped.object);
    if (objName !== null) {
      if (builderParam !== null && objName === builderParam) {
        return { source: "drizzle-orm/pg-core", imported: prop, label: `${objName}.${prop}` };
      }
      const binding = imports.get(objName);
      if (binding?.imported === "*") {
        return { source: binding.source, imported: prop, label: `${objName}.${prop}` };
      }
    }
    const raw = rawMemberPath(unwrapped);
    const norm = normalizedGlobalPath(unwrapped);
    if (raw !== null && norm !== null) {
      return { source: null, imported: norm.join("."), label: raw.join(".") };
    }
  }
  return null;
}

function isVerifiedMinorUnits(
  resolved: ResolvedCallee | null,
  filePath: string,
  schemaDir: string,
): boolean {
  if (resolved === null || resolved.imported !== "minorUnits" || resolved.source === null) {
    return false;
  }
  if (!resolved.source.startsWith(".")) return false;
  const target = resolve(dirname(filePath), resolved.source)
    .replace(/\.(?:[mc]?[jt]s|[jt]sx)$/, "")
    .replace(/\/index$/, "");
  const typesDir = resolve(schemaDir, "../types");
  return target === typesDir || target === join(typesDir, "minor-units");
}

function isDecimalBuilder(resolved: ResolvedCallee | null): boolean {
  return (
    resolved !== null &&
    (resolved.imported === "numeric" || resolved.imported === "decimal") &&
    (resolved.source === null || isDrizzleSource(resolved.source))
  );
}

function isTableDefinitionCall(
  node: AstNode,
  imports: ReadonlyMap<string, ImportBinding>,
): boolean {
  const callee = unwrapExpression(node.callee);
  const resolved = resolveCallee(callee, imports);
  if (
    resolved !== null &&
    resolved.imported === "pgTable" &&
    (resolved.source === null || isDrizzleSource(resolved.source))
  ) {
    return true;
  }
  if (isNode(callee) && callee.type === "MemberExpression") {
    return propertyName(callee.property, callee.computed === true) === "table";
  }
  return false;
}

function extractTableColumns(
  arg: unknown,
): { readonly columnsObj: AstNode; readonly builderParam: string | null } | null {
  const unwrapped = unwrapExpression(arg);
  if (!isNode(unwrapped)) return null;
  if (unwrapped.type === "ObjectExpression") {
    return { columnsObj: unwrapped, builderParam: null };
  }
  if (unwrapped.type === "ArrowFunctionExpression" || unwrapped.type === "FunctionExpression") {
    const params = Array.isArray(unwrapped.params) ? unwrapped.params : [];
    const builderParam = identifierName(params[0]);
    const body = unwrapExpression(unwrapped.body);
    if (isNode(body) && body.type === "ObjectExpression") {
      return { columnsObj: body, builderParam };
    }
    if (isNode(body) && body.type === "BlockStatement" && Array.isArray(body.body)) {
      for (const stmt of body.body) {
        if (!isNode(stmt) || stmt.type !== "ReturnStatement") continue;
        const ret = unwrapExpression(stmt.argument);
        if (isNode(ret) && ret.type === "ObjectExpression") {
          return { columnsObj: ret, builderParam };
        }
      }
    }
  }
  return null;
}

function rootColumnBuilderCall(expr: unknown): AstNode | null {
  let current = unwrapExpression(expr);
  while (isNode(current) && current.type === "CallExpression") {
    const callee = unwrapExpression(current.callee);
    if (isNode(callee) && callee.type === "MemberExpression") {
      const obj = unwrapExpression(callee.object);
      if (isNode(obj) && obj.type === "CallExpression") {
        current = obj;
        continue;
      }
    }
    return current;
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

const DECIMAL_10_2_LITERAL = /(?:numeric|decimal)\s*\(\s*10\s*,\s*2\s*\)/i;

function checkNumeric102Options(
  rel: string,
  columnLabel: string,
  args: readonly unknown[],
  explicitSqlColumn: string | null,
  constObjects: ReadonlyMap<string, AstNode>,
  violations: string[],
): void {
  const optionsArg = explicitSqlColumn !== null ? args[1] : args[0];
  const precision = numericOptionValue(optionsArg, "precision", constObjects);
  const scale = numericOptionValue(optionsArg, "scale", constObjects);
  if (precision === 10 && scale === 2) {
    violations.push(`${rel}: forbidden numeric(10,2) money column "${columnLabel}"`);
  }
}

/** Enforces `money-through-minor-units` over derived schema files (context-map.md §5). */
export function checkMoneyThroughMinorUnits(schemaDir: string): string[] {
  const violations: string[] = [];
  const files = collectSourceFiles(schemaDir, { includeTests: false });

  for (const filePath of files) {
    const rel = relative(schemaDir, filePath);
    const content = readFileSync(filePath, "utf8");
    const parsed = parseModule(filePath, content);
    if (parsed.errors.length > 0) {
      violations.push(`${rel}: failed to parse schema file`);
      continue;
    }

    const imports = collectImportBindings(parsed.program);
    const constObjects = collectConstObjectBindings(parsed.program);
    const checkedColumnCalls = new Set<AstNode>();

    walkAst(parsed.program, (node) => {
      if (node.type === "NewExpression") {
        const resolved = resolveCallee(node.callee, imports);
        if (resolved !== null && resolved.imported === "Number" && resolved.source === null) {
          violations.push(`${rel}: forbidden new Number() conversion in schema file`);
        }
        return;
      }

      if (node.type === "CallExpression") {
        const args = Array.isArray(node.arguments) ? node.arguments : [];

        if (isTableDefinitionCall(node, imports)) {
          const extracted = extractTableColumns(args[1]);
          if (extracted !== null && Array.isArray(extracted.columnsObj.properties)) {
            for (const prop of extracted.columnsObj.properties) {
              if (!isNode(prop) || prop.type !== "Property") continue;
              const propKey = propertyName(prop.key, prop.computed === true);
              const rootCall = rootColumnBuilderCall(prop.value);
              if (rootCall === null) {
                if (propKey?.endsWith("_minor")) {
                  violations.push(
                    `${rel}: *_minor column "${propKey}" must be built directly by minorUnits()`,
                  );
                }
                continue;
              }
              checkedColumnCalls.add(rootCall);
              const callArgs = Array.isArray(rootCall.arguments) ? rootCall.arguments : [];
              const explicitSqlColumn = stringLiteralValue(callArgs[0]);
              const effectiveColumn = explicitSqlColumn ?? propKey;
              const resolved = resolveCallee(rootCall.callee, imports, extracted.builderParam);
              const verifiedMinorUnits = isVerifiedMinorUnits(resolved, filePath, schemaDir);

              if (effectiveColumn?.endsWith("_minor")) {
                if (!verifiedMinorUnits) {
                  if (resolved !== null && resolved.label === "minorUnits") {
                    violations.push(
                      `${rel}: *_minor column "${effectiveColumn}" must use minorUnits() from "../types", got ${resolved.imported}() from "${resolved.source ?? "local"}"`,
                    );
                  } else {
                    violations.push(
                      `${rel}: *_minor column "${effectiveColumn}" must use minorUnits(), got ${resolved?.label ?? "unknown"}()`,
                    );
                  }
                }
              } else if (verifiedMinorUnits) {
                violations.push(
                  `${rel}: minorUnits("${effectiveColumn ?? ""}") must use a *_minor column name`,
                );
              }

              if (isDecimalBuilder(resolved)) {
                checkNumeric102Options(
                  rel,
                  effectiveColumn ?? "",
                  callArgs,
                  explicitSqlColumn,
                  constObjects,
                  violations,
                );
              }
            }
          }
          return;
        }

        const resolved = resolveCallee(node.callee, imports);
        if (
          resolved !== null &&
          resolved.source === null &&
          (resolved.imported === "parseFloat" || resolved.imported === "Number.parseFloat")
        ) {
          violations.push(`${rel}: forbidden parseFloat() call in schema file`);
          return;
        }
        if (resolved !== null && resolved.source === null && resolved.imported === "Number") {
          violations.push(`${rel}: forbidden Number() conversion in schema file`);
          return;
        }

        if (checkedColumnCalls.has(node)) return;

        const explicitSqlColumn = stringLiteralValue(args[0]);
        if (isDecimalBuilder(resolved)) {
          checkNumeric102Options(
            rel,
            explicitSqlColumn ?? "",
            args,
            explicitSqlColumn,
            constObjects,
            violations,
          );
        }

        const verifiedMinorUnits = isVerifiedMinorUnits(resolved, filePath, schemaDir);
        if (
          verifiedMinorUnits &&
          explicitSqlColumn !== null &&
          !explicitSqlColumn.endsWith("_minor")
        ) {
          violations.push(
            `${rel}: minorUnits("${explicitSqlColumn}") must use a *_minor column name`,
          );
        } else if (
          !verifiedMinorUnits &&
          explicitSqlColumn !== null &&
          explicitSqlColumn.endsWith("_minor") &&
          resolved !== null &&
          (COLUMN_BUILDERS.has(resolved.imported) || isDrizzleSource(resolved.source))
        ) {
          violations.push(
            `${rel}: *_minor column "${explicitSqlColumn}" must use minorUnits(), got ${resolved.label}()`,
          );
        }
        return;
      }

      if (
        node.type === "Literal" &&
        typeof node.value === "string" &&
        DECIMAL_10_2_LITERAL.test(node.value)
      ) {
        violations.push(`${rel}: forbidden numeric(10,2) literal in schema file`);
      }

      if (
        node.type === "TemplateElement" &&
        isNode(node.value) &&
        ((typeof node.value.raw === "string" && DECIMAL_10_2_LITERAL.test(node.value.raw)) ||
          (typeof node.value.cooked === "string" && DECIMAL_10_2_LITERAL.test(node.value.cooked)))
      ) {
        violations.push(`${rel}: forbidden numeric(10,2) literal in schema file`);
      }
    });
  }

  return violations;
}

const BARE_NODE_IO_MODULES = new Set([
  "async_hooks",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "readline",
  "repl",
  "sqlite",
  "stream",
  "timers",
  "tls",
  "trace_events",
  "tty",
  "url",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

const FORBIDDEN_PACKAGES = [
  "@sumdoor/supabase",
  "@sumdoor/banking",
  "@sumdoor/llm/gateway",
  "@ai-sdk/",
  "ai",
  "@sumdoor/api",
  "@sumdoor/dashboard",
  "@sumdoor/website",
  "@sumdoor/jobs",
  "@sumdoor/jobs-worker",
  "@supabase/",
  "@trigger.dev/",
  "postgres",
  "pg",
  "drizzle-orm",
  "plaid",
  "@plaid/",
  "saltedge",
  "@saltedge/",
  "undici",
  "axios",
  "node-fetch",
  "got",
  "ky",
  "ioredis",
  "redis",
  "ws",
  "resend",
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
  filePath: string,
  packageSrcDir: string,
  specifier: string,
  isTypeOnly: boolean,
  violations: string[],
): void {
  if (specifier === "@sumdoor/db/vocabularies") {
    if (!isTypeOnly) {
      violations.push(
        `${rel}: only type-only imports from "@sumdoor/db/vocabularies" are permitted in pure packages`,
      );
    }
    return;
  }
  if (specifier === "@sumdoor/db" || specifier.startsWith("@sumdoor/db/")) {
    violations.push(`${rel}: forbidden @sumdoor/db import "${specifier}" in pure package`);
    return;
  }
  if (specifier === "bun" || specifier.startsWith("bun:") || specifier.startsWith("bun/")) {
    violations.push(`${rel}: forbidden Bun runtime import "${specifier}" in pure package`);
    return;
  }
  const bareRoot = specifier.split("/")[0] ?? "";
  if (specifier.startsWith("node:") || BARE_NODE_IO_MODULES.has(bareRoot)) {
    violations.push(`${rel}: forbidden Node runtime import "${specifier}" in pure package`);
    return;
  }
  if (specifier.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) {
    violations.push(`${rel}: forbidden URL or absolute import "${specifier}" in pure package`);
    return;
  }
  if (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  ) {
    if (/(?:^|\/)[^/]+\.(?:test|test-d|spec)(?:\.(?:[mc]?[jt]s|[jt]sx))?$/.test(specifier)) {
      violations.push(`${rel}: forbidden test-file import "${specifier}" in pure package`);
      return;
    }
    const resolvedTarget = resolve(dirname(filePath), specifier);
    const relFromPackageSrc = relative(resolve(packageSrcDir), resolvedTarget);
    if (
      relFromPackageSrc === ".." ||
      relFromPackageSrc.startsWith("../") ||
      isAbsolute(relFromPackageSrc)
    ) {
      violations.push(
        `${rel}: forbidden relative import "${specifier}" escaping pure package source directory`,
      );
    }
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

const FORBIDDEN_VALUE_IDENTIFIERS = new Set([
  "globalThis",
  "window",
  "self",
  "eval",
  "Function",
  "crypto",
  "performance",
  "fetch",
  "process",
  "Bun",
  "Date",
  "require",
  "parseFloat",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
]);

const FORBIDDEN_CONSTRUCTORS = new Set([
  "Date",
  "Function",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
]);

const FORBIDDEN_CRYPTO_MEMBERS = new Set(["randomUUID", "getRandomValues", "subtle"]);

function markSubtreeHandled(root: unknown, handled: Set<AstNode>): void {
  walkAst(root, (node) => {
    handled.add(node);
  });
}

function isValueIdentifierReference(context: WalkContext): boolean {
  if (context.inTypeContext || context.inBindingPattern) return false;
  const { parent, parentKey } = context;
  if (parent === null) return false;
  if (parent.type === "MemberExpression" && parentKey === "property" && parent.computed !== true) {
    return false;
  }
  if (parent.type === "Property" && parentKey === "key" && parent.computed !== true) {
    return false;
  }
  if (
    (parent.type === "FunctionDeclaration" ||
      parent.type === "FunctionExpression" ||
      parent.type === "ClassDeclaration" ||
      parent.type === "ClassExpression") &&
    parentKey === "id"
  ) {
    return false;
  }
  if (
    (parent.type === "MethodDefinition" ||
      parent.type === "PropertyDefinition" ||
      parent.type === "AccessorProperty") &&
    parentKey === "key" &&
    parent.computed !== true
  ) {
    return false;
  }
  if (
    (parent.type === "LabeledStatement" ||
      parent.type === "BreakStatement" ||
      parent.type === "ContinueStatement") &&
    parentKey === "label"
  ) {
    return false;
  }
  if (
    parent.type === "ImportSpecifier" ||
    parent.type === "ImportDefaultSpecifier" ||
    parent.type === "ImportNamespaceSpecifier"
  ) {
    return false;
  }
  if (parent.type === "ExportSpecifier" && parentKey === "exported") {
    return false;
  }
  if (
    parent.type === "ExportNamedDeclaration" ||
    parent.type === "ExportAllDeclaration" ||
    parent.type === "ImportDeclaration"
  ) {
    return false;
  }
  return true;
}

function checkNestedObjectPattern(
  rel: string,
  pattern: unknown,
  containerLabel: string,
  containerKind: "global" | "Math" | "Number" | "performance" | "crypto",
  init: unknown,
  handled: Set<AstNode>,
  violations: string[],
): void {
  const unwrappedPattern = unwrapExpression(pattern);
  if (
    !isNode(unwrappedPattern) ||
    unwrappedPattern.type !== "ObjectPattern" ||
    !Array.isArray(unwrappedPattern.properties)
  ) {
    return;
  }

  for (const prop of unwrappedPattern.properties) {
    if (!isNode(prop)) continue;
    if (prop.type === "RestElement") {
      violations.push(`${rel}: forbidden destructuring of ${containerLabel} in pure package`);
      markSubtreeHandled(init, handled);
      continue;
    }
    if (prop.type !== "Property") continue;
    const key = propertyName(prop.key, prop.computed === true);
    if (key === null) continue;

    if (containerKind === "global") {
      if (FORBIDDEN_VALUE_IDENTIFIERS.has(key) || GLOBAL_CONTAINERS.has(key)) {
        violations.push(`${rel}: forbidden ${containerLabel}.${key} destructuring in pure package`);
        markSubtreeHandled(init, handled);
        continue;
      }
      if (key === "Math" || key === "Number") {
        checkNestedObjectPattern(
          rel,
          prop.value,
          `${containerLabel}.${key}`,
          key,
          init,
          handled,
          violations,
        );
      }
      continue;
    }

    const forbidden =
      (containerKind === "Math" && key === "random") ||
      (containerKind === "Number" && key === "parseFloat") ||
      (containerKind === "performance" && key === "now") ||
      (containerKind === "crypto" && FORBIDDEN_CRYPTO_MEMBERS.has(key));
    if (forbidden) {
      violations.push(`${rel}: forbidden ${containerLabel}.${key} destructuring in pure package`);
      markSubtreeHandled(init, handled);
    }
  }
}

function checkDestructuredPattern(
  rel: string,
  pattern: unknown,
  init: unknown,
  handled: Set<AstNode>,
  violations: string[],
): void {
  if (isGlobalContainerChain(init)) {
    const raw = rawMemberPath(init);
    const label = raw?.[0] ?? "globalThis";
    checkNestedObjectPattern(rel, pattern, label, "global", init, handled, violations);
    return;
  }

  const initPath = normalizedGlobalPath(init);
  if (initPath === null || initPath.length !== 1) return;
  const root = initPath[0];
  if (root === "Math" || root === "Number" || root === "performance" || root === "crypto") {
    checkNestedObjectPattern(rel, pattern, root, root, init, handled, violations);
  }
}

/** Enforces `pure-packages-have-no-io` over a pure package's source tree (context-map.md §5). */
export function checkPurePackageHasNoIo(packageSrcDir: string): string[] {
  const violations: string[] = [];
  const files = collectSourceFiles(packageSrcDir, { includeTests: false });

  for (const filePath of files) {
    const rel = relative(packageSrcDir, filePath);
    const content = readFileSync(filePath, "utf8");
    const parsed = parseModule(filePath, content);
    if (parsed.errors.length > 0) {
      violations.push(`${rel}: failed to parse pure package file`);
      continue;
    }

    const handledExpressions = new Set<AstNode>();

    walkAst(parsed.program, (node, context) => {
      if (node.type === "ImportDeclaration") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(
            rel,
            filePath,
            packageSrcDir,
            spec,
            isTypeOnlyImport(node),
            violations,
          );
        }
        return;
      }

      if (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(
            rel,
            filePath,
            packageSrcDir,
            spec,
            isTypeOnlyExport(node),
            violations,
          );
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
          checkPureImportSpecifier(
            rel,
            filePath,
            packageSrcDir,
            spec,
            node.importKind === "type",
            violations,
          );
        } else {
          violations.push(`${rel}: forbidden dynamic import= reference in pure package`);
        }
        return;
      }

      if (node.type === "TSImportType") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(rel, filePath, packageSrcDir, spec, true, violations);
        }
        return;
      }

      if (node.type === "ImportExpression") {
        const spec = stringLiteralValue(node.source);
        if (spec !== null) {
          checkPureImportSpecifier(rel, filePath, packageSrcDir, spec, false, violations);
        } else {
          violations.push(`${rel}: forbidden dynamic import() in pure package`);
        }
        return;
      }

      if (node.type === "VariableDeclarator") {
        checkDestructuredPattern(rel, node.id, node.init, handledExpressions, violations);
        return;
      }

      if (node.type === "AssignmentExpression" || node.type === "AssignmentPattern") {
        checkDestructuredPattern(rel, node.left, node.right, handledExpressions, violations);
        return;
      }

      if (node.type === "MetaProperty") {
        if (handledExpressions.has(node)) return;
        const meta = identifierName(node.meta);
        const prop = identifierName(node.property);
        if (meta === "import" && prop === "meta") {
          violations.push(`${rel}: forbidden import.meta access in pure package`);
          markSubtreeHandled(node, handledExpressions);
        }
        return;
      }

      if (node.type === "CallExpression") {
        const path = normalizedGlobalPath(node.callee);
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        if (path === null) return;
        const [first, second] = path;
        if (path.length === 1 && first === "require") {
          const spec = stringLiteralValue(args[0]);
          if (spec !== null) {
            checkPureImportSpecifier(rel, filePath, packageSrcDir, spec, false, violations);
          } else {
            violations.push(`${rel}: forbidden dynamic require() in pure package`);
          }
          markSubtreeHandled(node.callee, handledExpressions);
          return;
        }
        if (path.length === 1 && first === "fetch") {
          violations.push(`${rel}: forbidden fetch() call in pure package`);
          markSubtreeHandled(node.callee, handledExpressions);
          return;
        }
        if (
          (path.length === 1 && first === "parseFloat") ||
          (path.length === 2 && first === "Number" && second === "parseFloat")
        ) {
          violations.push(`${rel}: forbidden parseFloat() call in pure package`);
          markSubtreeHandled(node.callee, handledExpressions);
          return;
        }
        if (
          first === "Date" ||
          first === "Bun" ||
          first === "process" ||
          (path.length === 1 &&
            (first === "eval" ||
              first === "Function" ||
              first === "setTimeout" ||
              first === "setInterval" ||
              first === "setImmediate")) ||
          (path.length === 2 && first === "performance" && second === "now") ||
          (path.length === 2 && first === "Math" && second === "random") ||
          (first === "crypto" && second !== undefined && FORBIDDEN_CRYPTO_MEMBERS.has(second))
        ) {
          violations.push(`${rel}: forbidden ${path.join(".")}() call in pure package`);
          markSubtreeHandled(node.callee, handledExpressions);
        }
        return;
      }

      if (node.type === "NewExpression") {
        const path = normalizedGlobalPath(node.callee);
        if (path !== null && path.length === 1 && FORBIDDEN_CONSTRUCTORS.has(path[0] ?? "")) {
          const ctor = path[0];
          violations.push(
            ctor === "Date"
              ? `${rel}: forbidden new Date() clock access in pure package`
              : `${rel}: forbidden new ${ctor}() access in pure package`,
          );
          markSubtreeHandled(node.callee, handledExpressions);
        }
        return;
      }

      if (node.type === "MemberExpression") {
        if (handledExpressions.has(node)) return;
        const path = normalizedGlobalPath(node);
        if (path === null) return;
        const [first, second] = path;
        if (
          first === "process" ||
          first === "Bun" ||
          first === "Date" ||
          (path.length === 1 && first !== undefined && FORBIDDEN_VALUE_IDENTIFIERS.has(first)) ||
          (first === "Math" && second === "random") ||
          (first === "Number" && second === "parseFloat") ||
          (first === "performance" && second === "now") ||
          (first === "crypto" && second !== undefined && FORBIDDEN_CRYPTO_MEMBERS.has(second))
        ) {
          const label = second !== undefined ? `${first}.${second}` : first;
          violations.push(`${rel}: forbidden ${label} access in pure package`);
          markSubtreeHandled(node, handledExpressions);
        }
        return;
      }

      if (node.type === "Identifier") {
        if (handledExpressions.has(node)) return;
        const name = identifierName(node);
        if (
          name !== null &&
          FORBIDDEN_VALUE_IDENTIFIERS.has(name) &&
          isValueIdentifierReference(context)
        ) {
          violations.push(`${rel}: forbidden ${name} reference in pure package`);
        }
      }
    });
  }

  return violations;
}

const GLOBAL_TABLES = [
  "institutions",
  "provider_routes",
  "cost_basis_rules",
  "price_sources",
  "fx_rates",
  "currencies",
  "countries",
  "country_profiles",
  "account_kind_labels",
  "account_wrappers",
  "tax_rules",
  "credit_market_rules",
  "student_loan_plans",
  "import_presets",
  "category_mappings",
] as const;
const MERCHANT_TABLE = /^merchants(?:_[a-z0-9_]+)?$/;
const TABLES_WITH_SPACE_ROWS: ReadonlySet<string> = new Set([
  "categories",
  "merchant_aliases",
  "securities",
  "security_prices",
]);
const PLATFORM_SERVICE = /^apps\/api\/src\/services\/platform\//;
const JOB_BODY = /^apps\/api\/src\/services\/[^/]+\/jobs\//;
// Source: ADR 0005 D3.
const GLOBAL_TABLES_OF_JOBS: ReadonlySet<string> = new Set([
  "fx_rates",
  "institutions",
  "security_prices",
]);
const DRIZZLE_WRITES: ReadonlySet<string> = new Set(["insert", "update", "delete"]);
const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?|copy)\s+(?:only\s+)?(?:"?(?:public|private)"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?/gi;
const NAMES_A_SPACE = /\bspace_?id\b/i;
const NAMES_NO_SPACE =
  /\bspace_id\s+is\s+null\b|\bspace_?id\s*:\s*null\b|\bisNull\(\s*[\w.]*\bspaceId\s*\)/i;

const CLAUSES_THAT_SCOPE: ReadonlySet<string> = new Set(["where", "values", "select"]);
const SQL_LITERAL = /'(?:[^']|'')*'/g;
const SQL_BOUND_VALUE = /\$\{\s*\w+\s*\}/g;
const SQL_CLAUSE = /'(?:[^']|'')*'|\$\{[^}]*\}|[();]|\b(?:where|set|returning|on\s+conflict)\b/gi;

const sqlNameOf = (camelCase: string) =>
  camelCase.replace(/[A-Z]/g, (hump) => `_${hump.toLowerCase()}`);

type WriteStatement = {
  readonly inserts: boolean;
  readonly text: string;
  readonly scopeText: string;
};

function sqlWriteAt(source: string, start: number): WriteStatement {
  const picksRows = /^(?:update|delete)/i.test(source.slice(start));
  const kept: string[] = [];
  let depth = 0;
  let end = source.length;
  let keptFrom = picksRows ? null : start;
  let isPastRows = false;
  for (const token of source.slice(start).matchAll(SQL_CLAUSE)) {
    const at = start + token.index;
    const word = token[0].toLowerCase();
    if (word === "(") depth += 1;
    else if ((word === ")" || word === ";") && depth === 0) {
      end = at;
      break;
    } else if (word === ")") depth -= 1;
    if (depth > 0 || !/^[wsro]/.test(word)) continue;
    if (keptFrom !== null) kept.push(source.slice(keptFrom, at));
    isPastRows ||= word === "returning" || word.startsWith("on");
    keptFrom = word === "where" && !isPastRows ? at : null;
  }
  if (keptFrom !== null) kept.push(source.slice(keptFrom, end));
  const scopeText = kept.join(" ").replace(SQL_LITERAL, "''").replace(SQL_BOUND_VALUE, "?");
  return {
    inserts: /^(?:insert|merge|copy)/i.test(source.slice(start)),
    text: source.slice(start, end),
    scopeText,
  };
}

function globalWriteProblem(table: string, { text, scopeText }: WriteStatement): string | null {
  if (GLOBAL_TABLES.some((name) => name === table) || MERCHANT_TABLE.test(table)) {
    return `writes the global table ${table}`;
  }
  if (!TABLES_WITH_SPACE_ROWS.has(table)) return null;
  return NAMES_A_SPACE.test(scopeText) && !NAMES_NO_SPACE.test(text)
    ? null
    : `writes ${table} and names no Space`;
}

function sourceSlice(content: string, node: AstNode): string {
  return typeof node.start === "number" && typeof node.end === "number"
    ? content.slice(node.start, node.end)
    : "";
}

type TableNames = {
  readonly imports: ReadonlyMap<string, ImportBinding>;
  readonly parents: ReadonlyMap<AstNode, AstNode>;
  readonly locals: ReadonlyMap<AstNode, ReadonlyMap<string, unknown>>;
};

function collectTableNames(program: unknown): TableNames {
  const parents = new Map<AstNode, AstNode>();
  const locals = new Map<AstNode, Map<string, unknown>>();
  walkAst(program, (node, { parent }) => {
    if (parent !== null) parents.set(node, parent);
    if (node.type !== "VariableDeclarator" || parent === null) return;
    const name = identifierName(node.id);
    const above = parents.get(parent);
    const scope = above?.type === "ExportNamedDeclaration" ? parents.get(above) : above;
    if (name === null || scope === undefined) return;
    const inScope = locals.get(scope) ?? new Map<string, unknown>();
    locals.set(scope, inScope.set(name, node.init));
  });
  return { imports: collectImportBindings(program), parents, locals };
}

function resolveTable(
  node: unknown,
  from: AstNode,
  names: TableNames,
  seen: ReadonlySet<unknown> = new Set(),
): ResolvedCallee | null {
  const name = identifierName(node);
  if (name === null) return resolveCallee(node, names.imports);
  for (
    let scope: AstNode | undefined = from;
    scope !== undefined;
    scope = names.parents.get(scope)
  ) {
    const declared = names.locals.get(scope);
    if (declared === undefined || !declared.has(name)) continue;
    const init = declared.get(name);
    return seen.has(init) ? null : resolveTable(init, scope, names, new Set([...seen, init]));
  }
  return resolveCallee(node, names.imports);
}

function sqlTextOf(template: AstNode, content: string, names: TableNames): string {
  const { quasis, expressions } = template;
  if (!Array.isArray(quasis) || !Array.isArray(expressions)) return "";
  return quasis
    .map((quasi, index) => {
      const cooked = isNode(quasi) && isNode(quasi.value) ? quasi.value.cooked : "";
      const expression: unknown = expressions[index];
      if (!isNode(expression)) return String(cooked);
      const table = resolveTable(expression, template, names);
      const isImported = table !== null && table.source !== null;
      return `${String(cooked)}${isImported ? sqlNameOf(table.imported) : `\${${sourceSlice(content, expression)}}`}`;
    })
    .join("");
}

function applicationSources(repoRoot: string) {
  return ["apps", "packages"]
    .map((root) => join(repoRoot, root))
    .filter((root) => existsSync(root))
    .flatMap((root) =>
      readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "src")))
        .flatMap((entry) =>
          collectSourceFiles(join(root, entry.name, "src"), { includeTests: false }),
        ),
    );
}

function checkApplicationWrites(
  repoRoot: string,
  problemFor: (file: string, table: string, statement: WriteStatement) => string | null,
): string[] {
  const violations: string[] = [];
  for (const filePath of applicationSources(repoRoot)) {
    const file = relative(repoRoot, filePath).replaceAll("\\", "/");
    const content = readFileSync(filePath, "utf8");
    const parsed = parseModule(filePath, content);
    if (parsed.errors.length > 0) {
      violations.push(`${file}: cannot parse`);
      continue;
    }
    const names = collectTableNames(parsed.program);
    const report = (table: string, statement: WriteStatement) => {
      const problem = problemFor(file, table, statement);
      if (problem !== null) violations.push(`${file}: ${problem}`);
    };
    const reportSql = (text: string) => {
      for (const match of text.matchAll(SQL_WRITE)) {
        report((match[1] ?? "").toLowerCase(), sqlWriteAt(text, match.index));
      }
    };
    walkAst(parsed.program, (node) => {
      if (node.type === "TaggedTemplateExpression" && isNode(node.quasi)) {
        reportSql(sqlTextOf(node.quasi, content, names));
      }
      if (node.type !== "CallExpression" || !Array.isArray(node.arguments)) return;
      const callee = unwrapExpression(node.callee);
      if (!isNode(callee) || callee.type !== "MemberExpression") return;
      const method = propertyName(callee.property, callee.computed === true);
      const [argument]: unknown[] = node.arguments;
      const text = stringLiteralValue(argument);
      if (text !== null && (method === "raw" || method === "unsafe" || method === "execute")) {
        reportSql(text);
      }
      if (method === null || !DRIZZLE_WRITES.has(method)) return;
      const table = resolveTable(argument, node, names);
      if (table === null || table.source === null) return;
      const scopeTexts: string[] = [];
      let chain = node;
      let clause: string | null = null;
      for (
        let above = names.parents.get(chain);
        above !== undefined;
        above = names.parents.get(chain)
      ) {
        if (above.type === "MemberExpression" && above.object === chain) {
          clause = propertyName(above.property, above.computed === true);
        } else if (above.type === "CallExpression" && above.callee === chain) {
          if (clause !== null && CLAUSES_THAT_SCOPE.has(clause) && Array.isArray(above.arguments)) {
            scopeTexts.push(
              ...above.arguments.filter(isNode).map((arg) => sourceSlice(content, arg)),
            );
          }
        } else break;
        chain = above;
      }
      report(sqlNameOf(table.imported), {
        inserts: method === "insert",
        text: sourceSlice(content, chain),
        scopeText: scopeTexts.join(" "),
      });
    });
  }
  return violations.sort();
}

export function checkGlobalsWrittenByPlatformOrJobs(repoRoot: string): string[] {
  return checkApplicationWrites(repoRoot, (file, table, statement) => {
    if (JOB_BODY.test(file) ? GLOBAL_TABLES_OF_JOBS.has(table) : PLATFORM_SERVICE.test(file))
      return null;
    return globalWriteProblem(table, statement);
  });
}

function callbackWriters(repoRoot: string): string[] {
  return checkApplicationWrites(repoRoot, (_file, table, { inserts }) =>
    inserts && (table === "provider_webhooks" || table === "provider_webhooks_in_private")
      ? "inserts into provider_webhooks"
      : null,
  );
}

function callbackSqlWriters(root: string): string[] {
  const writers: string[] = [];
  const insert =
    /\b(?:insert\s+into|merge\s+into|copy)\s+(?:only\s+)?(?:"?private"?\s*\.\s*)?"?provider_webhooks\b/i;
  for (const path of new Bun.Glob("**/*.sql").scanSync({ cwd: root })) {
    if (path.startsWith("tests/")) continue;
    if (insert.test(readFileSync(join(root, path), "utf8"))) writers.push(path);
  }
  return writers.sort();
}

export type ServiceContext =
  | "Access"
  | "Connections"
  | "Enrichment"
  | "Inbox & Documents"
  | "Insights"
  | "Ledger"
  | "Notifications & Audit"
  | "Recurring & Calendar"
  | "Platform";

const SERVICE_DIRECTORY_CONTEXTS: ReadonlyMap<string, ServiceContext> = new Map([
  ["access", "Access"],
  ["connections", "Connections"],
  ["enrichment", "Enrichment"],
  ["fx", "Ledger"],
  ["inbox", "Inbox & Documents"],
  ["insights", "Insights"],
  ["ledger", "Ledger"],
  ["notifications", "Notifications & Audit"],
  ["platform", "Platform"],
  ["recurring", "Recurring & Calendar"],
]);

type DatabaseOwner = ServiceContext | "shared";
const TABLE_OWNERS: ReadonlyMap<string, DatabaseOwner> = new Map([
  ["users", "Access"],
  ["spaces", "Access"],
  ["apiKeysInPrivate", "Access"],
  ["inboxAddressReservationsInPrivate", "Access"],
  ["oauthClientsInPrivate", "Access"],
  ["oauthCodesInPrivate", "Access"],
  ["oauthTokensInPrivate", "Access"],
  ["providerCredentialsInPrivate", "Connections"],
  ["providerWebhooksInPrivate", "Connections"],
  ["saltedgeCustomersInPrivate", "Connections"],
  ["rules", "Enrichment"],
  ["ruleRuns", "Enrichment"],
  ["categories", "Enrichment"],
  ["categoryMappings", "Enrichment"],
  ["merchantAliases", "Enrichment"],
  ["merchantSubmissions", "Enrichment"],
  ["spaceMerchantOverrides", "Enrichment"],
  ["billOccurrences", "Recurring & Calendar"],
  ["recurringSeries", "Recurring & Calendar"],
  ["recurringEvents", "Recurring & Calendar"],
  ["recurringRejections", "Recurring & Calendar"],
  ["inboxBlocklist", "Inbox & Documents"],
  ["inboxItems", "Inbox & Documents"],
  ["matchSuggestions", "Inbox & Documents"],
  ["accountBalancesDaily", "Ledger"],
  ["accountIdentifiersInPrivate", "Ledger"],
  ["accounts", "Ledger"],
  ["attachments", "Ledger"],
  ["baseCurrencyRuns", "Ledger"],
  ["exports", "Ledger"],
  ["fxRates", "Ledger"],
  ["rollupsMonthly", "Insights"],
  ["importBatches", "Ledger"],
  ["importPresets", "Ledger"],
  ["rejectedTransfers", "Ledger"],
  ["tags", "Ledger"],
  ["transactionSplits", "Ledger"],
  ["transactionTags", "Ledger"],
  ["transactions", "Ledger"],
  ["transfers", "Ledger"],
  ["transferSuggestions", "Ledger"],
  ["duplicateCandidates", "Ledger"],
  ["reconciliations", "Ledger"],
  ["valuations", "Ledger"],
  ["wallets", "Ledger"],
  ["activities", "Notifications & Audit"],
  ["activityUndoReceipts", "Notifications & Audit"],
  ["notificationSettings", "Notifications & Audit"],
  ["notificationDeliveries", "Notifications & Audit"],
  ["accountKindLabels", "Platform"],
  ["accountWrappers", "Platform"],
  ["countries", "Platform"],
  ["countryProfiles", "Platform"],
  ["merchants", "Platform"],
  ["platformAdminInPrivate", "Platform"],
  ["platformAuditInPrivate", "Platform"],
  ["platformSettingsInPrivate", "Platform"],
  ["taxRules", "Platform"],
  ["currencies", "shared"],
]);

const QUERY_OWNERS: ReadonlyMap<string, DatabaseOwner> = new Map([
  ["queries/db", "shared"],
  ["queries/activity-undo", "Notifications & Audit"],
  ["queries/space-notification-settings", "Notifications & Audit"],
  ["queries/accounts", "Ledger"],
  ["queries/attachments", "Ledger"],
  ["queries/inbox", "Inbox & Documents"],
  ["queries/recurring", "Recurring & Calendar"],
  ["queries/balances", "Ledger"],
  ["queries/base_currency_runs", "Ledger"],
  ["queries/base_currency_snapshots", "Ledger"],
  ["queries/events", "Ledger"],
  ["queries/exports", "Ledger"],
  ["queries/fx_rates", "Ledger"],
  ["queries/fx_snapshots", "Ledger"],
  ["queries/import-batches", "Ledger"],
  ["queries/imports", "Ledger"],
  ["queries/rollups", "Insights"],
  ["queries/report-rows", "Ledger"],
  ["queries/rules", "Enrichment"],
  ["queries/job-status", "Ledger"],
  ["queries/space_base_currency", "Ledger"],
  ["queries/splits", "Ledger"],
  ["queries/tags", "Ledger"],
  ["queries/transactions", "Ledger"],
  ["queries/transfers", "Ledger"],
  ["queries/duplicates", "Ledger"],
  ["queries/reconciliations", "Ledger"],
  ["queries/valuations", "Ledger"],
  ["queries/wallets", "Ledger"],
]);

const DB_SRC_DIR = dirname(SCHEMA_DIR);
const SHARED_MODULES = new Set(["client", "retry", "types", "vocabularies"]);
const sourceStem = (path: string) => path.replace(/\.(?:[mc]?[jt]s|[jt]sx)$/, "");

function databaseInventory(root: string) {
  const unmapped: string[] = [];
  const tables = new Map<string, string[]>();
  const queries = new Set<string>();
  const shared = new Set<string>();
  for (const path of collectSourceFiles(root, { includeTests: false })) {
    const module = sourceStem(relative(root, path));
    const leaf = module.replace(/\/index$/, "");
    if (module.startsWith("test/") || module === "supabase-ca") continue;
    const parsed = parseModule(path, readFileSync(path, "utf8"));
    if (parsed.errors.length > 0) throw new Error(`${path}: failed to parse database module`);
    const exports = parsed.module.staticExports.flatMap((declaration) => declaration.entries);
    if (module.startsWith("queries/")) {
      queries.add(module);
      const owner = QUERY_OWNERS.get(module);
      if (!owner) unmapped.push(module);
      if (owner !== "shared") continue;
      for (const entry of exports) {
        if (!entry.isType || entry.exportName.name !== "Db") {
          unmapped.push(`${module}: ${entry.exportName.name ?? "*"}`);
        }
      }
    } else if (module === "index" || module === "schema/index") {
      for (const entry of exports) {
        const source = entry.moduleRequest?.value.replace(/^\.\//, "");
        if (
          source &&
          entry.importName.kind === "AllButDefault" &&
          (module === "schema/index"
            ? !source.includes("/")
            : source === "schema" || SHARED_MODULES.has(source))
        )
          continue;
        unmapped.push(`${module}: ${entry.exportName.name ?? "*"}`);
      }
    } else if (module.startsWith("schema/")) {
      const names: string[] = [];
      for (const entry of exports) {
        const name = entry.exportName.name ?? "*";
        if (module === "schema/private" && name === "privateSchema") continue;
        if (!TABLE_OWNERS.has(name)) unmapped.push(`${module}: ${name}`);
        names.push(name);
      }
      tables.set(module, names);
    } else if (SHARED_MODULES.has(leaf)) {
      for (const entry of exports) {
        if (entry.exportName.name) shared.add(entry.exportName.name);
      }
    } else if (!module.startsWith("types/")) {
      unmapped.push(module);
    }
  }
  return { tables, queries, shared, unmapped };
}

const DATABASE = databaseInventory(DB_SRC_DIR);

function databasePath(path: string): string | null {
  const fromPackage = relative(dirname(DB_SRC_DIR), path);
  if (fromPackage !== ".." && !fromPackage.startsWith("../")) return fromPackage;
  const packagePath = `/node_modules/${dbPackage.name}`;
  const installed = path.lastIndexOf(`${packagePath}/`);
  if (installed >= 0) return path.slice(installed + packagePath.length + 1);
  return path.endsWith(packagePath) ? "" : null;
}

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function resolvedDatabasePath(path: string): string | null {
  const exists = existsSync(path);
  if (exists) {
    const resolved = databasePath(realpathSync(path));
    if (resolved !== null) return resolved;
  }
  const stem = exists ? path : sourceStem(path);
  for (const base of [stem, join(stem, "index")]) {
    for (const extension of SOURCE_EXTENSIONS) {
      const candidate = base + extension;
      if (!existsSync(candidate)) continue;
      const resolved = databasePath(realpathSync(candidate));
      if (resolved !== null) return resolved;
    }
  }
  let parent = dirname(path);
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  const physicalPath = resolve(realpathSync(parent), relative(parent, path));
  return databasePath(physicalPath) ?? databasePath(path);
}

function databaseModule(
  file: string,
  rawSpecifier: string,
  servicesDir = SERVICES_DIR,
): string | null {
  const specifier = rawSpecifier.replace(/[?#].*$/, "");
  let path: string | null;
  if (specifier === dbPackage.name) return "";
  if (specifier.startsWith(`${dbPackage.name}/`)) {
    path = specifier.slice(dbPackage.name.length + 1);
  } else if (/^file:/i.test(specifier)) {
    path = resolvedDatabasePath(fileURLToPath(specifier));
  } else if (specifier.startsWith(".") || isAbsolute(specifier)) {
    path = resolvedDatabasePath(resolve(servicesDir, dirname(file), specifier));
    if (path === null && servicesDir !== SERVICES_DIR)
      path = databasePath(resolve(SERVICES_DIR, dirname(file), specifier));
  } else return null;
  if (path === null) return null;
  return sourceStem(join(path || "index"))
    .replace(/^src(?:\/|$)/, "")
    .replace(/(?:^|\/)index$/, "");
}

const LEXICAL_SCOPES = new Set([
  "BlockStatement",
  "CatchClause",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "SwitchStatement",
]);

const FUNCTION_DECLARATION_PARENTS = new Set([
  "Program",
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
  "BlockStatement",
  "StaticBlock",
]);

type ServiceBinding = {
  readonly kind: "local" | "parameter" | "ambient" | "type" | "program-var" | "conditional-fn";
  readonly exported?: boolean;
};

function declarationBinding(node: AstNode, parent: AstNode): ServiceBinding {
  if (node.declare === true) return { kind: "ambient" };
  if (node.importKind === "type") return { kind: "type" };
  if (
    node.type === "FunctionDeclaration" &&
    (typeof parent.type !== "string" || !FUNCTION_DECLARATION_PARENTS.has(parent.type))
  )
    return { kind: "conditional-fn" };
  return { kind: "local" };
}

function collectServiceBindings(program: unknown) {
  const parents = new Map<AstNode, AstNode>();
  const references = new Map<string, AstNode[]>();
  const bindings = new Map<AstNode, Map<string, ServiceBinding>>();

  function declarationScope(node: AstNode, hoist = false) {
    for (let at = parents.get(node); at; at = parents.get(at)) {
      if (at.type === "Program" || at.type === "StaticBlock" || at.type === "TSModuleBlock")
        return at;
      if (Array.isArray(at.params)) {
        // A body var cannot shadow an outer name in the signature or parameter initialisers.
        if (hoist && isNode(at.body)) return at.body;
        return at;
      }
      if (!hoist && typeof at.type === "string" && LEXICAL_SCOPES.has(at.type)) return at;
    }
  }

  function bind(
    scope: AstNode | undefined,
    pattern: unknown,
    binding: ServiceBinding = { kind: "local" },
  ) {
    if (!scope || !isNode(pattern)) return;
    if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties)) {
      for (const prop of pattern.properties) {
        if (isNode(prop))
          bind(scope, prop.type === "Property" ? prop.value : prop.argument, binding);
      }
    } else if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements)) {
      for (const element of pattern.elements) bind(scope, element, binding);
    } else if (pattern.type === "AssignmentPattern") bind(scope, pattern.left, binding);
    else if (pattern.type === "RestElement") bind(scope, pattern.argument, binding);
    else if (pattern.type === "TSParameterProperty") bind(scope, pattern.parameter, binding);
    else if (typeof pattern.name === "string") {
      const names = bindings.get(scope) ?? new Map<string, ServiceBinding>();
      if (!names.get(pattern.name)?.exported) names.set(pattern.name, binding);
      bindings.set(scope, names);
    }
  }

  walkAst(program, (node, context) => {
    const { parent, parentKey } = context;
    if (!parent) return;
    parents.set(node, parent);
    if (node.type === "VariableDeclarator") {
      const hoist = parent.kind === "var";
      const scope = declarationScope(node, hoist);
      bind(scope, node.id, {
        kind:
          parent.declare === true
            ? "ambient"
            : hoist && scope?.type === "Program"
              ? "program-var"
              : "local",
        exported: parents.get(parent)?.type === "ExportNamedDeclaration",
      });
    }
    if (node.type === "CatchClause") bind(node, node.param);
    if (Array.isArray(node.params))
      for (const param of node.params) bind(node, param, { kind: "parameter" });
    if (node.type === "ClassExpression" || node.type === "FunctionExpression") bind(node, node.id);
    if (
      node.type === "ClassDeclaration" ||
      node.type === "FunctionDeclaration" ||
      node.type === "TSImportEqualsDeclaration"
    )
      bind(declarationScope(node), node.id, declarationBinding(node, parent));
    if (parent.type === "ImportDeclaration")
      bind(declarationScope(node), node.local, {
        kind: parent.importKind === "type" || node.importKind === "type" ? "type" : "local",
      });

    if (node.type !== "Identifier" || typeof node.name !== "string") return;
    if (parent.type === "AssignmentExpression" && parent.operator === "=" && parentKey === "left")
      return;
    if (
      isValueIdentifierReference(context) ||
      (parent.type === "TSQualifiedName" && parentKey === "left") ||
      (parent.type === "TSTypeQuery" && parentKey === "exprName") ||
      (parent.type === "ExportSpecifier" && parentKey === "local")
    ) {
      const uses = references.get(node.name) ?? [];
      uses.push(node);
      references.set(node.name, uses);
    }
  });

  function scopeOf(node: AstNode, name: string) {
    let child = node;
    for (let at = parents.get(node); at; at = parents.get(at)) {
      const discriminant = at.type === "SwitchStatement" && at.discriminant === child;
      const kind = bindings.get(at)?.get(name)?.kind;
      const outsideParameters = kind === "parameter" && at.typeParameters === child;
      if (kind && !discriminant && !outsideParameters) return at;
      child = at;
    }
  }

  function isUnshadowed(node: AstNode, name: string) {
    const scope = scopeOf(node, name);
    const kind = scope && bindings.get(scope)?.get(name)?.kind;
    return kind !== "local" && kind !== "parameter";
  }

  return { parents, references, bindings, scopeOf, isUnshadowed };
}

type ServiceBindings = ReturnType<typeof collectServiceBindings>;

function namespaceMembers(index: ServiceBindings, origin: AstNode): (string | null)[] {
  const { parents, references, bindings, scopeOf } = index;
  const seen = new Set<AstNode>();
  function follow(binding: AstNode): (string | null)[] {
    if (seen.has(binding)) return [];
    seen.add(binding);
    if (binding.type === "ObjectPattern" && Array.isArray(binding.properties)) {
      return binding.properties.map((prop) =>
        isNode(prop) ? propertyName(prop.key, prop.computed === true) : null,
      );
    }
    const name = identifierName(binding);
    if (name === null) return [null];
    const scope = scopeOf(binding, name);
    if (!scope) return [null];
    const declaration = bindings.get(scope)?.get(name);
    if (declaration?.exported || declaration?.kind === "ambient") return [null];
    return (references.get(name) ?? []).flatMap((use) =>
      scopeOf(use, name) === scope ? inspect(use) : [],
    );
  }

  function inspect(node: AstNode, assignment = false): (string | null)[] {
    const parent = parents.get(node);
    if (!parent) return [null];
    if (parent.type === "AwaitExpression" || unwrapExpression(parent) !== parent)
      return inspect(parent, assignment);
    if (assignment && parent.type === "ExpressionStatement") return [];
    if (parent.type === "SequenceExpression" && Array.isArray(parent.expressions))
      return parent.expressions.at(-1) === node ? inspect(parent, assignment) : [];
    if (parent.type === "MemberExpression" && parent.object === node) {
      const key = propertyName(parent.property, parent.computed === true);
      if (key === "then" && node.type === "ImportExpression") {
        const call = parents.get(parent);
        const callback =
          call?.type === "CallExpression" && Array.isArray(call.arguments)
            ? call.arguments[0]
            : null;
        const parameter =
          isNode(callback) && Array.isArray(callback.params) ? callback.params[0] : null;
        return isNode(parameter) ? follow(parameter) : [null];
      }
      return [key];
    }
    if (parent.type === "TSQualifiedName" && parent.left === node)
      return [identifierName(parent.right)];
    if (parent.type === "TSImportEqualsDeclaration" && isNode(parent.id)) return follow(parent.id);
    if (parent.type === "VariableDeclarator" && parent.init === node && isNode(parent.id))
      return follow(parent.id);
    if (parent.type === "AssignmentExpression" && parent.right === node && isNode(parent.left))
      return [...follow(parent.left), ...inspect(parent, true)];
    return [null];
  }

  if (origin.type === "ImportNamespaceSpecifier" && isNode(origin.local))
    return follow(origin.local);
  return inspect(origin);
}

function importedMembers(index: ServiceBindings, node: AstNode): (string | null)[] {
  if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration") {
    if (!Array.isArray(node.specifiers)) return [null];
    return node.specifiers
      .filter(isNode)
      .flatMap((spec) =>
        spec.type === "ImportNamespaceSpecifier"
          ? namespaceMembers(index, spec)
          : spec.type === "ImportDefaultSpecifier"
            ? ["default"]
            : [propertyName(spec.imported ?? spec.local, false)],
      );
  }
  if (node.type === "TSImportType") {
    let name = node.qualifier;
    while (isNode(name) && name.type === "TSQualifiedName") name = name.left;
    return [identifierName(name)];
  }
  if (node.type === "ExportAllDeclaration") return [null];
  return namespaceMembers(index, node);
}

interface DatabaseTarget {
  readonly name: string | null;
  readonly owner: DatabaseOwner | undefined;
}

function databaseTargets(index: ServiceBindings, node: AstNode, module: string): DatabaseTarget[] {
  if (module.startsWith("queries/")) return [{ name: module, owner: QUERY_OWNERS.get(module) }];
  if (SHARED_MODULES.has(module) || module === "supabase-ca" || module.startsWith("types/"))
    return [];
  const leaf = DATABASE.tables.get(module);
  if (module !== "" && module !== "schema" && !leaf) return [{ name: module, owner: undefined }];
  const members = importedMembers(index, node);
  const names = leaf && (members.length === 0 || members.includes(null)) ? leaf : members;
  return names.flatMap((name) => {
    if (name && !TABLE_OWNERS.has(name) && module === "" && DATABASE.shared.has(name)) return [];
    return [{ name, owner: name === null ? undefined : TABLE_OWNERS.get(name) }];
  });
}

// Source: ADR 0005 D1, the job dispatcher.
const SERVICE_DIRECTORIES_OUTSIDE_CONTEXTS: ReadonlySet<string> = new Set(["jobs"]);
const SERVICE_CONTRACT_MODULES: ReadonlySet<string> = new Set(["read-contracts", "events"]);
// Source: DS-284.
const EMISSION_HUB = "emission";

export type ServiceImport = {
  readonly file: string;
  readonly specifier: string | null;
  readonly fromDirectory: string;
  readonly database?: DatabaseTarget;
  readonly target: { readonly directory: string; readonly module: string } | null;
};

export type ServiceImportVerdict =
  | { readonly kind: "admitted"; readonly crossing: string | null }
  | { readonly kind: "breach"; readonly message: string };

function isImportMeta(node: unknown): boolean {
  const object = unwrapExpression(node);
  return (
    isNode(object) && object.type === "MetaProperty" && identifierName(object.meta) === "import"
  );
}

function loaderContainer(node: AstNode, index: ServiceBindings) {
  if (node.type === "MetaProperty" && isImportMeta(node)) return "meta";
  if (node.type !== "Identifier" && node.type !== "MemberExpression") return null;
  if (node.type === "Identifier" && node.name === "arguments") {
    if (!index.isUnshadowed(node, "arguments")) return null;
    for (let at = index.parents.get(node); at; at = index.parents.get(at)) {
      if (at.type === "FunctionDeclaration" || at.type === "FunctionExpression") return null;
    }
    return "arguments";
  }
  if (node.type === "Identifier" && (node.name === "module" || node.name === "require"))
    return index.isUnshadowed(node, node.name) ? node.name : null;
  const path = rawMemberPath(node);
  const root = path?.[0];
  const name = path?.pop();
  if (!root || !name || !path?.every((key) => GLOBAL_CONTAINERS.has(key))) return null;
  if (name !== "process" && !GLOBAL_CONTAINERS.has(name)) return null;
  if (!index.isUnshadowed(node, root)) return null;
  return name === "process" ? "process" : "global";
}

function isDirectRequire(node: AstNode, index: ServiceBindings): boolean {
  if (node.type === "Identifier") return loaderContainer(node, index) === "require";
  if (
    node.type !== "MemberExpression" ||
    propertyName(node.property, node.computed === true) !== "require"
  )
    return false;
  const object = unwrapExpression(node.object);
  return (
    isImportMeta(object) ||
    (node.computed !== true && isNode(object) && loaderContainer(object, index) === "module")
  );
}

function markDirectLoaderRead(
  node: AstNode,
  context: WalkContext,
  direct: Set<AstNode>,
  index: ServiceBindings,
) {
  const member = node.type === "MemberExpression";
  const assignment =
    node.type === "AssignmentExpression" && context.parent?.type === "ExpressionStatement";
  const pattern = node.type === "VariableDeclarator" ? node.id : assignment ? node.left : null;
  if (!member && (!isNode(pattern) || pattern.type !== "ObjectPattern")) return;
  const source = unwrapExpression(member ? node.object : (node.init ?? node.right));
  if (!isNode(source)) return;
  const container = loaderContainer(source, index);
  if (!container || container === "require" || container === "arguments") return;
  if (container === "module" && !direct.has(node)) return;
  const safeKey = (key: string | null) => {
    if (key === null || key === "require") return false;
    if (container === "meta") return true;
    if (!member && container === "global" && (key === "process" || GLOBAL_CONTAINERS.has(key)))
      return false;
    return key !== "getBuiltinModule";
  };
  const safe = member
    ? direct.has(node) || safeKey(propertyName(node.property, node.computed === true))
    : isNode(pattern) &&
      Array.isArray(pattern.properties) &&
      pattern.properties.every(
        (prop) => isNode(prop) && safeKey(propertyName(prop.key, prop.computed === true)),
      );
  if (safe) direct.add(source);
}

function exposesLoader(node: AstNode, specifier: string | null): boolean {
  const processModule = specifier === "node:process" || specifier === "process";
  if (!processModule && specifier !== "node:module" && specifier !== "module") return false;
  if (!Array.isArray(node.specifiers)) return true;
  return node.specifiers.some((spec) => {
    if (!isNode(spec)) return true;
    const name = propertyName(spec.imported ?? spec.local, false);
    return (
      spec.type === "ImportNamespaceSpecifier" ||
      spec.type === "ImportDefaultSpecifier" ||
      (processModule
        ? name === "getBuiltinModule"
        : name === "createRequire" || name === "Module") ||
      name === "default"
    );
  });
}

function moduleSpecifierNode(
  node: AstNode,
  context: WalkContext,
  direct: Set<AstNode>,
  index: ServiceBindings,
): unknown {
  markDirectLoaderRead(node, context, direct, index);
  if (!direct.has(node) && (node.type !== "Identifier" || isValueIdentifierReference(context))) {
    if (loaderContainer(node, index)) return null;
  }
  switch (node.type) {
    case "ImportDeclaration":
    case "ExportNamedDeclaration":
    case "ExportAllDeclaration":
      return node.source ?? undefined;
    case "TSImportType":
    case "ImportExpression":
      return node.source;
    case "TSExternalModuleReference":
      return node.expression;
    case "CallExpression": {
      const callee = unwrapExpression(node.callee);
      if (!isNode(callee) || !isDirectRequire(callee, index)) return undefined;
      direct.add(callee);
      return Array.isArray(node.arguments) ? (node.arguments[0] ?? null) : null;
    }
    default:
      return undefined;
  }
}

function serviceTarget(
  servicesDir: string,
  filePath: string,
  specifier: string,
): ServiceImport["target"] {
  const path = specifier.startsWith(".")
    ? relative(servicesDir, resolve(dirname(filePath), specifier))
    : (/(?:^|\/)services\/(.+)$/.exec(specifier)?.[1] ?? "..");
  if (path === "" || path.startsWith("..")) return null;
  const [directory = "", ...rest] = sourceStem(path).split("/");
  return { directory, module: rest.join("/") };
}

export function collectServiceImports(servicesDir: string): ServiceImport[] {
  const imports: ServiceImport[] = [];
  for (const filePath of collectSourceFiles(servicesDir, { includeTests: false })) {
    const file = relative(servicesDir, filePath);
    const [fromDirectory = ""] = file.split("/");
    const parsed = parseModule(filePath, readFileSync(filePath, "utf8"));
    if (parsed.errors.length > 0) throw new Error(`${file}: failed to parse service file`);
    const program = parsed.program;
    const index = collectServiceBindings(program);
    const direct = new Set<AstNode>();
    walkAst(program, (node, context) => {
      const source = moduleSpecifierNode(node, context, direct, index);
      if (source === undefined) return;
      const literal = stringLiteralValue(source);
      const specifier = exposesLoader(node, literal) ? null : literal;
      const target = specifier === null ? null : serviceTarget(servicesDir, filePath, specifier);
      const edge = { file, specifier, fromDirectory, target };
      const module = specifier === null ? null : databaseModule(file, specifier, servicesDir);
      if (module === null || file === `${EMISSION_HUB}.ts`) {
        imports.push(edge);
        return;
      }
      for (const database of databaseTargets(index, node, module)) {
        imports.push({ ...edge, database });
      }
    });
  }
  return imports;
}

export function judgeServiceImport(edge: ServiceImport): ServiceImportVerdict {
  const { file, specifier, fromDirectory, target } = edge;
  const admitted: ServiceImportVerdict = { kind: "admitted", crossing: null };
  if (edge.database?.name?.startsWith("test/")) {
    return file.split("/").includes("__tests__")
      ? admitted
      : { kind: "breach", message: `${file}: ${edge.database.name} is only for test fixtures` };
  }
  if (specifier === null) {
    return { kind: "breach", message: `${file}: a computed import path hides its context` };
  }
  if (SERVICE_DIRECTORIES_OUTSIDE_CONTEXTS.has(fromDirectory)) return admitted;
  if (file === `${EMISSION_HUB}.ts`) {
    return specifier.startsWith(".") &&
      target?.module === "events" &&
      SERVICE_DIRECTORY_CONTEXTS.has(target.directory)
      ? { kind: "admitted", crossing: `${file} -> ${target.directory}/events` }
      : {
          kind: "breach",
          message: `${file}: "${specifier}" is not the events.ts of a mapped context`,
        };
  }
  const from = SERVICE_DIRECTORY_CONTEXTS.get(fromDirectory);
  if (edge.database) {
    const { name, owner } = edge.database;
    if (!from)
      return { kind: "breach", message: `${file}: services/${fromDirectory} names no context` };
    if (!name) return { kind: "breach", message: `${file}: ${specifier} hides a database export` };
    if (!owner) return { kind: "breach", message: `${file}: ${name} has no database owner` };
    if (owner === "shared" || owner === from) return admitted;
    return { kind: "breach", message: `${file}: ${from} imports ${name} of ${owner}` };
  }
  if (target === null && specifier.startsWith("@sumdoor/api/")) {
    return {
      kind: "breach",
      message: `${file}: "${specifier}" hides its context behind a package export`,
    };
  }
  if (
    target === null ||
    target.directory === fromDirectory ||
    SERVICE_DIRECTORIES_OUTSIDE_CONTEXTS.has(target.directory)
  ) {
    return admitted;
  }
  if (from !== undefined && target.directory === EMISSION_HUB && target.module === "") {
    return { kind: "admitted", crossing: `${file} -> ${EMISSION_HUB}` };
  }
  const to = SERVICE_DIRECTORY_CONTEXTS.get(target.directory);
  if (from === undefined || to === undefined) {
    const unmapped = from === undefined ? fromDirectory : target.directory;
    return { kind: "breach", message: `${file}: services/${unmapped} names no context` };
  }
  if (from === to) return admitted;
  if (
    SERVICE_CONTRACT_MODULES.has(target.module) ||
    (to === "Access" && target.module === "write-contracts")
  ) {
    return { kind: "admitted", crossing: `${file} -> ${target.directory}/${target.module}` };
  }
  return {
    kind: "breach",
    message: `${file}: ${from} imports "${specifier}" of ${to}, not its read-contracts.ts or events.ts`,
  };
}

function crossContextReport(servicesDir: string): {
  readonly crossings: readonly string[];
  readonly breaches: readonly string[];
} {
  const verdicts = collectServiceImports(servicesDir).map(judgeServiceImport);
  return {
    crossings: verdicts.flatMap((v) =>
      v.kind === "admitted" && v.crossing !== null ? [v.crossing] : [],
    ),
    breaches: verdicts.flatMap((v) => (v.kind === "breach" ? [v.message] : [])),
  };
}

describe("boundary rules (docs/product/domain/context-map.md §5)", () => {
  test("[control:B07-S4-BOUNDARY-MONEY] money-through-minor-units is green on packages/db/src/schema and reds on planted breaches", () => {
    expect(checkMoneyThroughMinorUnits(SCHEMA_DIR)).toEqual([]);

    const plantedBigint = plantFiles("sumdoor-boundary-money-bigint-", {
      "bad.ts": `import { bigint, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", { amountMinor: bigint("amount_minor", { mode: "number" }).notNull() });`,
    });
    expect(checkMoneyThroughMinorUnits(plantedBigint)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
    ]);

    const decimalOpts = ["precision: 10", "scale: 2"].join(", ");
    const plantedNumeric = plantFiles("sumdoor-boundary-money-numeric-", {
      "bad.ts": `import { numeric, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", { amount: numeric("amount", { ${decimalOpts} }).notNull() });`,
    });
    expect(checkMoneyThroughMinorUnits(plantedNumeric)).toEqual([
      'bad.ts: forbidden numeric(10,2) money column "amount"',
    ]);

    const plantedFloat = plantFiles("sumdoor-boundary-money-float-", {
      "bad.ts": `export const x = parseFloat("1.23");
export const y = Number("4.56");
export const z = new Number("7.89");`,
    });
    expect(checkMoneyThroughMinorUnits(plantedFloat)).toEqual([
      "bad.ts: forbidden parseFloat() call in schema file",
      "bad.ts: forbidden Number() conversion in schema file",
      "bad.ts: forbidden new Number() conversion in schema file",
    ]);

    const plantedSpoofedMinorUnits = plantFiles("sumdoor-boundary-money-spoof-", {
      "bad.ts": `import { bigint as minorUnits, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", { amountMinor: minorUnits("amount_minor", { mode: "number" }).notNull() });`,
    });
    expect(checkMoneyThroughMinorUnits(plantedSpoofedMinorUnits)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits() from "../types", got bigint() from "drizzle-orm/pg-core"',
    ]);

    const plantedAliasedBuilders = plantFiles("sumdoor-boundary-money-alias-", {
      "bad.ts": `import { bigint as rawBigint, numeric as dec, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", {
  amountMinor: rawBigint("amount_minor", { mode: "number" }).notNull(),
  legacy: dec("legacy", { ${decimalOpts} }).notNull(),
});`,
    });
    expect(checkMoneyThroughMinorUnits(plantedAliasedBuilders)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got rawBigint()',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
    ]);

    const plantedCustomBuilder = plantFiles("sumdoor-boundary-money-custom-", {
      "bad.ts": `import { customType, pgTable } from "drizzle-orm/pg-core";
const badMoney = customType<{ data: number }>({ dataType: () => "bigint" });
export const bad = pgTable("bad", { amountMinor: badMoney("amount_minor").notNull() });`,
    });
    expect(checkMoneyThroughMinorUnits(plantedCustomBuilder)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got badMoney()',
    ]);

    const plantedPrivateSchema = plantFiles("sumdoor-boundary-money-private-schema-", {
      "private.ts": `import { bigint, pgSchema } from "drizzle-orm/pg-core";
const privateSchema = pgSchema("private");
export const accountIdentifiersInPrivate = privateSchema.table("account_identifiers", {
  amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
});`,
    });
    expect(checkMoneyThroughMinorUnits(plantedPrivateSchema)).toEqual([
      'private.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
    ]);

    const plantedOneArg = plantFiles("sumdoor-boundary-money-one-arg-", {
      "bad.ts": `import { bigint, numeric, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", {
  amount_minor: bigint({ mode: "number" }).notNull(),
  legacy: numeric({ ${decimalOpts} }).notNull(),
});`,
    });
    expect(checkMoneyThroughMinorUnits(plantedOneArg)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
    ]);

    const plantedParens = plantFiles("sumdoor-boundary-money-parens-", {
      "bad.ts": `import { bigint, numeric, pgTable } from "drizzle-orm/pg-core";
export const bad = pgTable("bad", {
  amountMinor: (bigint)("amount_minor", { mode: "number" }).notNull(),
  legacy: numeric("legacy", ({ ${decimalOpts} })).notNull(),
});
export const x = (parseFloat)("1.23");
export const y = (Number)("4.56");`,
    });
    expect(checkMoneyThroughMinorUnits(plantedParens)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
      "bad.ts: forbidden parseFloat() call in schema file",
      "bad.ts: forbidden Number() conversion in schema file",
    ]);

    const decimalLiteral = ["decimal(10", "2)"].join(", ");
    const plantedIndexLiteral = plantFiles("sumdoor-boundary-money-index-", {
      "index.ts": `export const sqlType = "${decimalLiteral}";`,
    });
    expect(checkMoneyThroughMinorUnits(plantedIndexLiteral)).toEqual([
      "index.ts: forbidden numeric(10,2) literal in schema file",
    ]);

    const plantedTsWrappers = plantFiles("sumdoor-boundary-money-ts-wrappers-", {
      "bad.ts": `import { bigint, numeric, pgTable } from "drizzle-orm/pg-core";
export const bad1 = pgTable("bad1", {
  amountMinor: bigint("amount_minor" as const, { mode: "number" }).notNull(),
  legacy: numeric("legacy", { ${decimalOpts} } as const).notNull(),
});
export const bad2 = pgTable("bad2", {
  amount_minor: bigint({ mode: "number" }).notNull(),
} as const);`,
    });
    expect(checkMoneyThroughMinorUnits(plantedTsWrappers)).toEqual([
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got bigint()',
    ]);

    const plantedCallbacksAndGlobals = plantFiles("sumdoor-boundary-money-callbacks-", {
      "bad.ts": `import { numeric, pgTable } from "drizzle-orm/pg-core";
import { bigint as subBigint } from "drizzle-orm/pg-core/columns/bigint";
const opts = { precision: +10, scale: +2 };
export const bad1 = pgTable("bad1", (t) => ({
  legacy: t.numeric("legacy", { ${decimalOpts} }).notNull(),
}));
export const bad2 = pgTable("bad2", (t) => {
  return {
    amountMinor: t.bigint("amount_minor", { mode: "number" }).notNull(),
    legacy: t.numeric("legacy", { ${decimalOpts} }).notNull(),
  };
});
export const bad3 = pgTable("bad3", function (t) {
  return {
    legacy: t.decimal("legacy", opts).notNull(),
  };
});
export const standalone = subBigint("fee_minor", { mode: "number" });
export const bad4 = pgTable("bad4", {
  legacy: numeric("legacy", opts).notNull(),
});
export const floats = [
  globalThis.Number.parseFloat("1.23"),
  globalThis.globalThis.parseFloat("1.23"),
  global.parseFloat("1.23"),
  global.Number("4.56"),
  new global.Number("7.89"),
];`,
    });
    expect(checkMoneyThroughMinorUnits(plantedCallbacksAndGlobals)).toEqual([
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
      'bad.ts: *_minor column "amount_minor" must use minorUnits(), got t.bigint()',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
      'bad.ts: *_minor column "fee_minor" must use minorUnits(), got subBigint()',
      'bad.ts: forbidden numeric(10,2) money column "legacy"',
      "bad.ts: forbidden parseFloat() call in schema file",
      "bad.ts: forbidden parseFloat() call in schema file",
      "bad.ts: forbidden parseFloat() call in schema file",
      "bad.ts: forbidden Number() conversion in schema file",
      "bad.ts: forbidden new Number() conversion in schema file",
    ]);
  });

  test("[control:B18-OWNERSHIP] global Merchant and alias writes require Platform", () => {
    const services = "apps/api/src/services";
    const enrichment = services + "/enrichment";
    const schema = 'import { merchantAliases, merchants } from "@sumdoor/db/schema";\n';
    const planted = plantFiles("sumdoor-merchant-writes-", {
      [enrichment + "/own.ts"]: schema + "db.insert(merchantAliases).values({ spaceId });",
      [enrichment + "/camel.ts"]: schema + "db.insert(merchantAliases).values({ spaceId: null });",
      [enrichment + "/snake.ts"]: schema + "db.insert(merchantAliases).values({ space_id: null });",
      [enrichment + "/unscoped.ts"]: schema + "db.delete(merchantAliases);",
      [enrichment + "/global.ts"]:
        'db.execute("delete from merchant_aliases where space_id is null");',
      [enrichment + "/directory.ts"]: schema + "db.insert(merchants).values({});",
      [services + "/platform/jobs/global.ts"]:
        schema + "db.delete(merchantAliases); db.delete(merchants);",
      [services + "/platform/governance.ts"]:
        schema + "db.insert(merchantAliases).values({ spaceId: null });",
    });
    const noSpace = "writes merchant_aliases and names no Space";
    expect(checkGlobalsWrittenByPlatformOrJobs(planted)).toEqual([
      `${enrichment}/camel.ts: ${noSpace}`,
      `${enrichment}/directory.ts: writes the global table merchants`,
      `${enrichment}/global.ts: ${noSpace}`,
      `${enrichment}/snake.ts: ${noSpace}`,
      `${enrichment}/unscoped.ts: ${noSpace}`,
      `${services}/platform/jobs/global.ts: ${noSpace}`,
      `${services}/platform/jobs/global.ts: writes the global table merchants`,
    ]);
  });

  test("[control:B10-S5-GLOBALS] globals-written-by-platform-or-jobs is green on the tree and reds on planted writes", () => {
    expect(checkGlobalsWrittenByPlatformOrJobs(REPO_ROOT)).toEqual([]);

    const drizzle = `import { categories, categoryMappings as map, fxRates } from "@sumdoor/db/schema";
import * as schema from "@sumdoor/db";
import { sql } from "drizzle-orm";
import { eq, isNull } from "drizzle-orm";
`;
    const service = "apps/api/src/services";
    const planted = plantFiles("sumdoor-globals-", {
      [`${service}/enrichment/mappings.ts`]: `${drizzle}
export const a = (db: Db) => db.insert(map).values({ provider: "ofx" });`,
      [`${service}/enrichment/namespace.ts`]: `${drizzle}
export const b = (db: Db) => db.update(schema.categoryMappings).set({ match: "exact" });`,
      [`${service}/enrichment/statement.ts`]: `${drizzle}
export const c = (db: Db) => db.execute(sql\`delete from public.category_mappings where id = \${1}\`);`,
      [`${service}/enrichment/interpolated.ts`]: `${drizzle}
export const d = (db: Db) => db.execute(sql\`insert into \${map} (provider) values ('ofx')\`);`,
      [`${service}/enrichment/raw.ts`]: `${drizzle}
export const e = (db: Db) => db.execute(sql.raw("update merchants set status = 'approved'"));`,
      [`${service}/enrichment/tree.ts`]: `${drizzle}
export const f = (db: Db) => db.update(categories).set({ icon: "x" }).where(eq(categories.id, "1"));
export const g = (db: Db) => db.delete(categories).where(isNull(categories.spaceId));
export const h = (db: Db) => db.execute(sql\`insert into categories (id, slug) values ('1', 'a')\`);
export const i = (db: Db) => db.execute(sql\`update categories set icon = 'x' where space_id is null\`);`,
      "packages/db/src/queries/rates.ts": `${drizzle}
export const j = (db: Db) => db.insert(fxRates).values([]);`,
      [`${service}/platform/rates.ts`]: `${drizzle}
export const k = (db: Db) => db.insert(fxRates).values([]);`,
      [`${service}/platform/tree.ts`]: `${drizzle}
export const s = (db: Db) => db.update(categories).set({ icon: "x" }).where(isNull(categories.spaceId));`,
      [`${service}/fx/jobs/daily.ts`]: `${drizzle}
export const l = (db: Db) => db.insert(fxRates).values([]);
export const r = (db: Db) => db.execute(sql\`update institutions set name = 'x'\`);
export const t = (db: Db) => db.execute(sql\`insert into security_prices (price) values ('1')\`);`,
      [`${service}/platform/jobs/institutions.ts`]: `${drizzle}
export const y = (db: Db) => db.execute(sql\`update institutions set name = 'x'\`);
export const z = (db: Db) => db.insert(map).values([]);`,
      [`${service}/enrichment/jobs/mappings.ts`]: `${drizzle}
export const u = (db: Db) => db.insert(map).values([]);`,
      [`${service}/enrichment/jobs/tree.ts`]: `${drizzle}
export const v = (db: Db) => db.update(categories).set({ icon: "x" }).where(isNull(categories.spaceId));
export const w = (db: Db) => db.execute(sql\`insert into categories (id, slug) values ('1', 'a')\`);
export const x = (db: Db, spaceId: string) =>
  db.update(categories).set({ icon: "x" }).where(eq(categories.spaceId, spaceId));`,
      [`${service}/enrichment/own.ts`]: `${drizzle}
export const m = (db: Db, spaceId: string) =>
  db.update(categories).set({ icon: "x" }).where(eq(categories.spaceId, spaceId));
export const n = (db: Db, spaceId: string) =>
  db.execute(sql\`insert into public.categories (id, space_id) values ('1', \${spaceId})\`);
export const o = (db: Db) => db.select().from(map);
export const p = new Set([1]).delete(1);`,
      [`${service}/enrichment/alias.ts`]: `${drizzle}
export const a1 = (db: Db) => db.insert(declaredLater).values([]);
const declaredLater = map;
const chained = declaredLater;
export const a2 = (db: Db) => db.delete(chained);
export const a3 = (db: Db) => {
  const local = schema.fxRates;
  return db.update(local).set({ rate: "1" });
};
export const a4 = (db: Db) => db.execute(sql\`delete from \${chained}\`);`,
      [`${service}/enrichment/clause.ts`]: `${drizzle}
export const c1 = (db: Db) =>
  db.update(categories).set({ icon: "x" }).where(eq(categories.id, "1")).returning({ spaceId: categories.spaceId });
export const c2 = (db: Db, spaceId: string) =>
  db.update(categories).set({ spaceId }).where(eq(categories.id, "1"));
export const c3 = (db: Db) =>
  db.execute(sql\`insert into categories (id, slug) values ('1', 'a') returning space_id\`);
export const c4 = (db: Db, spaceId: string) =>
  db.execute(sql\`update categories set space_id = \${spaceId} where id = '1'\`);
export const c5 = (db: Db) =>
  db.execute(sql\`insert into categories (id, slug) values ('1', 'a')
    on conflict (space_id, parent_id) where space_id is not null do nothing\`);
export const c6 = (db: Db) =>
  db.execute(sql\`update categories set icon = 'x' where id = '1' returning lower(name), space_id\`);
export const c7 = (db: Db, spaceId: string) =>
  db.execute(sql\`update categories set icon = (select icon from categories p where p.id = '2'),
    space_id = \${spaceId} where id = '1'\`);
export const c8 = (db: Db, spaceId: string) =>
  db.execute(sql\`update categories set name = ') where space_id = 1' where id = \${spaceId}\`);
export const c9 = (db: Db, spaceId: string) =>
  db.execute(sql\`with own as (select id from tags where space_id = \${spaceId}),
    gone as (delete from categories where id = '1')
    select id from own where space_id = \${spaceId}\`);`,
      [`${service}/enrichment/scoped.ts`]: `${drizzle}
import { tags } from "@sumdoor/db/schema";
const own = categories;
export const o1 = (db: Db, spaceId: string) =>
  db.update(own).set({ icon: "x" }).where(eq(own.spaceId, spaceId)).returning({ id: own.id });
export const o2 = (db: Db, spaceId: string) => db.insert(own).values({ spaceId, name: "x" }).returning();
export const o3 = (db: Db) => {
  const map = tags;
  return db.insert(map).values([]);
};
export const o4 = (db: Db, spaceId: string) =>
  db.execute(sql\`update \${own} set icon = 'x' where space_id = \${spaceId} returning id\`);
export const o5 = (db: Db, spaceId: string) =>
  db.execute(sql\`with renamed as (update tags set name = 'x')
    insert into categories (id, space_id) values ('1', \${spaceId})
    on conflict (id) do update set icon = 'x'\`);
export const o6 = (db: Db, spaceId: string) =>
  db.execute(sql\`insert into categories (id, space_id, name)
    select t.id, t.space_id, t.name from tags t where t.space_id = \${spaceId}\`);`,
      [`${service}/enrichment/seen.test.ts`]: `${drizzle}
export const q = (db: Db) => db.insert(map).values([]);`,
    });
    const mappings = "writes the global table category_mappings";
    const tree = `${service}/enrichment/tree.ts: writes categories and names no Space`;
    const jobTree = `${service}/enrichment/jobs/tree.ts: writes categories and names no Space`;
    const alias = `${service}/enrichment/alias.ts: ${mappings}`;
    const clause = `${service}/enrichment/clause.ts: writes categories and names no Space`;
    expect(checkGlobalsWrittenByPlatformOrJobs(planted)).toEqual([
      alias,
      alias,
      alias,
      `${service}/enrichment/alias.ts: writes the global table fx_rates`,
      ...Array.from({ length: 9 }, () => clause),
      `${service}/enrichment/interpolated.ts: ${mappings}`,
      `${service}/enrichment/jobs/mappings.ts: ${mappings}`,
      jobTree,
      jobTree,
      `${service}/enrichment/mappings.ts: ${mappings}`,
      `${service}/enrichment/namespace.ts: ${mappings}`,
      `${service}/enrichment/raw.ts: writes the global table merchants`,
      `${service}/enrichment/statement.ts: ${mappings}`,
      tree,
      tree,
      tree,
      tree,
      `${service}/platform/jobs/institutions.ts: ${mappings}`,
      "packages/db/src/queries/rates.ts: writes the global table fx_rates",
    ]);
    expect(readFileSync(CONTEXT_MAP, "utf8")).toMatch(
      /\| `globals-written-by-platform-or-jobs` \|[^\n]*\| active · B10 \|/,
    );
  });

  test("[control:B11-BOUNDARY] pure-packages-have-no-io covers packages/import", () => {
    const source = join(REPO_ROOT, "packages/import/src");
    expect(checkPurePackageHasNoIo(source)).toEqual([]);
    const planted = plantFiles("sumdoor-import-client-", {
      "parser.ts": 'import { db } from "@sumdoor/db/client";',
    });
    expect(checkPurePackageHasNoIo(planted)).toEqual([
      'parser.ts: forbidden @sumdoor/db import "@sumdoor/db/client" in pure package',
    ]);
    expect(readFileSync(CONTEXT_MAP, "utf8")).toMatch(
      /\| `pure-packages-have-no-io` \|[^\n]*active for `packages\/ledger` · B07, `packages\/import` · B11/,
    );
  });

  test("[control:P8-BOUNDARY] pure-packages-have-no-io covers packages/matching", () => {
    expect(checkPurePackageHasNoIo(join(REPO_ROOT, "packages/matching/src"))).toEqual([]);
    const planted = plantFiles("sumdoor-matching-io-", {
      "dedup.ts": 'import "node:fs";',
    });
    expect(checkPurePackageHasNoIo(planted)).toEqual([
      'dedup.ts: forbidden Node runtime import "node:fs" in pure package',
    ]);
    expect(readFileSync(CONTEXT_MAP, "utf8")).toMatch(
      /\| `pure-packages-have-no-io` \|[^\n]*active for [^;\n]*`packages\/matching` · P8/,
    );
  });

  test("[control:I8-BOUNDARY] pure-packages-have-no-io covers packages/recurring", () => {
    expect(checkPurePackageHasNoIo(join(REPO_ROOT, "packages/recurring/src"))).toEqual([]);
    const planted = plantFiles("sumdoor-recurring-io-", {
      "detect.ts": 'export { readFile } from "node:fs/promises";',
    });
    expect(checkPurePackageHasNoIo(planted)).toEqual([
      'detect.ts: forbidden Node runtime import "node:fs/promises" in pure package',
    ]);
  });

  test("[control:B16b-PURE] pure-packages-have-no-io covers packages/notifications", () => {
    expect(checkPurePackageHasNoIo(join(REPO_ROOT, "packages/notifications/src"))).toEqual([]);
  });

  test("[control:B19-PURE] pure-packages-have-no-io covers packages/documents", () => {
    expect(checkPurePackageHasNoIo(join(REPO_ROOT, "packages/documents/src"))).toEqual([]);
    const planted = plantFiles("sumdoor-documents-client-", {
      "extract.ts": 'import { gatewayProvider } from "@sumdoor/llm/gateway";',
    });
    expect(checkPurePackageHasNoIo(planted)).toEqual([
      'extract.ts: forbidden import "@sumdoor/llm/gateway" in pure package',
    ]);
    expect(readFileSync(CONTEXT_MAP, "utf8")).toContain(
      "`packages/merchants` · B18, `packages/documents` · B19",
    );
  });

  test("[control:B19-INBOX-PURE] pure-packages-have-no-io covers packages/inbox", () => {
    expect(checkPurePackageHasNoIo(join(REPO_ROOT, "packages/inbox/src"))).toEqual([]);
    const planted = plantFiles("sumdoor-inbox-client-", {
      "score.ts": 'import { readFileSync } from "node:fs";',
    });
    expect(checkPurePackageHasNoIo(planted)).toEqual([
      'score.ts: forbidden Node runtime import "node:fs" in pure package',
    ]);
    expect(readFileSync(CONTEXT_MAP, "utf8")).toMatch(
      /\| `pure-packages-have-no-io` \|[^\n]*documents,inbox,[^\n]*`packages\/merchants` · B18, `packages\/documents` · B19, `packages\/inbox` · B19/,
    );
  });

  test("[control:B18-PURE] pure-packages-have-no-io covers packages/merchants", () => {
    expect(checkPurePackageHasNoIo(join(REPO_ROOT, "packages/merchants/src"))).toEqual([]);
    const planted = plantFiles("sumdoor-merchants-client-", {
      "resolve.ts": 'import { db } from "@sumdoor/db/client";',
    });
    expect(checkPurePackageHasNoIo(planted)).toEqual([
      'resolve.ts: forbidden @sumdoor/db import "@sumdoor/db/client" in pure package',
    ]);
    expect(readFileSync(CONTEXT_MAP, "utf8")).toMatch(
      /\| `pure-packages-have-no-io` \|[^\n]*active for [^;\n]*`packages\/merchants` · B18/,
    );
  });

  test("[control:B07-S4-BOUNDARY-PURE] pure-packages-have-no-io is green on packages/ledger and reds on planted breaches", () => {
    expect(checkPurePackageHasNoIo(LEDGER_SRC_DIR)).toEqual([]);

    const plantedDbClient = plantFiles("sumdoor-boundary-pure-db-", {
      "bad.ts": `import { db } from "@sumdoor/db/client";
export const leak = () => db;`,
    });
    expect(checkPurePackageHasNoIo(plantedDbClient)).toEqual([
      'bad.ts: forbidden @sumdoor/db import "@sumdoor/db/client" in pure package',
    ]);

    const plantedIoAndGlobals = plantFiles("sumdoor-boundary-pure-io-", {
      "bad.ts": `import { createClient } from "@sumdoor/supabase";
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
      'bad.ts: forbidden import "@sumdoor/supabase" in pure package',
      'bad.ts: forbidden Node runtime import "node:fs" in pure package',
      "bad.ts: forbidden process.env access in pure package",
      "bad.ts: forbidden Date.now() call in pure package",
      "bad.ts: forbidden Math.random() call in pure package",
      "bad.ts: forbidden fetch() call in pure package",
    ]);

    const plantedVocabTypeOnly = plantFiles("sumdoor-boundary-pure-vocab-", {
      "ok.ts": `import type { FlowType } from "@sumdoor/db/vocabularies";
export const kind = (flow: FlowType): FlowType => flow;`,
    });
    expect(checkPurePackageHasNoIo(plantedVocabTypeOnly)).toEqual([]);

    const plantedVocabValue = plantFiles("sumdoor-boundary-pure-vocab-val-", {
      "bad.ts": `import { FLOW_TYPES } from "@sumdoor/db/vocabularies";
export const list = FLOW_TYPES;`,
    });
    expect(checkPurePackageHasNoIo(plantedVocabValue)).toEqual([
      'bad.ts: only type-only imports from "@sumdoor/db/vocabularies" are permitted in pure packages',
    ]);

    const plantedNodeSubpathsAndBun = plantFiles("sumdoor-boundary-pure-subpaths-", {
      "bad.ts": `import { readFile } from "fs/promises";
import { lookup } from "dns/promises";
import { setTimeout as waitTimeout } from "timers/promises";
import { Database } from "bun:sqlite";
import { file } from "bun";
export const leaks = [readFile, lookup, waitTimeout, Database, file];`,
    });
    expect(checkPurePackageHasNoIo(plantedNodeSubpathsAndBun)).toEqual([
      'bad.ts: forbidden Node runtime import "fs/promises" in pure package',
      'bad.ts: forbidden Node runtime import "dns/promises" in pure package',
      'bad.ts: forbidden Node runtime import "timers/promises" in pure package',
      'bad.ts: forbidden Bun runtime import "bun:sqlite" in pure package',
      'bad.ts: forbidden Bun runtime import "bun" in pure package',
    ]);

    const plantedRelativeEscape = plantFiles("sumdoor-boundary-pure-escape-", {
      "nested/bad.ts": `import { db } from "../../../db/src/client";
export const leak = db;`,
    });
    expect(checkPurePackageHasNoIo(plantedRelativeEscape)).toEqual([
      'nested/bad.ts: forbidden relative import "../../../db/src/client" escaping pure package source directory',
    ]);

    const plantedForbiddenPkgs = plantFiles("sumdoor-boundary-pure-pkgs-", {
      "bad.ts": `import { createClient } from "@supabase/supabase-js";
import { sync } from "@sumdoor/banking";
import { task } from "@trigger.dev/sdk";
import { request } from "undici";
export const leaks = [createClient, sync, task, request];`,
    });
    expect(checkPurePackageHasNoIo(plantedForbiddenPkgs)).toEqual([
      'bad.ts: forbidden import "@supabase/supabase-js" in pure package',
      'bad.ts: forbidden import "@sumdoor/banking" in pure package',
      'bad.ts: forbidden import "@trigger.dev/sdk" in pure package',
      'bad.ts: forbidden import "undici" in pure package',
    ]);

    const plantedMjs = plantFiles("sumdoor-boundary-pure-mjs-", {
      "helper.mjs": `import { readFile } from "fs/promises";
export const leak = readFile;`,
    });
    expect(checkPurePackageHasNoIo(plantedMjs)).toEqual([
      'helper.mjs: forbidden Node runtime import "fs/promises" in pure package',
    ]);

    const plantedGlobalChains = plantFiles("sumdoor-boundary-pure-globals-", {
      "bad.ts": `export function bad(url: string) {
  return [
    globalThis.Date.now(),
    new globalThis.Date(),
    globalThis.Math.random(),
    globalThis.process.env,
    globalThis.Bun.env,
    globalThis.performance.now(),
    globalThis.crypto.randomUUID(),
    globalThis.crypto.subtle,
    self.fetch(url),
  ];
}`,
    });
    expect(checkPurePackageHasNoIo(plantedGlobalChains)).toEqual([
      "bad.ts: forbidden Date.now() call in pure package",
      "bad.ts: forbidden new Date() clock access in pure package",
      "bad.ts: forbidden Math.random() call in pure package",
      "bad.ts: forbidden process.env access in pure package",
      "bad.ts: forbidden Bun.env access in pure package",
      "bad.ts: forbidden performance.now() call in pure package",
      "bad.ts: forbidden crypto.randomUUID() call in pure package",
      "bad.ts: forbidden crypto.subtle access in pure package",
      "bad.ts: forbidden fetch() call in pure package",
    ]);

    const plantedDirectIo = plantFiles("sumdoor-boundary-pure-direct-io-", {
      "bad.ts": `export function bad() {
  return [
    Date(),
    Bun.file("/tmp/a"),
    process.cwd(),
    setTimeout(() => {}, 0),
    setInterval(() => {}, 0),
    new XMLHttpRequest(),
    new WebSocket("wss://example.com"),
  ];
}`,
    });
    expect(checkPurePackageHasNoIo(plantedDirectIo)).toEqual([
      "bad.ts: forbidden Date() call in pure package",
      "bad.ts: forbidden Bun.file() call in pure package",
      "bad.ts: forbidden process.cwd() call in pure package",
      "bad.ts: forbidden setTimeout() call in pure package",
      "bad.ts: forbidden setInterval() call in pure package",
      "bad.ts: forbidden new XMLHttpRequest() access in pure package",
      "bad.ts: forbidden new WebSocket() access in pure package",
    ]);

    const plantedAliasesAndDestructuring = plantFiles("sumdoor-boundary-pure-aliases-", {
      "bad.ts": `export function bad(url: string) {
  const { env } = process;
  const { now } = Date;
  const { random } = Math;
  const { fetch: gf } = globalThis;
  const f = fetch;
  const g = globalThis.fetch;
  const maybeEnv = process?.env;
  return [env, now(), random(), gf(url), f(url), g(url), (fetch)(url), (Date).now(), maybeEnv];
}`,
    });
    expect(checkPurePackageHasNoIo(plantedAliasesAndDestructuring)).toEqual([
      "bad.ts: forbidden process reference in pure package",
      "bad.ts: forbidden Date reference in pure package",
      "bad.ts: forbidden Math.random destructuring in pure package",
      "bad.ts: forbidden globalThis.fetch destructuring in pure package",
      "bad.ts: forbidden fetch reference in pure package",
      "bad.ts: forbidden fetch access in pure package",
      "bad.ts: forbidden process.env access in pure package",
      "bad.ts: forbidden fetch() call in pure package",
      "bad.ts: forbidden Date.now() call in pure package",
    ]);

    const plantedSafeProperties = plantFiles("sumdoor-boundary-pure-safe-props-", {
      "ok.ts": `export function ok(input: { readonly fetch: number; readonly process: number }) {
  const holder = { fetch: input.fetch, process: input.process, Date: 1 };
  return holder.fetch + holder.process + Math.ceil(1.5);
}`,
    });
    expect(checkPurePackageHasNoIo(plantedSafeProperties)).toEqual([]);

    const plantedPureTsWrappers = plantFiles("sumdoor-boundary-pure-ts-wrappers-", {
      "bad.ts": `export function bad(url: string) {
  const { fetch: gf } = globalThis!;
  return [
    gf(url),
    (globalThis as typeof globalThis).fetch(url),
    globalThis!.process.env,
    (Math as typeof Math).random(),
    (crypto satisfies typeof crypto).randomUUID(),
    performance!.now(),
  ];
}`,
    });
    expect(checkPurePackageHasNoIo(plantedPureTsWrappers)).toEqual([
      "bad.ts: forbidden globalThis.fetch destructuring in pure package",
      "bad.ts: forbidden fetch() call in pure package",
      "bad.ts: forbidden process.env access in pure package",
      "bad.ts: forbidden Math.random() call in pure package",
      "bad.ts: forbidden crypto.randomUUID() call in pure package",
      "bad.ts: forbidden performance.now() call in pure package",
    ]);

    const plantedGlobalAndDynamic = plantFiles("sumdoor-boundary-pure-global-dyn-", {
      "bad.ts": `export function bad(url: string, key: string) {
  const { fetch: gf } = global;
  const { Math: { random: rnd } } = global;
  const g = globalThis;
  const c = crypto;
  const p = performance;
  const m = import.meta;
  const pf = Number.parseFloat;
  const { parseFloat: pf2 } = Number;
  return [
    gf(url),
    rnd(),
    global.fetch(url),
    global.process.env,
    g,
    globalThis[key],
    c,
    p,
    m,
    import.meta.require("node:fs"),
    pf("1.2"),
    pf2("3.4"),
    eval("1+1"),
    Function("return 1")(),
    new Function("return 2")(),
  ];
}
export function defaults({ fetch: f } = globalThis, { random: r } = Math) {
  return [f, r];
}`,
    });
    expect(checkPurePackageHasNoIo(plantedGlobalAndDynamic)).toEqual([
      "bad.ts: forbidden global.fetch destructuring in pure package",
      "bad.ts: forbidden global.Math.random destructuring in pure package",
      "bad.ts: forbidden globalThis reference in pure package",
      "bad.ts: forbidden crypto reference in pure package",
      "bad.ts: forbidden performance reference in pure package",
      "bad.ts: forbidden import.meta access in pure package",
      "bad.ts: forbidden Number.parseFloat access in pure package",
      "bad.ts: forbidden Number.parseFloat destructuring in pure package",
      "bad.ts: forbidden fetch() call in pure package",
      "bad.ts: forbidden process.env access in pure package",
      "bad.ts: forbidden globalThis reference in pure package",
      "bad.ts: forbidden import.meta access in pure package",
      "bad.ts: forbidden eval() call in pure package",
      "bad.ts: forbidden Function() call in pure package",
      "bad.ts: forbidden new Function() access in pure package",
      "bad.ts: forbidden globalThis.fetch destructuring in pure package",
      "bad.ts: forbidden Math.random destructuring in pure package",
    ]);

    const plantedLocalGlobalParam = plantFiles("sumdoor-boundary-pure-local-global-", {
      "ok.ts": `export function ok(global: boolean) {
  return global ? 1 : 0;
}`,
    });
    expect(checkPurePackageHasNoIo(plantedLocalGlobalParam)).toEqual([]);

    const plantedValidExports = plantFiles("sumdoor-boundary-pure-valid-exports-", {
      "ok.ts": `export type { Date } from "./types";
export { type Date as IsoDate } from "./types";
export { process } from "./pipeline";
export type LocalDate = string;
export type { LocalDate as DateAlias };`,
    });
    expect(checkPurePackageHasNoIo(plantedValidExports)).toEqual([]);

    const plantedExecutableTsAndDestructuring = plantFiles("sumdoor-boundary-pure-exec-ts-", {
      "bad.ts": `export { fetch as f };
namespace N {
  export const a = fetch;
}
export class C {
  constructor(public f = fetch) {}
}
export enum E {
  A = fetch,
}
export function destr(obj: Record<string, unknown>, src: { a: number }) {
  ({ a: obj[fetch] } = src);
}`,
      "cjs.ts": `export = fetch;`,
    });
    expect(checkPurePackageHasNoIo(plantedExecutableTsAndDestructuring)).toEqual([
      "bad.ts: forbidden fetch reference in pure package",
      "bad.ts: forbidden fetch reference in pure package",
      "bad.ts: forbidden fetch reference in pure package",
      "bad.ts: forbidden fetch reference in pure package",
      "bad.ts: forbidden fetch reference in pure package",
      "cjs.ts: forbidden fetch reference in pure package",
    ]);

    const plantedTestUrlAndImportType = plantFiles("sumdoor-boundary-pure-url-import-type-", {
      "bad.ts": `import { leak } from "./helper.test";
import x from "data:text/javascript,export default 1";
import y from "https://example.com/mod.js";
export type DbRef = import("@sumdoor/db/client").Db;
export type FsStats = import("node:fs").Stats;
export const refs = [leak, x, y];`,
      "ok.ts": `export type FlowRef = import("@sumdoor/db/vocabularies").FlowType;`,
    });
    expect(checkPurePackageHasNoIo(plantedTestUrlAndImportType)).toEqual([
      'bad.ts: forbidden test-file import "./helper.test" in pure package',
      'bad.ts: forbidden URL or absolute import "data:text/javascript,export default 1" in pure package',
      'bad.ts: forbidden URL or absolute import "https://example.com/mod.js" in pure package',
      'bad.ts: forbidden @sumdoor/db import "@sumdoor/db/client" in pure package',
      'bad.ts: forbidden Node runtime import "node:fs" in pure package',
    ]);
  });

  test("context-map.md §5 marks both B07/S4 boundary rules active and @sumdoor/ledger/fingerprint resolves from apps/api", () => {
    const mapText = readFileSync(CONTEXT_MAP, "utf8");
    expect(mapText).toMatch(/\| `money-through-minor-units` \|[^\n]*\| active · B07 \|/);
    expect(mapText).toMatch(
      /\| `pure-packages-have-no-io` \|[^\n]*\| active for `packages\/ledger` · B07/,
    );

    const resolved = Bun.resolveSync("@sumdoor/ledger/fingerprint", API_SRC_DIR);
    expect(resolved).toBe(join(LEDGER_SRC_DIR, "fingerprint.ts"));
  });

  test("[control:S551-OWNERS] every schema export and query module has an owner, even without a caller", async () => {
    expect(DATABASE.unmapped).toEqual([]);
    expect(DATABASE.queries).toEqual(new Set(QUERY_OWNERS.keys()));
    const exported = await importTables(join(DB_SRC_DIR, "index.ts"));
    expect(new Set(exported.keys())).toEqual(new Set(TABLE_OWNERS.keys()));
    for (const [key, path] of Object.entries(dbPackage.exports)) {
      const specifier = key.replace(/^\./, dbPackage.name);
      expect(databaseModule("", specifier)).toBe(
        databaseModule("", resolve(DB_SRC_DIR, "..", path)),
      );
    }
    const root = plantFiles("sumdoor-boundary-new-db-", {
      "schema/future.ts": 'export const newTable = pgTable("new_table", {});',
      "schema/index.ts": 'export * from "./future";',
      "queries/nested/future.ts": "export function readFuture() {}",
      "queries/db.ts": "export type Db = object; export const hidden = () => 1;",
      "index.ts": 'export { newTable as hidden } from "./schema";',
    });
    expect(databaseInventory(root).unmapped).toEqual([
      "index: hidden",
      "queries/db: hidden",
      "queries/nested/future",
      "schema/future: newTable",
    ]);
  });

  test("[control:S551-TABLES] a table keeps its owner across imports, aliases, exports and type queries", () => {
    const planted = plantFiles("sumdoor-boundary-tables-", {
      "ledger/a.ts": 'import { spaces as local, type users } from "@sumdoor/db";',
      "ledger/b.ts": 'export { categories as local } from "@sumdoor/db/schema/categories";',
      "ledger/c.ts":
        'import type { activities } from "../../../../../packages/db/src/schema/activities.js"; type Row = typeof activities.$inferSelect;',
      "ledger/d.ts": 'type Row = typeof import("@sumdoor/db/schema").spaces.$inferSelect;',
      "ledger/e.ts": 'import { accountKindLabels, countries } from "@sumdoor/db/schema";',
      "ledger/f.ts": 'export * from "@sumdoor/db/schema/spaces";',
      "ledger/g.ts": 'import { providerCredentialsInPrivate } from "@sumdoor/db/schema/private";',
      "ledger/h.ts": 'import { categoryMappings } from "@sumdoor/db";',
      "insights/i.ts": 'import { fxRates } from "@sumdoor/db";',
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "insights/i.ts: Insights imports fxRates of Ledger",
      "ledger/a.ts: Ledger imports spaces of Access",
      "ledger/a.ts: Ledger imports users of Access",
      "ledger/b.ts: Ledger imports categories of Enrichment",
      "ledger/c.ts: Ledger imports activities of Notifications & Audit",
      "ledger/d.ts: Ledger imports spaces of Access",
      "ledger/e.ts: Ledger imports accountKindLabels of Platform",
      "ledger/e.ts: Ledger imports countries of Platform",
      "ledger/f.ts: Ledger imports spaces of Access",
      "ledger/g.ts: Ledger imports providerCredentialsInPrivate of Connections",
      "ledger/h.ts: Ledger imports categoryMappings of Enrichment",
    ]);
  });

  test("[control:S551-QUERIES] query modules keep their owner through every loader and the file path", () => {
    const planted = plantFiles("sumdoor-boundary-queries-", {
      "access/a.ts": 'import { listAccounts as list } from "@sumdoor/db/queries/accounts";',
      "access/b.ts": 'export * from "@sumdoor/db/queries/transactions";',
      "access/c.ts": 'const q = require("@sumdoor/db/queries/space_base_currency");',
      "access/d.ts":
        'const q = import("../../../../../packages/db/src/queries/import-batches.ts");',
      "access/e.ts": 'import type { AccountRow } from "@sumdoor/db/queries/accounts";',
      "access/f.ts": 'import q = require("@sumdoor/db/queries/fx_rates");',
      "access/g.ts": 'import "@sumdoor/db/queries/future";',
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "access/a.ts: Access imports queries/accounts of Ledger",
      "access/b.ts: Access imports queries/transactions of Ledger",
      "access/c.ts: Access imports queries/space_base_currency of Ledger",
      "access/d.ts: Access imports queries/import-batches of Ledger",
      "access/e.ts: Access imports queries/accounts of Ledger",
      "access/f.ts: Access imports queries/fx_rates of Ledger",
      "access/g.ts: queries/future has no database owner",
    ]);
  });

  test("[control:S551-NAMESPACES] the gate follows namespace aliases, keys and destructuring and refuses hidden names", () => {
    const planted = plantFiles("sumdoor-boundary-namespaces-", {
      "ledger/a.ts":
        'import * as db from "@sumdoor/db"; const other = db; const { spaces: local } = other;',
      "ledger/b.ts": 'const { users: local } = await import("@sumdoor/db/schema");',
      "ledger/c.ts": 'const schema = require("@sumdoor/db"); const a = schema["spaces"];',
      "ledger/d.ts": 'const user = (await import("@sumdoor/db")).users;',
      "ledger/e.ts": 'import * as db from "@sumdoor/db"; const a = db.spaces.id;',
      "ledger/f.ts": 'import db = require("@sumdoor/db"); let a; ({ users: a } = db);',
      "ledger/g.ts":
        'import type * as db from "@sumdoor/db"; type Row = typeof db.spaces.$inferSelect;',
      "ledger/h.ts": 'import * as db from "@sumdoor/db"; const value = db[key];',
      "ledger/i.ts": 'export * from "@sumdoor/db/schema";',
      "ledger/j.ts": 'const { ...all } = require("@sumdoor/db");',
      "ledger/k.ts": 'import * as db from "@sumdoor/db"; export const leak = () => db;',
      "ledger/l.ts": 'export const leak = require("@sumdoor/db");',
      "ledger/m.ts": 'import * as db from "@sumdoor/db"; type Row = (typeof db)["spaces"];',
      "ledger/n.ts": 'const a = import.meta.require("@sumdoor/db").spaces;',
      "ledger/o.ts": 'const db = await import("@sumdoor/db"); let alias; alias = db; alias.users;',
      "ledger/p.ts": 'import("@sumdoor/db").then(({ spaces: local }) => local);',
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "ledger/a.ts: Ledger imports spaces of Access",
      "ledger/b.ts: Ledger imports users of Access",
      "ledger/c.ts: Ledger imports spaces of Access",
      "ledger/d.ts: Ledger imports users of Access",
      "ledger/e.ts: Ledger imports spaces of Access",
      "ledger/f.ts: Ledger imports users of Access",
      "ledger/g.ts: Ledger imports spaces of Access",
      "ledger/h.ts: @sumdoor/db hides a database export",
      "ledger/i.ts: @sumdoor/db/schema hides a database export",
      "ledger/j.ts: @sumdoor/db hides a database export",
      "ledger/k.ts: @sumdoor/db hides a database export",
      "ledger/l.ts: @sumdoor/db hides a database export",
      "ledger/m.ts: @sumdoor/db hides a database export",
      "ledger/n.ts: Ledger imports spaces of Access",
      "ledger/o.ts: Ledger imports users of Access",
      "ledger/p.ts: Ledger imports spaces of Access",
    ]);
  });

  test("[control:S551-SCOPES] database namespaces follow var and lexical scopes", () => {
    const db = 'import * as db from "@sumdoor/db";';
    const signatures = [
      "function f1(x: typeof db.spaces) { var db; }",
      "function f2(): typeof db.spaces { var db; throw 0; }",
      "function f3<T extends typeof db.spaces>() { var db; }",
      "const f4 = (x: typeof db.spaces) => { var db; };",
      "const f5 = function (): typeof db.spaces { var db; throw 0; };",
      "class C { f6<T extends typeof db.spaces>() { var db; } }",
      "function f7(fn: (x: typeof db.spaces) => void) { var db; }",
      "function f8<T extends typeof db.spaces>(db: number): T { throw 0; }",
      "function f9<T = typeof db.spaces>(db: number): T { throw 0; }",
      "const f10 = <T extends typeof db.spaces>(db: number): T => { throw 0; };",
      "class C { m<T extends typeof db.spaces>(db: number): T { throw 0; } }",
      "const f12 = function g<T extends typeof db.spaces>(db: number): T { throw 0; };",
      "type Fn = <T extends typeof db.spaces>(db: number) => T;",
      "interface I { <T extends typeof db.spaces>(db: number): T; }",
      "interface I { m<T extends typeof db.spaces>(db: number): T; }",
      "interface I { new<T extends typeof db.spaces>(db: number): T; }",
      "type Ctor = new <T = typeof db.spaces>(db: number) => T;",
      "function f18<T = typeof db.spaces>({ db }: { db: number }): T { throw 0; }",
    ];
    const signatureFiles: Record<string, string> = {};
    for (const [index, source] of signatures.entries()) {
      signatureFiles[`ledger/f${index + 1}-type.ts`] =
        `import type * as db from "@sumdoor/db"; ${source}`;
      signatureFiles[`ledger/f${index + 1}-value.ts`] = `${db} ${source}`;
    }
    const planted = plantFiles("sumdoor-boundary-scopes-", {
      ...signatureFiles,
      "ledger/a.ts": `${db} if (true) { var a = db; } export const leak = a.spaces;`,
      "ledger/b.ts": `${db} export function leak() { try {} catch (db) {} return db.spaces; }`,
      "ledger/c.ts": `${db} export function leak() { for (const db of []) {} return db.spaces; }`,
      "ledger/d.ts": `${db} export function leak(k: number) { switch (k) { case 1: const db = { spaces: null }; void db; break; } return db.spaces; }`,
      "ledger/e.ts": `${db} function f() { for (let db = 0; db < 1; db++) {} return db.spaces; }`,
      "ledger/f.ts": `${db} function f() { for (const db in {}) {} return db.spaces; }`,
      "ledger/g.ts": `${db} class C { static { if (true) { var alias = db; } alias.spaces; } }`,
      "ledger/h.ts": `${db} function f() { if (true) { var alias = db; } return alias.spaces; }`,
      "ledger/i.ts": `${db} function f() { switch (db.spaces) { case 1: const db = {}; } }`,
      "ledger/j.ts": `${db} function f({ a: [b = db.spaces] }) { var db; }`,
      "ledger/local.ts": `${db}
        const f = function db<T extends typeof db.spaces>(x: T) { return db.spaces; };
        const c = class db<T = typeof db.spaces> { static key = db.spaces; };
        function outer(db: { spaces: string }): typeof db.spaces {
          type Inner = <T extends typeof db.spaces>(db: number) => T;
          return db.spaces;
        }
        function nested({ a: [db = {}] }) { return db.spaces; }
        function hoisted() { if (true) { var db = {}; } return db.spaces; }
        try {} catch ({ db }) { db.spaces; }
        for (const { db } of []) { db.spaces; }
        db.accounts;`,
    });
    expect(crossContextReport(planted).breaches).toEqual(
      [...[..."abcdefghij"].map((file) => `ledger/${file}.ts`), ...Object.keys(signatureFiles)]
        .sort()
        .map((file) => `${file}: Ledger imports spaces of Access`),
    );
  });

  test("[control:S551-ASSIGNMENTS] database assignments expose both their value and exported bindings", () => {
    const db = 'import * as db from "@sumdoor/db";';
    const planted = plantFiles("sumdoor-boundary-assignments-", {
      "ledger/a.ts": `${db} let x; (x = db).spaces;`,
      "ledger/b.ts": `${db} let x; const { spaces } = (x = db);`,
      "ledger/c.ts": 'let x; (x = require("@sumdoor/db")).spaces;',
      "ledger/d.ts": 'let x; (x = await import("@sumdoor/db")).spaces;',
      "ledger/e.ts": `${db} let x; (0, x = db).spaces;`,
      "ledger/f.ts": `${db} let x; (x = db).spaces; x.users;`,
      "ledger/g.ts": `${db} export let leak; leak = db;`,
      "ledger/h.ts": 'export var leak; leak = require("@sumdoor/db");',
      "ledger/i.ts": 'export let leak; leak = await import("@sumdoor/db");',
      "ledger/j.ts": `${db} let leak; export { leak }; leak = db;`,
      "ledger/k.ts": `${db} export let leak; ({ a: leak } = { a: db });`,
      "ledger/l.ts": `${db} let leak; export { leak as alias }; leak = db;`,
      "ledger/m.ts": `${db} export let { a: leak } = other; leak = db;`,
      "ledger/n.ts": `${db} let x = db; (x ??= {}).spaces;`,
      "ledger/o.ts": `${db} let x = db; (x ||= {}).spaces;`,
      "ledger/p.ts": `${db} let x = db; export const leak = (x ??= {});`,
      "ledger/q.ts": `${db} declare global { var leakedDb: unknown } leakedDb = db;`,
      "ledger/r.ts": `${db} declare var leakedDb: unknown; leakedDb = db;`,
      "ledger/s.ts": `${db} leakedDb = db;`,
      "ledger/t.ts": `${db} let x; x = db; x &&= {};`,
      "ledger/u.ts": `${db} let x = db; x += 1;`,
      "ledger/v.ts": `${db} globalThis.leakedDb = db;`,
      "ledger/w.ts": `${db} window.leakedDb = db;`,
      "ledger/x.ts": `${db} export const obj = {}; obj.x = db;`,
      "ledger/y.ts": `${db} function stash(obj: any) { obj.x = db; }`,
      "ledger/local.ts": `${db} export let x;
        function f() { let x; (x = db); (x = db, 0); (0, x = db); x.accounts; }`,
    });
    expect(crossContextReport(planted).breaches).toEqual([
      ...[..."abcde"].map((file) => `ledger/${file}.ts: Ledger imports spaces of Access`),
      "ledger/f.ts: Ledger imports users of Access",
      "ledger/f.ts: Ledger imports spaces of Access",
      ...[..."ghijklmnopqrstuvwxy"].map(
        (file) => `ledger/${file}.ts: @sumdoor/db hides a database export`,
      ),
    ]);
  });

  test("[control:S551-PATHS] database paths include file URLs, package links and symlinks", () => {
    const links = plantFiles("sumdoor-db-links-", {});
    symlinkSync(DB_SRC_DIR, join(links, "linked"));
    symlinkSync(join(SCHEMA_DIR, "spaces.ts"), join(links, "alias.ts"));
    mkdirSync(join(links, "barrel"));
    symlinkSync(join(SCHEMA_DIR, "spaces.ts"), join(links, "barrel/index.cts"));
    const url = pathToFileURL(join(SCHEMA_DIR, "spaces.ts")).href;
    const linkedUrl = pathToFileURL(join(links, "linked/schema/spaces.js")).href;
    const planted = plantFiles("sumdoor-boundary-paths-", {
      "ledger/a.ts":
        'import { spaces } from "../../../node_modules/@sumdoor/db/src/schema/spaces";',
      "ledger/b.ts": `import { spaces } from "${url}";`,
      "ledger/c.ts": `import { spaces } from "${links}/linked/schema/spaces";`,
      "ledger/d.ts": `import { spaces } from "${links}/alias";`,
      "ledger/e.ts": 'import { spaces } from "../../node_modules/@sumdoor/db";',
      "ledger/f.ts": `import { spaces } from "${url.replace("spaces.ts", "%73paces.ts")}";`,
      "ledger/g.ts": 'import { spaces } from "@sumdoor/db?v=1";',
      "ledger/h.ts": 'const { spaces } = await import("@sumdoor/db?v=1");',
      "ledger/i.ts": 'import { spaces } from "@sumdoor/db#frag";',
      "ledger/j.ts": 'import { spaces } from "@sumdoor/db/schema/spaces?v=1";',
      "ledger/k.ts": `import { spaces } from "${links}/linked/schema/spaces.js";`,
      "ledger/l.ts": `import { spaces } from "${links}/alias.js";`,
      "ledger/m.ts": `import { spaces } from "${linkedUrl}";`,
      "ledger/n.ts": 'import { spaces } from "./linked/schema/spaces.js?v=1";',
      "ledger/o.ts": `import { spaces } from "${links}/alias.mjs#frag";`,
      "ledger/p.ts": `import { spaces } from "${links}/alias.cjs";`,
      "ledger/q.ts": `import { spaces } from "${links}/barrel.js";`,
      "ledger/r.ts": 'import { spaces } from "./linked/unmapped/nested/spaces.js";',
      "ledger/ok.ts": 'import { accounts } from "@sumdoor/db/schema/accounts#frag";',
    });
    symlinkSync(DB_SRC_DIR, join(planted, "ledger/linked"));
    expect(crossContextReport(planted).breaches).toEqual([
      ...[..."abcdefghijklmnopq"].map(
        (file) => `ledger/${file}.ts: Ledger imports spaces of Access`,
      ),
      "ledger/r.ts: unmapped/nested/spaces has no database owner",
    ]);
  });

  test("[control:S551-FIXTURES] database test helpers stay in test fixtures", () => {
    const planted = plantFiles("sumdoor-boundary-fixtures-", {
      "ledger/a.ts": 'import { openOwnerDb } from "@sumdoor/db/test/owner";',
      "ledger/b.ts": 'import { openRoleTestDb } from "@sumdoor/db/test/roles";',
      "ledger/__tests__/fixture.ts": 'import { openRoleTestDb } from "@sumdoor/db/test/roles";',
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "ledger/a.ts: test/owner is only for test fixtures",
      "ledger/b.ts: test/roles is only for test fixtures",
    ]);
  });

  test("[control:S551-DEFAULTS] database default imports cannot pick an owner through a local name", () => {
    const planted = plantFiles("sumdoor-boundary-defaults-", {
      "ledger/a.ts": 'import currencies from "@sumdoor/db/schema/spaces";',
      "ledger/b.ts": 'import accounts from "@sumdoor/db";',
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "ledger/a.ts: default has no database owner",
      "ledger/b.ts: default has no database owner",
    ]);
  });

  test("[control:S551-LOADERS] database loaders must expose a direct import path", () => {
    const wrapper = plantFiles("sumdoor-boundary-arguments-", {
      "ledger/arrow.cjs": 'exports.spaces = (() => arguments[2])().require("@sumdoor/db").spaces;',
      "ledger/destructure.cjs": 'const { 1: load } = arguments; load("@sumdoor/db").spaces;',
      "ledger/module.cjs": 'exports.spaces = arguments[2].require("@sumdoor/db").spaces;',
      "ledger/require.cjs": 'exports.spaces = arguments[1]("@sumdoor/db").spaces;',
      "ledger/string.cjs": 'arguments["1"]("@sumdoor/db").spaces;',
      "ledger/local.cjs": `
        function f() { return arguments; }
        class Example { m() { return arguments; } }
        const obj = { m() { return () => arguments[2]; } };
        const read = function () { return arguments[1]; };
        const shadow = (arguments) => arguments[2];
        { const arguments = local; use(arguments); }`,
    });
    expect(crossContextReport(wrapper).breaches).toEqual([
      "ledger/arrow.cjs: a computed import path hides its context",
      "ledger/destructure.cjs: a computed import path hides its context",
      "ledger/module.cjs: a computed import path hides its context",
      "ledger/require.cjs: a computed import path hides its context",
      "ledger/string.cjs: a computed import path hides its context",
    ]);

    for (const name of ["require", "process", "globalThis", "global", "arguments"]) {
      const use = `const loader = ${name};`;
      const globals = plantFiles("sumdoor-boundary-globals-", {
        "ledger/conditional.cjs": `if (false) function ${name}() {} ${use}`,
        "ledger/local.cjs": `function readLocal(${name}) { ${use} }`,
        "ledger/var.cjs": `${use} var ${name};`,
      });
      expect(crossContextReport(globals).breaches).toEqual([
        "ledger/conditional.cjs: a computed import path hides its context",
        "ledger/var.cjs: a computed import path hides its context",
      ]);
    }

    const read = 'module.require("@sumdoor/db").spaces';
    const hoisted = plantFiles("sumdoor-boundary-hoisted-", {
      "ledger/after.cjs": `exports.spaces = ${read}; var module = {};`,
      "ledger/branch.cjs": `if (Date.now() < 0) { var module = {}; } exports.spaces = ${read};`,
      "ledger/conditional.cjs": `if (false) function module() {} exports.spaces = ${read};`,
      "ledger/export.cts": `export var module = ${read};`,
      "ledger/function.cjs": `
        exports.spaces = readSpaces();
        var module = {};
        function readSpaces() { return ${read}; }`,
      "ledger/initializer.cjs": `var module = ${read};`,
      "ledger/const.cjs": `const module = local; ${read};`,
      "ledger/let.cjs": `let module = local; ${read};`,
      "ledger/local.cjs": `
        function readLocal() { var module = local; return ${read}; }
        { let module = local; ${read}; }
        { function module() {} ${read}; }`,
    });
    expect(crossContextReport(hoisted).breaches).toEqual([
      "ledger/after.cjs: Ledger imports spaces of Access",
      "ledger/branch.cjs: Ledger imports spaces of Access",
      "ledger/conditional.cjs: Ledger imports spaces of Access",
      "ledger/export.cts: Ledger imports spaces of Access",
      "ledger/function.cjs: Ledger imports spaces of Access",
      "ledger/initializer.cjs: Ledger imports spaces of Access",
    ]);

    const commonJs = plantFiles("sumdoor-boundary-commonjs-", {
      "ledger/alias.js": 'const m = module; exports.spaces = m.require("@sumdoor/db").spaces;',
      "ledger/ambient.ts": 'declare const module: any; module.require("@sumdoor/db").spaces;',
      "ledger/bracket.cjs": 'module["require"]("@sumdoor/db").spaces;',
      "ledger/children.cjs": "use(module.children);",
      "ledger/destructure.cts": 'const { require: r } = module; r("@sumdoor/db").spaces;',
      "ledger/direct.cjs": 'exports.spaces = module.require("@sumdoor/db").spaces;',
      "ledger/dynamic.cts": "module.require(path).spaces;",
      "ledger/escape.cjs": "use(module);",
      "ledger/export.cts": 'module.exports = { spaces: module.require("@sumdoor/db").spaces };',
      "ledger/helper.mjs": 'import { spaces } from "@sumdoor/db";',
      "ledger/helper.mts": 'import type { spaces } from "@sumdoor/db";',
      "ledger/local.cts": `
        function read(module: any) { return module.require("@sumdoor/db").spaces; }
        { const module = local; use(module); module["require"](path); }
        module.require("@sumdoor/db").accounts;
        const obj = { module: local }; use(obj.module);`,
      "ledger/shadow.ts": 'import module from "./local"; module.require(path);',
      "ledger/types.ts": 'import type module from "./local"; module.require("@sumdoor/db").spaces;',
      "ledger/wrapped.cts": '((module as any).require)("@sumdoor/db").spaces;',
    });
    expect(crossContextReport(commonJs).breaches).toEqual([
      "ledger/alias.js: a computed import path hides its context",
      "ledger/ambient.ts: Ledger imports spaces of Access",
      "ledger/bracket.cjs: a computed import path hides its context",
      "ledger/children.cjs: a computed import path hides its context",
      "ledger/destructure.cts: a computed import path hides its context",
      "ledger/direct.cjs: Ledger imports spaces of Access",
      "ledger/dynamic.cts: a computed import path hides its context",
      "ledger/escape.cjs: a computed import path hides its context",
      "ledger/export.cts: a computed import path hides its context",
      "ledger/export.cts: Ledger imports spaces of Access",
      "ledger/helper.mjs: Ledger imports spaces of Access",
      "ledger/helper.mts: Ledger imports spaces of Access",
      "ledger/types.ts: Ledger imports spaces of Access",
      "ledger/wrapped.cts: Ledger imports spaces of Access",
    ]);

    const load = '("node:module").createRequire(import.meta.url)("@sumdoor/db").spaces;';
    const planted = plantFiles("sumdoor-boundary-loaders-", {
      "ledger/a.ts": '(import.meta as any).require("@sumdoor/db").spaces;',
      "ledger/b.ts": 'const req = require; req("@sumdoor/db").spaces;',
      "ledger/c.ts": 'require.call(null, "@sumdoor/db").spaces;',
      "ledger/d.ts":
        'import { createRequire } from "node:module"; createRequire(import.meta.url)("@sumdoor/db").spaces;',
      "ledger/e.ts": 'const req = import.meta.require; req("@sumdoor/db").spaces;',
      "ledger/f.ts": 'require.apply(null, ["@sumdoor/db"]).spaces;',
      "ledger/g.ts": 'globalThis.require("@sumdoor/db").spaces;',
      "ledger/h.ts": 'globalThis["require"]("@sumdoor/db").spaces;',
      "ledger/i.ts": 'const { require: r } = globalThis; r("@sumdoor/db").spaces;',
      "ledger/j.ts":
        'import * as m from "node:module"; m.createRequire(import.meta.url)("@sumdoor/db").spaces;',
      "ledger/k.ts":
        'const { createRequire: r } = require("node:module"); r(import.meta.url)("@sumdoor/db").spaces;',
      "ledger/l.ts":
        'import { createRequire as r } from "module"; r(import.meta.url)("@sumdoor/db").spaces;',
      "ledger/m.ts": 'const { require: r } = import.meta; r("@sumdoor/db").spaces;',
      "ledger/n.ts":
        'const m = await import("module"); m.createRequire(import.meta.url)("@sumdoor/db").spaces;',
      "ledger/o.ts": '(import.meta as any)["require"].call(null, "@sumdoor/db");',
      "ledger/p.ts": 'import m from "module"; m.createRequire(import.meta.url)("@sumdoor/db");',
      "ledger/q.ts": `process.getBuiltinModule${load}`,
      "ledger/r.ts": `globalThis.process["getBuiltinModule"]${load}`,
      "ledger/s.ts": `const { getBuiltinModule: get } = process; get${load}`,
      "ledger/t.ts": `import { getBuiltinModule as get } from "node:process"; get${load}`,
      "ledger/u.ts": `import * as p from "process"; p.getBuiltinModule${load}`,
      "ledger/v.ts": `import p from "node:process"; p.getBuiltinModule${load}`,
      "ledger/w.ts": `(await import("process")).getBuiltinModule${load}`,
      "ledger/x.ts": `require("node:process").getBuiltinModule${load}`,
      "ledger/y.ts": `import p = require("process"); p.getBuiltinModule${load}`,
      "ledger/z.ts": `const p = global.process; p.getBuiltinModule${load}`,
      "ledger/meta-a.ts": 'const meta = import.meta; meta.require("@sumdoor/db").spaces;',
      "ledger/meta-b.ts": '((m) => m.require("@sumdoor/db").spaces)(import.meta);',
      "ledger/meta-c.ts": "Object.values(import.meta);",
      "ledger/meta-d.ts": "({ m: import.meta });",
      "ledger/meta-e.ts": "const { ...meta } = import.meta;",
      "ledger/meta-f.ts": "const meta = (import.meta as any);",
      "ledger/meta-g.ts": "import.meta[key];",
      "ledger/meta-h.ts": 'let dir; ({ dir } = import.meta).require("@sumdoor/db").spaces;',
      "ledger/ok.ts": `
        import { isBuiltin } from "node:module";
        import { env } from "node:process";
        const { dir } = import.meta;
        let url; ({ url } = import.meta);
        if (import.meta.main) console.log(import.meta.dir, import.meta["url"], dir);
        const { stdout } = process;
        stdout.write(globalThis.process.env.PATH);
        function create() { return new.target; }
        (require as any)("@sumdoor/db").accounts;
        ((import.meta as any).require)("@sumdoor/db").accounts;
        const obj = { require: "value" }; void obj.require;`,
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "ledger/a.ts: Ledger imports spaces of Access",
      ...[
        ..."bcdefghijklm",
        ...[..."abcdefgh"].map((key) => `meta-${key}`),
        ..."nopqrstuvwxyz",
      ].map((file) => `ledger/${file}.ts: a computed import path hides its context`),
    ]);
  });

  test("[control:S551-ADMIT] the owner, shared currency reads, the query handle and published contracts pass", () => {
    const planted = plantFiles("sumdoor-boundary-owner-", {
      "ledger/a.ts": `import * as db from "@sumdoor/db";
        import { listAccounts } from "@sumdoor/db/queries/accounts";
        import type { Db } from "@sumdoor/db/queries/db";
        import { spaceOwnerId } from "../access/read-contracts";
        const alias = db; const { currencies, accounts: a } = alias;
        const list = (await import("@sumdoor/db/schema")).transactions;
        const query = import("@sumdoor/db").then(schema => schema.accounts);
        function local(db: { spaces: string }) { return db.spaces; }`,
      "fx/b.ts": 'export { fxRatesOn } from "@sumdoor/db/queries/fx_rates";',
      "access/read-contracts.ts": 'import { spaces, users, type Database } from "@sumdoor/db";',
      "notifications/c.ts": 'const { activities } = require("@sumdoor/db/schema");',
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: ["ledger/a.ts -> access/read-contracts"],
      breaches: [],
    });
  });

  test("[control:INBOX-OWNERS] Inbox and Ledger must receive each other's writes through a binding", () => {
    const planted = plantFiles("sumdoor-inbox-owners-", {
      "inbox/files.ts": 'import { attachments } from "@sumdoor/db/schema";',
      "inbox/link.ts": 'import { linkInboxAttachment } from "../ledger/write-contracts";',
      "inbox/query.ts": 'import { createAttachment } from "@sumdoor/db/queries/attachments";',
      "inbox/read.ts":
        'import { inboxBlocklist, inboxItems, matchSuggestions } from "@sumdoor/db";',
      "ledger/documents.ts":
        'import { inboxBlocklist, inboxItems, matchSuggestions } from "@sumdoor/db";',
      "ledger/query.ts": 'import { inboxItemByPath } from "@sumdoor/db/queries/inbox";',
      "ledger/read.ts": 'import { attachments } from "@sumdoor/db/schema";',
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: [],
      breaches: [
        "inbox/files.ts: Inbox & Documents imports attachments of Ledger",
        'inbox/link.ts: Inbox & Documents imports "../ledger/write-contracts" of Ledger, not its read-contracts.ts or events.ts',
        "inbox/query.ts: Inbox & Documents imports queries/attachments of Ledger",
        "ledger/documents.ts: Ledger imports inboxBlocklist of Inbox & Documents",
        "ledger/documents.ts: Ledger imports inboxItems of Inbox & Documents",
        "ledger/documents.ts: Ledger imports matchSuggestions of Inbox & Documents",
        "ledger/query.ts: Ledger imports queries/inbox of Inbox & Documents",
      ],
    });
  });

  test("[control:INGEST-ENV] only the Fly mount reads the receiving key", () => {
    expect(
      applicationSources(REPO_ROOT).filter((file) =>
        readFileSync(file, "utf8").includes("RESEND_RECEIVING_API_KEY"),
      ),
    ).toEqual([join(API_SRC_DIR, "app.ts")]);
  });

  test("[control:INBOUND-ENV] only the Fly API mount reads the Resend webhook secret", () => {
    const readers = applicationSources(REPO_ROOT).filter((file) =>
      readFileSync(file, "utf8").includes("RESEND_WEBHOOK_SECRET"),
    );
    expect(readers).toEqual([join(API_SRC_DIR, "app.ts")]);
  });

  test("[control:CALLBACK-OWNER] other services may import the callback read but must receive the writer", () => {
    const planted = plantFiles("sumdoor-boundary-callback-", {
      "connections/write-contracts.ts": 'import { providerWebhooksInPrivate } from "@sumdoor/db";',
      "ledger/read.ts":
        'import { providerWebhooksInPrivate as callbacks } from "@sumdoor/db/schema";',
      "ledger/recover.ts":
        'import { resendCallbackByEmailId } from "../connections/read-contracts";',
      "inbox/inbound.ts": 'import { storeProviderCallback } from "../connections/write-contracts";',
      "ledger/store.ts": 'import { storeProviderCallback } from "../connections/write-contracts";',
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: ["ledger/recover.ts -> connections/read-contracts"],
      breaches: [
        'inbox/inbound.ts: Inbox & Documents imports "../connections/write-contracts" of Connections, not its read-contracts.ts or events.ts',
        "ledger/read.ts: Ledger imports providerWebhooksInPrivate of Connections",
        'ledger/store.ts: Ledger imports "../connections/write-contracts" of Connections, not its read-contracts.ts or events.ts',
      ],
    });
  });

  describe("[control:CALLBACK-WRITER] only the Connections writer inserts verified callbacks", () => {
    test("the repository has one writer", () => {
      expect(callbackWriters(REPO_ROOT)).toEqual([
        "apps/api/src/services/connections/write-contracts.ts: inserts into provider_webhooks",
      ]);
      expect(callbackSqlWriters(join(REPO_ROOT, "packages/supabase/supabase"))).toEqual([]);
    });

    const merge =
      'MERGE INTO "private"."provider_webhooks" USING incoming ON false WHEN NOT MATCHED THEN INSERT DEFAULT VALUES';
    const copy = "COPY private.provider_webhooks FROM STDIN";

    test("detects application writes", () => {
      const planted = plantFiles("sumdoor-boundary-callback-writes-", {
        "apps/api/src/services/platform/other.ts":
          'import { providerWebhooksInPrivate as rows } from "@sumdoor/db"; db.insert(rows).values({});',
        "packages/db/src/queries/other.ts":
          "db.execute(sql`insert into private.provider_webhooks values (...)`);",
        "packages/db/src/queries/merge.ts": `db.execute(sql\`${merge}\`);`,
        "packages/db/src/queries/copy.ts": `db.execute(sql\`${copy}\`);`,
      });
      expect(callbackWriters(planted)).toEqual([
        "apps/api/src/services/platform/other.ts: inserts into provider_webhooks",
        "packages/db/src/queries/copy.ts: inserts into provider_webhooks",
        "packages/db/src/queries/merge.ts: inserts into provider_webhooks",
        "packages/db/src/queries/other.ts: inserts into provider_webhooks",
      ]);
    });

    test("detects SQL writes outside database tests", () => {
      const planted = plantFiles("sumdoor-boundary-callback-sql-", {
        "migrations/insert.sql": "insert into private.provider_webhooks default values",
        "migrations/merge.sql": merge,
        "schemas/copy.sql": copy,
        "schemas/read.sql": "select * from private.provider_webhooks",
        "tests/fixture.sql": copy,
      });
      expect(callbackSqlWriters(planted)).toEqual([
        "migrations/insert.sql",
        "migrations/merge.sql",
        "schemas/copy.sql",
      ]);
    });
  });

  test("[control:T42-ACCESS] only the Access contract publishes Inbox rotation", () => {
    const planted = plantFiles("sumdoor-boundary-inbox-", {
      "ledger/rotate.ts": 'import { rotateInboxAddress } from "../access/write-contracts";',
      "ledger/read.ts": 'import { inboxAddressReservationsInPrivate } from "@sumdoor/db";',
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: ["ledger/rotate.ts -> access/write-contracts"],
      breaches: ["ledger/read.ts: Ledger imports inboxAddressReservationsInPrivate of Access"],
    });
  });

  test("[control:S551-CONTRACTS] Notifications reads Access and Access reads Platform through published contracts", () => {
    const report = crossContextReport(SERVICES_DIR);
    expect(report.breaches).toEqual([]);
    expect(report.crossings).toEqual(
      expect.arrayContaining([
        "notifications/events.ts -> access/read-contracts",
        "access/oauth.ts -> platform/read-contracts",
        "access/profile.ts -> platform/read-contracts",
      ]),
    );
  });

  test("[control:B07-S8-CROSS-CONTEXT-TREE] cross-context-via-contracts-only is green on apps/api/src/services, and sees Ledger import the events of Notifications & Audit", () => {
    const report = crossContextReport(SERVICES_DIR);
    expect(report.breaches).toEqual([]);
    expect(report.crossings).toContain("ledger/events.ts -> notifications/events");
    expect(report.crossings).toEqual(
      expect.arrayContaining([
        "ledger/write-contracts.ts -> inbox/read-contracts",
        "access/onboarding.ts -> inbox/read-contracts",
        "inbox/address.ts -> access/read-contracts",
        "inbox/create-transaction.ts -> ledger/read-contracts",
        "inbox/delete.ts -> ledger/read-contracts",
        "ledger/transactions.ts -> notifications/read-contracts",
      ]),
    );
  });

  test("[control:T27-EMISSION-TREE] services/emission.ts imports the events.ts of Access, Ledger and Notifications & Audit, and Access and Platform import it", () => {
    const { crossings } = crossContextReport(SERVICES_DIR);
    expect(crossings).toEqual(
      expect.arrayContaining([
        "emission.ts -> access/events",
        "emission.ts -> ledger/events",
        "emission.ts -> recurring/events",
        "emission.ts -> notifications/events",
        "access/profile.ts -> emission",
        "platform/audit.ts -> emission",
      ]),
    );
  });

  test("[control:B08-S1-EMISSION-MODULE] Account and Wallet services use the shared emission module that registers Ledger events", () => {
    const { crossings, breaches } = crossContextReport(SERVICES_DIR);
    expect(breaches).toEqual([]);
    expect(crossings).toEqual(
      expect.arrayContaining([
        "ledger/accounts.ts -> emission",
        "ledger/wallets.ts -> emission",
        "emission.ts -> ledger/events",
      ]),
    );
  });

  test("[control:T27-EMISSION-ADMITTED] services/emission.ts imports the events.ts of each mapped context, and each mapped context imports services/emission.ts", () => {
    const planted = plantFiles("sumdoor-boundary-emission-admitted-", {
      "emission.ts": `import "./access/events";
import "./ledger/events.ts";
export { emit } from "./notifications/events";`,
      "access/a.ts": `export { emit } from "../emission";`,
      "platform/b.ts": `export type { DomainEvent } from "../emission.ts";`,
      "jobs/c.ts": `export { emit } from "../emission";`,
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: [
        "access/a.ts -> emission",
        "emission.ts -> access/events",
        "emission.ts -> ledger/events",
        "emission.ts -> notifications/events",
        "platform/b.ts -> emission",
      ],
      breaches: [],
    });
  });

  test("[control:T27-EMISSION-REFUSED] cross-context-via-contracts-only reds when services/emission.ts imports read-contracts.ts, a service file, services/jobs, an unmapped directory, a file outside services or a computed path", () => {
    const refused = [
      "./access/read-contracts",
      "./access/api-keys",
      "./access",
      "./access/internal/events",
      "./jobs/context",
      "./jobs/events",
      "./trips/events",
      "./events",
      "../api/roles",
      "../api/events",
      "@sumdoor/db/client",
      "@sumdoor/db/services/access/events",
      "@sumdoor/api/jobs/fx-daily",
    ];
    const planted = plantFiles("sumdoor-boundary-emission-refused-", {
      "emission.ts": [
        ...refused.map((specifier) => `import "${specifier}";`),
        "export const load = (name: string) => import(name);",
      ].join("\n"),
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: [],
      breaches: [
        ...refused.map(
          (specifier) => `emission.ts: "${specifier}" is not the events.ts of a mapped context`,
        ),
        "emission.ts: a computed import path hides its context",
      ],
    });
  });

  test("[control:T27-EMISSION-NARROW] the admission of services/emission.ts opens no other path: a context keeps its contracts rule, and a nested emission.ts, a file under services/emission and an unmapped directory stay red", () => {
    const planted = plantFiles("sumdoor-boundary-emission-narrow-", {
      "access/a.ts": `export { emit } from "../notifications/events";
export { settings } from "../notifications/read-contracts";
export { registry } from "../notifications/registry";`,
      "access/emission.ts": `export { audit } from "../platform/audit";`,
      "ledger/b.ts": `export { emit } from "../emission/registry";`,
      "trips/c.ts": `export { emit } from "../emission";`,
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: [
        "access/a.ts -> notifications/events",
        "access/a.ts -> notifications/read-contracts",
      ],
      breaches: [
        'access/a.ts: Access imports "../notifications/registry" of Notifications & Audit, not its read-contracts.ts or events.ts',
        'access/emission.ts: Access imports "../platform/audit" of Platform, not its read-contracts.ts or events.ts',
        "ledger/b.ts: services/emission names no context",
        "trips/c.ts: services/trips names no context",
      ],
    });
  });

  test("[control:B07-S8-CROSS-CONTEXT-PLANTED] cross-context-via-contracts-only reds on a planted import of services/notifications/registry.ts from services/ledger", () => {
    const planted = plantFiles("sumdoor-boundary-cross-context-", {
      "ledger/registry.ts": `import { defaultActivityRegistry } from "../notifications/registry";
export const registry = defaultActivityRegistry;`,
      "ledger/ok.ts": `import { emit } from "../notifications/events";
import { readProfile } from "../access/read-contracts.ts";
import { runDaily } from "../fx/jobs/daily";
import type { AmbientJobContext } from "../jobs/context";
export { asService } from "../../api/roles";
export const ok: AmbientJobContext | unknown = [emit, readProfile, runDaily];`,
      "ledger/registry.test.ts": `import { defaultActivityRegistry } from "../notifications/registry";
void defaultActivityRegistry;`,
      "jobs/bodies.ts": `import { defaultActivityRegistry } from "../notifications/registry";
void defaultActivityRegistry;`,
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: ["ledger/ok.ts -> notifications/events", "ledger/ok.ts -> access/read-contracts"],
      breaches: [
        'ledger/registry.ts: Ledger imports "../notifications/registry" of Notifications & Audit, not its read-contracts.ts or events.ts',
      ],
    });
  });

  test("[control:B12-S2-EMISSION-ENTRY] services/emission.ts is open to each context, and loads only the events.ts of a context", () => {
    const planted = plantFiles("sumdoor-boundary-emission-", {
      "emission.ts": `import "./access/events";
export { emit } from "./notifications/events";
export { audit } from "./platform/audit";
export { baseCurrency } from "./access/read-contracts";
export { INLINE_BODIES } from "./jobs/inline-bodies";
export { profileRouter } from "../trpc/routers/profile";
import "./investments/events";`,
      "ledger/a.ts": `import { emit } from "../emission";
export const send = emit;`,
      "ledger/b.ts": `export { emit } from "../emission/internal";`,
    });
    expect(crossContextReport(planted)).toEqual({
      crossings: [
        "emission.ts -> access/events",
        "emission.ts -> notifications/events",
        "ledger/a.ts -> emission",
      ],
      breaches: [
        'emission.ts: "./platform/audit" is not the events.ts of a mapped context',
        'emission.ts: "./access/read-contracts" is not the events.ts of a mapped context',
        'emission.ts: "./jobs/inline-bodies" is not the events.ts of a mapped context',
        'emission.ts: "../trpc/routers/profile" is not the events.ts of a mapped context',
        'emission.ts: "./investments/events" is not the events.ts of a mapped context',
        "ledger/b.ts: services/emission names no context",
      ],
    });
  });

  test("[control:B07-S8-CROSS-CONTEXT-FORMS] cross-context-via-contracts-only reds on every import form, a directory import, a nested file with a contract's name, a package export, a computed path and an unmapped directory", () => {
    const planted = plantFiles("sumdoor-boundary-cross-context-forms-", {
      "access/a.ts": `export { audit } from "../platform/audit";`,
      "access/b.ts": `export * from "../platform";`,
      "access/c.ts": `export type Audit = import("../platform/audit.ts").Audit;`,
      "access/d.ts": `export const audit = () => import("../platform/audit");`,
      "access/e.ts": `export const audit = require("../platform/audit");`,
      "access/f.ts": `import audit = require("../platform/audit");
export { audit };`,
      "access/g.ts": `import { runFxDaily } from "@sumdoor/api/jobs/fx-daily";
import type { Audit } from "@sumdoor/api/services/platform/audit";
export const run = (audit: Audit) => runFxDaily(audit);`,
      "access/h.ts": `export { audit } from "../platform/internal/events";`,
      "access/i.ts": `export const load = (name: string) => import(name);`,
      "access/j.ts": `export { trip } from "../trips/events";`,
      "trips/k.ts": `export { audit } from "../platform/events";`,
    });
    const breach = (file: string, specifier: string) =>
      `access/${file}.ts: Access imports "${specifier}" of Platform, not its read-contracts.ts or events.ts`;
    expect(crossContextReport(planted)).toEqual({
      crossings: [],
      breaches: [
        breach("a", "../platform/audit"),
        breach("b", "../platform"),
        breach("c", "../platform/audit.ts"),
        breach("d", "../platform/audit"),
        breach("e", "../platform/audit"),
        breach("f", "../platform/audit"),
        'access/g.ts: "@sumdoor/api/jobs/fx-daily" hides its context behind a package export',
        breach("g", "@sumdoor/api/services/platform/audit"),
        breach("h", "../platform/internal/events"),
        "access/i.ts: a computed import path hides its context",
        "access/j.ts: services/trips names no context",
        "trips/k.ts: services/trips names no context",
      ],
    });
  });

  test("[control:B08-S2-KIND-CONTRACTS] services/ledger/accounts.ts reads Access and Platform through their read contracts only", () => {
    expect(crossContextReport(SERVICES_DIR).crossings).toEqual(
      expect.arrayContaining([
        "ledger/accounts.ts -> access/read-contracts",
        "ledger/accounts.ts -> platform/read-contracts",
      ]),
    );
    const source = readFileSync(join(SERVICES_DIR, "ledger/accounts.ts"), "utf8");
    const planted = plantFiles("sumdoor-boundary-kinds-", {
      "ledger/accounts.ts": source
        .replace("../platform/read-contracts", "../platform/audit")
        .replace("../access/read-contracts", "../access/profile"),
    });
    expect(crossContextReport(planted).breaches).toEqual([
      'ledger/accounts.ts: Ledger imports "../access/profile" of Access, not its read-contracts.ts or events.ts',
      'ledger/accounts.ts: Ledger imports "../platform/audit" of Platform, not its read-contracts.ts or events.ts',
    ]);
  });

  test("[control:B08-S4-INSIGHTS-CONTRACTS] Insights reads Access, Ledger, FX, Enrichment and Platform through their published contracts", () => {
    expect(
      crossContextReport(SERVICES_DIR).crossings.filter((crossing) =>
        crossing.startsWith("insights/"),
      ),
    ).toEqual([
      "insights/events.ts -> notifications/events",
      "insights/jobs/rollup.ts -> access/read-contracts",
      "insights/jobs/rollup.ts -> fx/read-contracts",
      "insights/jobs/rollup.ts -> ledger/read-contracts",
      "insights/monthly.ts -> ledger/read-contracts",
      "insights/net-worth.ts -> access/read-contracts",
      "insights/net-worth.ts -> fx/read-contracts",
      "insights/net-worth.ts -> ledger/read-contracts",
      "insights/net-worth.ts -> platform/read-contracts",
      "insights/reports.ts -> access/read-contracts",
      "insights/reports.ts -> enrichment/read-contracts",
      "insights/reports.ts -> fx/read-contracts",
      "insights/reports.ts -> ledger/read-contracts",
    ]);
    const source = readFileSync(join(SERVICES_DIR, "insights/net-worth.ts"), "utf8");
    const planted = plantFiles("sumdoor-boundary-insights-", {
      "insights/net-worth.ts": source
        .replace("../fx/read-contracts", "../fx/rate-read")
        .replace("../platform/read-contracts", "../platform/audit")
        .replace("../ledger/read-contracts", "../ledger/accounts")
        .replace("../access/read-contracts", "../access/profile"),
      "insights/rate.ts": `export { lookupRate } from "../fx/rate-read";`,
      "insights/audit.ts": `export { audit } from "../platform/audit";
export { defaultActivityRegistry } from "../notifications/registry";`,
      "ledger/report.ts": `export { readNetWorth } from "../insights/net-worth";`,
    });
    const breach = (file: string, from: string, specifier: string, to: string) =>
      `${file}: ${from} imports "${specifier}" of ${to}, not its read-contracts.ts or events.ts`;
    const { crossings, breaches } = crossContextReport(planted);
    expect(crossings).toEqual([]);
    expect([...breaches].sort()).toEqual([
      breach("insights/audit.ts", "Insights", "../notifications/registry", "Notifications & Audit"),
      breach("insights/audit.ts", "Insights", "../platform/audit", "Platform"),
      breach("insights/net-worth.ts", "Insights", "../access/profile", "Access"),
      breach("insights/net-worth.ts", "Insights", "../fx/rate-read", "Ledger"),
      breach("insights/net-worth.ts", "Insights", "../ledger/accounts", "Ledger"),
      breach("insights/net-worth.ts", "Insights", "../platform/audit", "Platform"),
      breach("insights/rate.ts", "Insights", "../fx/rate-read", "Ledger"),
      breach("ledger/report.ts", "Ledger", "../insights/net-worth", "Insights"),
    ]);
  });

  test("[control:B15-CONTRACTS] Insights cannot read the Ledger query or the producer tables", () => {
    const planted = plantFiles("sumdoor-boundary-reports-", {
      "insights/query.ts": 'import { reportFacts } from "@sumdoor/db/queries/report-rows";',
      "insights/report.ts": 'import { transactions } from "@sumdoor/db/schema";',
      "insights/names.ts": 'import { categories } from "@sumdoor/db/schema";',
    });
    expect(crossContextReport(planted).breaches).toEqual([
      "insights/names.ts: Insights imports categories of Enrichment",
      "insights/query.ts: Insights imports queries/report-rows of Ledger",
      "insights/report.ts: Insights imports transactions of Ledger",
    ]);
  });

  test("[control:B07-S8-CROSS-CONTEXT-MAP] every mapped service directory exists and names a context of context-map.md §1, and §5 marks the rule active", () => {
    const mapText = readFileSync(CONTEXT_MAP, "utf8");
    const directories = readdirSync(SERVICES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const listed = [...SERVICE_DIRECTORY_CONTEXTS.keys(), ...SERVICE_DIRECTORIES_OUTSIDE_CONTEXTS];
    expect(directories).toEqual(expect.arrayContaining(listed));
    for (const context of SERVICE_DIRECTORY_CONTEXTS.values()) {
      expect(mapText).toContain(`\n| **${context}** `);
    }
    expect(mapText).toMatch(/\| `cross-context-via-contracts-only` \|[^\n]*\| active · B07 \|/);
  });
});
