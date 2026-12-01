import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseSync } from "oxc-parser";
import { cell, findTable, rowCells, sectionAt } from "../markdown";
import { REPO_ROOT } from "../never-name";
import { dropParentheses } from "./briefs";
import { type Docs, readTree } from "./read";

const EVENTS_DOC = "docs/product/domain/events.md";
const CONTEXT_MAP = "docs/product/domain/context-map.md";
const VOCABULARIES_FILE = "packages/db/src/vocabularies.ts";
const VOCABULARIES_MODULE = "packages/db/src/vocabularies";
const DB_EVENTS_MODULE = "packages/db/src/queries/events";
const NOTIFICATIONS_EVENTS_MODULE = "apps/api/src/services/notifications/events";
const NOTIFICATIONS_REGISTRY_MODULE = "apps/api/src/services/notifications/registry";

const ACTIVITY_TUPLE_NAME = /^(?:LANE_[A-Z]|SPINE)_ACTIVITY_TYPES$/;
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const ACTIVITY_TYPE_PATTERN = /^[a-z][a-z0-9_]*$/;
const SERVICE_EVENTS_FILE = /^apps\/api\/src\/services\/([^/]+)\/events\.(?:[mc]?[jt]s|[jt]sx)$/;
const SOURCE_FILE_EXT = /\.(?:[mc]?[jt]s|[jt]sx)$/;
const TEST_FILE_PATTERN = /\.(?:test|test-d|spec)\.(?:[mc]?[jt]s|[jt]sx)$/;

export type EventsCataloguedInput = {
  readonly docs: Docs;
  readonly vocabulariesSource: string | undefined;
  readonly sources: ReadonlyMap<string, string>;
};

type CatalogEntry = {
  readonly event: string;
  readonly line: number;
  readonly activityTypes: ReadonlySet<string>;
};

type AstNode = {
  readonly type: string;
  readonly start?: unknown;
  readonly [key: string]: unknown;
};

type ImportBinding =
  | { readonly kind: "named"; readonly source: string; readonly imported: string }
  | { readonly kind: "namespace"; readonly source: string }
  | { readonly kind: "default"; readonly source: string };

type NotificationsCalleeKind = "registerActivityEvents" | "emit" | "emitNotice";

type VocabularyTupleRef = {
  readonly name: string;
  readonly values: ReadonlySet<string>;
};

type ScopeBinding =
  | { readonly kind: "import"; readonly binding: ImportBinding }
  | { readonly kind: "selfExport"; readonly module: string; readonly exported: string }
  | { readonly kind: "const"; readonly expr: unknown; readonly scope: ScopeFrame }
  | {
      readonly kind: "destructured";
      readonly sourceExpr: unknown;
      readonly prop: string;
      readonly scope: ScopeFrame;
    }
  | { readonly kind: "mutable"; readonly initExpr: unknown; readonly scope: ScopeFrame }
  | { readonly kind: "opaque" };

type ScopeFrame = {
  readonly parent: ScopeFrame | null;
  readonly functionScope: ScopeFrame | null;
  readonly bindings: Map<string, ScopeBinding>;
};

type ModuleExports = {
  readonly namedReexports: Map<string, { readonly target: string; readonly imported: string }>;
  readonly starReexports: string[];
};

type CanonicalRef = {
  readonly module: string;
  readonly exported: string;
};

type ObjectPropertyLookup =
  | { readonly kind: "static"; readonly value: unknown; readonly scope: ScopeFrame }
  | { readonly kind: "dynamic" }
  | { readonly kind: "absent" };

type ScopedValue = {
  readonly node: unknown;
  readonly scope: ScopeFrame;
};

const VALUE_WRAPPING_TS_NODES = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSInstantiationExpression",
  "TSTypeAssertion",
]);

const EXECUTABLE_TS_CONTAINER_NODES = new Set([
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSParameterProperty",
  "TSExportAssignment",
  "TSImportEqualsDeclaration",
]);

const TYPE_CHILD_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "implements",
]);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAstNode(value: unknown): value is AstNode {
  return isRecord(value) && typeof value.type === "string";
}

function unwrapExpression(node: unknown): unknown {
  let current = node;
  while (
    isAstNode(current) &&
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
  if (!isAstNode(unwrapped)) return null;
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
      isAstNode(quasis[0]) &&
      isRecord(quasis[0].value) &&
      typeof quasis[0].value.cooked === "string"
    ) {
      return quasis[0].value.cooked;
    }
  }
  return null;
}

function identifierName(node: unknown): string | null {
  const unwrapped = unwrapExpression(node);
  if (
    isAstNode(unwrapped) &&
    unwrapped.type === "Identifier" &&
    typeof unwrapped.name === "string"
  ) {
    return unwrapped.name;
  }
  return null;
}

function propertyName(node: unknown, computed: boolean): string | null {
  if (!computed) return identifierName(node) ?? stringLiteralValue(node);
  return stringLiteralValue(node);
}

function lineOfOffset(source: string, offset: number): number {
  if (!Number.isFinite(offset) || offset <= 0) return 1;
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function nodeLine(source: string, node: unknown, fallbackLine: number): number {
  if (isAstNode(node) && typeof node.start === "number" && Number.isFinite(node.start)) {
    return lineOfOffset(source, node.start);
  }
  return fallbackLine;
}

function parseSourceLang(file: string): "ts" | "tsx" | "js" | "jsx" {
  if (file.endsWith(".tsx")) return "tsx";
  if (file.endsWith(".jsx")) return "jsx";
  if (/\.[mc]?js$/.test(file)) return "js";
  return "ts";
}

function parseSource(file: string, content: string): ReturnType<typeof parseSync> {
  return parseSync(file, content, {
    lang: parseSourceLang(file),
    sourceType: "module",
    preserveParens: false,
  });
}

function stripTsExtension(modulePath: string): string {
  return modulePath.replace(/\.(?:[mc]?[jt]s|[jt]sx)$/, "").replace(/\/index$/, "");
}

function resolveImportTarget(fromFile: string, specifier: string): string {
  if (specifier === "@sumdoor/db/vocabularies") return VOCABULARIES_MODULE;
  if (specifier === "@sumdoor/db/queries/events") return DB_EVENTS_MODULE;
  if (!specifier.startsWith(".")) return specifier;
  const dir = posix.dirname(fromFile);
  return stripTsExtension(posix.normalize(posix.join(dir, specifier)));
}

function isCanonicalModule(modulePath: string): boolean {
  return (
    modulePath === NOTIFICATIONS_EVENTS_MODULE ||
    modulePath === NOTIFICATIONS_REGISTRY_MODULE ||
    modulePath === VOCABULARIES_MODULE ||
    modulePath === DB_EVENTS_MODULE
  );
}

function parseEventsCatalogue(text: string): {
  readonly entries: ReadonlyMap<string, CatalogEntry>;
  readonly allActivityTypes: ReadonlySet<string>;
  readonly problems: string[];
} {
  const problems: string[] = [];
  const entries = new Map<string, CatalogEntry>();
  const allActivityTypes = new Set<string>();

  let catalogue: ReturnType<typeof sectionAt>;
  try {
    catalogue = sectionAt(text, /^## 2\. Catalogue$/, EVENTS_DOC);
  } catch (error) {
    return {
      entries,
      allActivityTypes,
      problems: [error instanceof Error ? error.message : String(error)],
    };
  }

  const lines = catalogue.lines;
  const expectedColumns = ["Event", "Producer", "Payload", "Consumers", "Activity", "Key"];
  let tableCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const header = rowCells(lines[i] ?? "");
    if (header === null || !expectedColumns.every((col) => header.includes(col))) continue;
    const ruleLine = rowCells(lines[i + 1] ?? "");
    if (ruleLine === null || !ruleLine.every((c) => /^:?-+:?$/.test(c))) continue;

    tableCount += 1;
    const eventIdx = header.indexOf("Event");
    const activityIdx = header.indexOf("Activity");

    let r = i + 2;
    for (; r < lines.length; r += 1) {
      const line = lines[r] ?? "";
      if (line.trim() === "") break;
      const cells = rowCells(line);
      const lineNum = catalogue.offset + r + 1;
      if (cells === null) {
        problems.push(`${EVENTS_DOC}:${lineNum}: malformed table row`);
        break;
      }
      if (cells.length !== header.length) {
        problems.push(
          `${EVENTS_DOC}:${lineNum}: expected ${header.length} columns, got ${cells.length}`,
        );
        continue;
      }
      const eventCell = cells[eventIdx] ?? "";
      const activityCell = cells[activityIdx] ?? "";

      const eventNames = [...eventCell.matchAll(/`([^`]+)`/g)]
        .map((match) => (match[1] ?? "").trim())
        .filter((name) => name !== "");

      if (eventNames.length === 0) {
        problems.push(`${EVENTS_DOC}:${lineNum}: catalogue row names no backticked event`);
        continue;
      }

      const activityStripped = dropParentheses(activityCell);
      const activityTypes = new Set<string>();
      for (const match of activityStripped.matchAll(/`([^`]+)`/g)) {
        const token = (match[1] ?? "").trim();
        if (!ACTIVITY_TYPE_PATTERN.test(token)) {
          problems.push(
            `${EVENTS_DOC}:${lineNum}: "${token}" in Activity column is not a valid snake_case activity type`,
          );
          continue;
        }
        activityTypes.add(token);
        allActivityTypes.add(token);
      }

      for (const eventName of eventNames) {
        if (!EVENT_NAME_PATTERN.test(eventName)) {
          problems.push(
            `${EVENTS_DOC}:${lineNum}: "${eventName}" is not a valid <prefix>.<name> event id`,
          );
          continue;
        }
        const existing = entries.get(eventName);
        if (existing !== undefined) {
          problems.push(
            `${EVENTS_DOC}:${lineNum}: event "${eventName}" duplicates line ${existing.line}`,
          );
          continue;
        }
        entries.set(eventName, { event: eventName, line: lineNum, activityTypes });
      }
    }
    i = r;
  }

  if (tableCount === 0) {
    problems.push(`${EVENTS_DOC}: no catalogue tables found under ## 2. Catalogue`);
  }

  return { entries, allActivityTypes, problems };
}

function parseVocabularyActivityTuples(source: string): {
  readonly tuples: ReadonlyMap<string, ReadonlySet<string>>;
  readonly allTypes: ReadonlySet<string>;
  readonly problems: string[];
} {
  const tuples = new Map<string, ReadonlySet<string>>();
  const allTypes = new Set<string>();
  const problems: string[] = [];

  const parsed = parseSource(VOCABULARIES_FILE, source);
  if (parsed.errors.length > 0) {
    problems.push(`${VOCABULARIES_FILE}:1: failed to parse vocabularies file`);
    return { tuples, allTypes, problems };
  }

  const body =
    isAstNode(parsed.program) && Array.isArray(parsed.program.body) ? parsed.program.body : [];
  for (const stmt of body) {
    if (!isAstNode(stmt) || stmt.type !== "ExportNamedDeclaration") continue;
    const decl = stmt.declaration;
    if (
      !isAstNode(decl) ||
      decl.type !== "VariableDeclaration" ||
      !Array.isArray(decl.declarations)
    ) {
      continue;
    }
    for (const item of decl.declarations) {
      if (!isAstNode(item) || item.type !== "VariableDeclarator") continue;
      const name = identifierName(item.id);
      if (name === null || !ACTIVITY_TUPLE_NAME.test(name)) continue;
      const line = nodeLine(source, item, 1);
      const init = unwrapExpression(item.init);
      if (!isAstNode(init) || init.type !== "ArrayExpression" || !Array.isArray(init.elements)) {
        problems.push(`${VOCABULARIES_FILE}:${line}: ${name} must be a literal string array tuple`);
        continue;
      }
      const values = new Set<string>();
      for (const el of init.elements) {
        const value = stringLiteralValue(el);
        if (value === null || !ACTIVITY_TYPE_PATTERN.test(value)) {
          problems.push(
            `${VOCABULARIES_FILE}:${line}: ${name} contains a non-literal or invalid activity type`,
          );
          continue;
        }
        if (values.has(value)) {
          problems.push(`${VOCABULARIES_FILE}:${line}: ${name} lists duplicate type "${value}"`);
          continue;
        }
        values.add(value);
        allTypes.add(value);
      }
      tuples.set(name, values);
    }
  }

  return { tuples, allTypes, problems };
}

function collectModuleImports(
  fromFile: string,
  program: unknown,
): ReadonlyMap<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  if (!isAstNode(program) || !Array.isArray(program.body)) return bindings;
  for (const stmt of program.body) {
    if (!isAstNode(stmt) || stmt.type !== "ImportDeclaration" || stmt.importKind === "type")
      continue;
    const rawSource = stringLiteralValue(stmt.source);
    if (rawSource === null || !Array.isArray(stmt.specifiers)) continue;
    const source = resolveImportTarget(fromFile, rawSource);
    for (const spec of stmt.specifiers) {
      if (!isAstNode(spec) || spec.importKind === "type") continue;
      const local = identifierName(spec.local);
      if (local === null) continue;
      if (spec.type === "ImportSpecifier") {
        const imported = identifierName(spec.imported) ?? stringLiteralValue(spec.imported);
        if (imported !== null) {
          bindings.set(local, { kind: "named", source, imported });
        }
      } else if (spec.type === "ImportNamespaceSpecifier") {
        bindings.set(local, { kind: "namespace", source });
      } else if (spec.type === "ImportDefaultSpecifier") {
        bindings.set(local, { kind: "default", source });
      }
    }
  }
  return bindings;
}

function collectModuleExports(
  fromFile: string,
  program: unknown,
  imports: ReadonlyMap<string, ImportBinding>,
): ModuleExports {
  const namedReexports = new Map<string, { readonly target: string; readonly imported: string }>();
  const starReexports: string[] = [];
  if (!isAstNode(program) || !Array.isArray(program.body)) {
    return { namedReexports, starReexports };
  }

  for (const stmt of program.body) {
    if (!isAstNode(stmt)) continue;
    if (stmt.type === "ExportAllDeclaration" && stmt.exportKind !== "type") {
      const rawSource = stringLiteralValue(stmt.source);
      if (rawSource === null) continue;
      const target = resolveImportTarget(fromFile, rawSource);
      const exported = identifierName(stmt.exported) ?? stringLiteralValue(stmt.exported);
      if (exported !== null) {
        namedReexports.set(exported, { target, imported: "*" });
      } else {
        starReexports.push(target);
      }
      continue;
    }
    if (stmt.type === "ExportNamedDeclaration" && stmt.exportKind !== "type") {
      const rawSource = stringLiteralValue(stmt.source);
      if (rawSource !== null && Array.isArray(stmt.specifiers)) {
        const target = resolveImportTarget(fromFile, rawSource);
        for (const spec of stmt.specifiers) {
          if (!isAstNode(spec) || spec.exportKind === "type") continue;
          const local = identifierName(spec.local) ?? stringLiteralValue(spec.local);
          const exported = identifierName(spec.exported) ?? stringLiteralValue(spec.exported);
          if (local !== null && exported !== null) {
            namedReexports.set(exported, { target, imported: local });
          }
        }
      } else if (rawSource === null && Array.isArray(stmt.specifiers)) {
        for (const spec of stmt.specifiers) {
          if (!isAstNode(spec) || spec.exportKind === "type") continue;
          const local = identifierName(spec.local);
          const exported = identifierName(spec.exported) ?? stringLiteralValue(spec.exported);
          if (local === null || exported === null) continue;
          const imp = imports.get(local);
          if (imp === undefined) continue;
          switch (imp.kind) {
            case "named":
              namedReexports.set(exported, { target: imp.source, imported: imp.imported });
              break;
            case "namespace":
              namedReexports.set(exported, { target: imp.source, imported: "*" });
              break;
            case "default":
              namedReexports.set(exported, { target: imp.source, imported: "default" });
              break;
            default: {
              const exhaustive: never = imp;
              throw new Error(`unexpected import binding: ${String(exhaustive)}`);
            }
          }
        }
      }
    }
  }
  return { namedReexports, starReexports };
}

function resolveCanonicalSymbol(
  modulePath: string,
  exportName: string,
  exportGraph: ReadonlyMap<string, ModuleExports>,
  visited = new Set<string>(),
): CanonicalRef | null {
  if (isCanonicalModule(modulePath)) {
    return { module: modulePath, exported: exportName };
  }
  const visitKey = `${modulePath}\u001f${exportName}`;
  if (visited.has(visitKey)) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(visitKey);

  const info = exportGraph.get(modulePath);
  if (info === undefined) return null;

  const direct = info.namedReexports.get(exportName);
  if (direct !== undefined) {
    if (direct.imported === "*") {
      return { module: direct.target, exported: "*" };
    }
    return resolveCanonicalSymbol(direct.target, direct.imported, exportGraph, nextVisited);
  }
  for (const starTarget of info.starReexports) {
    const resolved = resolveCanonicalSymbol(starTarget, exportName, exportGraph, nextVisited);
    if (resolved !== null) return resolved;
  }
  return null;
}

function targetTouchesNotifications(
  modulePath: string,
  exportGraph: ReadonlyMap<string, ModuleExports>,
  visited = new Set<string>(),
): boolean {
  if (modulePath === NOTIFICATIONS_EVENTS_MODULE || modulePath === NOTIFICATIONS_REGISTRY_MODULE) {
    return true;
  }
  if (visited.has(modulePath)) return false;
  const nextVisited = new Set(visited);
  nextVisited.add(modulePath);

  const info = exportGraph.get(modulePath);
  if (info === undefined) return false;
  for (const entry of info.namedReexports.values()) {
    if (targetTouchesNotifications(entry.target, exportGraph, nextVisited)) return true;
  }
  for (const target of info.starReexports) {
    if (targetTouchesNotifications(target, exportGraph, nextVisited)) return true;
  }
  return false;
}

function createRootScope(): ScopeFrame {
  return {
    parent: null,
    functionScope: null,
    bindings: new Map<string, ScopeBinding>(),
  };
}

function functionScopeOf(scope: ScopeFrame): ScopeFrame {
  return scope.functionScope ?? scope;
}

function createChildScope(parent: ScopeFrame, isFunction: boolean): ScopeFrame {
  return {
    parent,
    functionScope: isFunction ? null : functionScopeOf(parent),
    bindings: new Map<string, ScopeBinding>(),
  };
}

function lookupScope(scope: ScopeFrame, name: string): ScopeBinding | undefined {
  let current: ScopeFrame | null = scope;
  while (current !== null) {
    const found = current.bindings.get(name);
    if (found !== undefined) return found;
    current = current.parent;
  }
  return undefined;
}

function bindPatternOpaque(pattern: unknown, scope: ScopeFrame): void {
  if (!isAstNode(pattern)) return;
  switch (pattern.type) {
    case "Identifier":
      if (typeof pattern.name === "string") {
        scope.bindings.set(pattern.name, { kind: "opaque" });
      }
      return;
    case "AssignmentPattern":
      bindPatternOpaque(pattern.left, scope);
      return;
    case "RestElement":
      bindPatternOpaque(pattern.argument, scope);
      return;
    case "TSParameterProperty":
      bindPatternOpaque(pattern.parameter, scope);
      return;
    case "ArrayPattern":
      if (Array.isArray(pattern.elements)) {
        for (const el of pattern.elements) {
          bindPatternOpaque(el, scope);
        }
      }
      return;
    case "ObjectPattern":
      if (Array.isArray(pattern.properties)) {
        for (const prop of pattern.properties) {
          if (!isAstNode(prop)) continue;
          if (prop.type === "Property") {
            bindPatternOpaque(prop.value, scope);
          } else if (prop.type === "RestElement") {
            bindPatternOpaque(prop.argument, scope);
          }
        }
      }
      return;
    default:
      return;
  }
}

function bindVariableDeclaration(decl: AstNode, scope: ScopeFrame): void {
  if (!Array.isArray(decl.declarations)) return;
  const kind = decl.kind;
  const targetScope = kind === "var" ? functionScopeOf(scope) : scope;

  for (const item of decl.declarations) {
    if (!isAstNode(item) || item.type !== "VariableDeclarator") continue;
    const init =
      item.init === undefined || item.init === null ? undefined : unwrapExpression(item.init);
    if (kind === "const" && init !== undefined) {
      const idName = identifierName(item.id);
      if (idName !== null) {
        targetScope.bindings.set(idName, { kind: "const", expr: init, scope });
        continue;
      }
      if (
        isAstNode(item.id) &&
        item.id.type === "ObjectPattern" &&
        Array.isArray(item.id.properties)
      ) {
        for (const prop of item.id.properties) {
          if (!isAstNode(prop)) continue;
          if (prop.type === "Property") {
            const propKey = propertyName(prop.key, prop.computed === true);
            const localName = identifierName(prop.value);
            if (propKey !== null && localName !== null) {
              targetScope.bindings.set(localName, {
                kind: "destructured",
                sourceExpr: init,
                prop: propKey,
                scope,
              });
            } else {
              bindPatternOpaque(prop.value, targetScope);
            }
          } else {
            bindPatternOpaque(prop, targetScope);
          }
        }
        continue;
      }
      bindPatternOpaque(item.id, targetScope);
      continue;
    }

    const idName = identifierName(item.id);
    if (idName !== null) {
      targetScope.bindings.set(idName, { kind: "mutable", initExpr: init, scope });
    } else {
      bindPatternOpaque(item.id, targetScope);
    }
  }
}

function populateStatementListScope(
  statements: readonly unknown[],
  scope: ScopeFrame,
  fileModule: string,
  isProgramRoot: boolean,
): void {
  for (const rawStmt of statements) {
    if (!isAstNode(rawStmt)) continue;
    const stmt =
      (rawStmt.type === "ExportNamedDeclaration" || rawStmt.type === "ExportDefaultDeclaration") &&
      isAstNode(rawStmt.declaration)
        ? rawStmt.declaration
        : rawStmt;

    if (stmt.type === "VariableDeclaration") {
      bindVariableDeclaration(stmt, scope);
      continue;
    }
    if (stmt.type === "FunctionDeclaration") {
      const name = identifierName(stmt.id);
      if (name !== null) {
        if (
          isProgramRoot &&
          fileModule === NOTIFICATIONS_EVENTS_MODULE &&
          (name === "registerActivityEvents" || name === "emit" || name === "emitNotice")
        ) {
          scope.bindings.set(name, {
            kind: "selfExport",
            module: NOTIFICATIONS_EVENTS_MODULE,
            exported: name,
          });
        } else {
          scope.bindings.set(name, { kind: "opaque" });
        }
      }
      continue;
    }
    if (stmt.type === "ClassDeclaration" || stmt.type === "TSEnumDeclaration") {
      const name = identifierName(stmt.id);
      if (name !== null) {
        scope.bindings.set(name, { kind: "opaque" });
      }
      continue;
    }
    if (stmt.type === "TSModuleDeclaration" && stmt.declare !== true) {
      const name = identifierName(stmt.id);
      if (name !== null) {
        scope.bindings.set(name, { kind: "opaque" });
      }
    }
  }
}

function resolveExpression(
  node: unknown,
  scope: ScopeFrame,
  allowMutableInit: boolean,
  visited = new Set<object>(),
): ScopedValue | null {
  const unwrapped = unwrapExpression(node);
  const ident = identifierName(unwrapped);
  if (ident === null) {
    return { node: unwrapped, scope };
  }
  const binding = lookupScope(scope, ident);
  if (binding === undefined) {
    return { node: unwrapped, scope };
  }
  if (visited.has(binding)) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(binding);

  switch (binding.kind) {
    case "const":
      return resolveExpression(binding.expr, binding.scope, allowMutableInit, nextVisited);
    case "mutable":
      if (!allowMutableInit || binding.initExpr === undefined) return null;
      return resolveExpression(binding.initExpr, binding.scope, allowMutableInit, nextVisited);
    case "destructured": {
      const resolvedSrc = resolveExpression(
        binding.sourceExpr,
        binding.scope,
        allowMutableInit,
        nextVisited,
      );
      if (
        resolvedSrc !== null &&
        isAstNode(resolvedSrc.node) &&
        resolvedSrc.node.type === "ObjectExpression"
      ) {
        const propLookup = objectPropertyLookup(
          resolvedSrc.node,
          binding.prop,
          resolvedSrc.scope,
          nextVisited,
        );
        if (propLookup.kind === "static") {
          return resolveExpression(
            propLookup.value,
            propLookup.scope,
            allowMutableInit,
            nextVisited,
          );
        }
      }
      return null;
    }
    case "import":
    case "selfExport":
      return { node: unwrapped, scope };
    case "opaque":
      return null;
    default: {
      const exhaustive: never = binding;
      throw new Error(`unexpected scope binding: ${String(exhaustive)}`);
    }
  }
}

function resolveStaticString(
  node: unknown,
  scope: ScopeFrame,
  visited = new Set<object>(),
): string | null {
  const resolved = resolveExpression(node, scope, false, visited);
  if (resolved === null) return null;
  return stringLiteralValue(resolved.node);
}

function resolveCanonicalMember(
  base: CanonicalRef,
  prop: string,
  exportGraph: ReadonlyMap<string, ModuleExports>,
): CanonicalRef | null {
  if (base.exported === "*") {
    return resolveCanonicalSymbol(base.module, prop, exportGraph);
  }
  if (
    base.module === NOTIFICATIONS_REGISTRY_MODULE &&
    base.exported === "defaultActivityRegistry" &&
    prop === "register"
  ) {
    return { module: NOTIFICATIONS_EVENTS_MODULE, exported: "registerActivityEvents" };
  }
  return null;
}

function resolveCanonicalRef(
  node: unknown,
  scope: ScopeFrame,
  exportGraph: ReadonlyMap<string, ModuleExports>,
  visited = new Set<object>(),
): CanonicalRef | null {
  const unwrapped = unwrapExpression(node);
  const ident = identifierName(unwrapped);
  if (ident !== null) {
    const binding = lookupScope(scope, ident);
    if (binding === undefined || visited.has(binding)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(binding);

    switch (binding.kind) {
      case "import":
        switch (binding.binding.kind) {
          case "named":
            return resolveCanonicalSymbol(
              binding.binding.source,
              binding.binding.imported,
              exportGraph,
            );
          case "namespace":
            return { module: binding.binding.source, exported: "*" };
          case "default":
            return resolveCanonicalSymbol(binding.binding.source, "default", exportGraph);
          default: {
            const exhaustive: never = binding.binding;
            throw new Error(`unexpected import binding: ${String(exhaustive)}`);
          }
        }
      case "selfExport":
        return { module: binding.module, exported: binding.exported };
      case "const":
        return resolveCanonicalRef(binding.expr, binding.scope, exportGraph, nextVisited);
      case "destructured": {
        const base = resolveCanonicalRef(
          binding.sourceExpr,
          binding.scope,
          exportGraph,
          nextVisited,
        );
        if (base === null) return null;
        return resolveCanonicalMember(base, binding.prop, exportGraph);
      }
      case "mutable":
      case "opaque":
        return null;
      default: {
        const exhaustive: never = binding;
        throw new Error(`unexpected scope binding: ${String(exhaustive)}`);
      }
    }
  }

  if (isAstNode(unwrapped) && unwrapped.type === "MemberExpression") {
    const prop =
      unwrapped.computed === true
        ? resolveStaticString(unwrapped.property, scope, visited)
        : propertyName(unwrapped.property, false);
    if (prop === null) return null;
    const base = resolveCanonicalRef(unwrapped.object, scope, exportGraph, visited);
    if (base === null) return null;
    return resolveCanonicalMember(base, prop, exportGraph);
  }

  return null;
}

function resolveNotificationsCallee(
  callee: unknown,
  scope: ScopeFrame,
  exportGraph: ReadonlyMap<string, ModuleExports>,
): NotificationsCalleeKind | null {
  const ref = resolveCanonicalRef(callee, scope, exportGraph);
  if (ref === null || ref.module !== NOTIFICATIONS_EVENTS_MODULE) return null;
  if (
    ref.exported === "registerActivityEvents" ||
    ref.exported === "emit" ||
    ref.exported === "emitNotice"
  ) {
    return ref.exported;
  }
  return null;
}

function resolveVocabularyTuple(
  arg: unknown,
  scope: ScopeFrame,
  exportGraph: ReadonlyMap<string, ModuleExports>,
  tuples: ReadonlyMap<string, ReadonlySet<string>>,
): VocabularyTupleRef | null {
  const ref = resolveCanonicalRef(arg, scope, exportGraph);
  if (ref === null || ref.module !== VOCABULARIES_MODULE) return null;
  const values = tuples.get(ref.exported);
  if (values === undefined) return null;
  return { name: ref.exported, values };
}

function resolveStrictArrayElements(
  node: unknown,
  scope: ScopeFrame,
  visited = new Set<object>(),
): readonly ScopedValue[] | null {
  const resolved = resolveExpression(node, scope, false, visited);
  if (
    resolved === null ||
    !isAstNode(resolved.node) ||
    resolved.node.type !== "ArrayExpression" ||
    !Array.isArray(resolved.node.elements)
  ) {
    return null;
  }
  if (visited.has(resolved.node)) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(resolved.node);

  const elements: ScopedValue[] = [];
  for (const el of resolved.node.elements) {
    if (isAstNode(el) && el.type === "SpreadElement") {
      const nested = resolveStrictArrayElements(el.argument, resolved.scope, nextVisited);
      if (nested === null) return null;
      elements.push(...nested);
      continue;
    }
    elements.push({ node: el, scope: resolved.scope });
  }
  return elements;
}

function collectEmitObjectCandidates(
  node: unknown,
  scope: ScopeFrame,
  exportGraph: ReadonlyMap<string, ModuleExports>,
  visited = new Set<object>(),
): readonly { readonly node: AstNode; readonly scope: ScopeFrame }[] {
  const resolved = resolveExpression(node, scope, true, visited);
  if (resolved === null || !isAstNode(resolved.node)) return [];
  if (visited.has(resolved.node)) return [];
  const nextVisited = new Set(visited);
  nextVisited.add(resolved.node);

  switch (resolved.node.type) {
    case "ObjectExpression":
      return [{ node: resolved.node, scope: resolved.scope }];
    case "ArrayExpression": {
      if (!Array.isArray(resolved.node.elements)) return [];
      const out: { readonly node: AstNode; readonly scope: ScopeFrame }[] = [];
      for (const el of resolved.node.elements) {
        if (isAstNode(el) && el.type === "SpreadElement") {
          out.push(
            ...collectEmitObjectCandidates(el.argument, resolved.scope, exportGraph, nextVisited),
          );
          continue;
        }
        out.push(...collectEmitObjectCandidates(el, resolved.scope, exportGraph, nextVisited));
      }
      return out;
    }
    case "ConditionalExpression":
      return [
        ...collectEmitObjectCandidates(
          resolved.node.consequent,
          resolved.scope,
          exportGraph,
          nextVisited,
        ),
        ...collectEmitObjectCandidates(
          resolved.node.alternate,
          resolved.scope,
          exportGraph,
          nextVisited,
        ),
      ];
    case "LogicalExpression":
      return [
        ...collectEmitObjectCandidates(
          resolved.node.left,
          resolved.scope,
          exportGraph,
          nextVisited,
        ),
        ...collectEmitObjectCandidates(
          resolved.node.right,
          resolved.scope,
          exportGraph,
          nextVisited,
        ),
      ];
    case "CallExpression": {
      const ref = resolveCanonicalRef(resolved.node.callee, resolved.scope, exportGraph);
      if (
        ref !== null &&
        ref.module === DB_EVENTS_MODULE &&
        ref.exported === "joinTransactionUpdatedEvents" &&
        Array.isArray(resolved.node.arguments)
      ) {
        return collectEmitObjectCandidates(
          resolved.node.arguments[0],
          resolved.scope,
          exportGraph,
          nextVisited,
        );
      }
      return [];
    }
    default:
      return [];
  }
}

function objectPropertyLookup(
  obj: AstNode,
  key: string,
  scope: ScopeFrame,
  visited = new Set<object>(),
): ObjectPropertyLookup {
  if (!Array.isArray(obj.properties) || visited.has(obj)) return { kind: "absent" };
  const nextVisited = new Set(visited);
  nextVisited.add(obj);

  let state: ObjectPropertyLookup = { kind: "absent" };
  let sawTargetKey = false;

  for (const prop of obj.properties) {
    if (!isAstNode(prop)) continue;
    if (prop.type === "SpreadElement") {
      const spreadResolved = resolveExpression(prop.argument, scope, false, nextVisited);
      if (
        spreadResolved !== null &&
        isAstNode(spreadResolved.node) &&
        spreadResolved.node.type === "ObjectExpression"
      ) {
        const nested = objectPropertyLookup(
          spreadResolved.node,
          key,
          spreadResolved.scope,
          nextVisited,
        );
        if (nested.kind === "static") {
          sawTargetKey = true;
          state = nested;
        } else if (nested.kind === "dynamic") {
          sawTargetKey = true;
          state = { kind: "dynamic" };
        }
      } else if (sawTargetKey) {
        state = { kind: "dynamic" };
      }
      continue;
    }
    if (prop.type !== "Property") continue;
    const propKey =
      prop.computed === true
        ? resolveStaticString(prop.key, scope, nextVisited)
        : propertyName(prop.key, false);
    if (propKey === null) {
      if (sawTargetKey) {
        state = { kind: "dynamic" };
      }
      continue;
    }
    if (propKey === key) {
      sawTargetKey = true;
      state = { kind: "static", value: prop.value, scope };
    }
  }
  return state;
}

function walkNodeWithScope(
  node: unknown,
  scope: ScopeFrame,
  fileModule: string,
  insideOwnRegisterWrapper: boolean,
  onVisit: (astNode: AstNode, nodeScope: ScopeFrame, inOwnRegisterWrapper: boolean) => void,
): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      walkNodeWithScope(item, scope, fileModule, insideOwnRegisterWrapper, onVisit);
    }
    return;
  }
  if (!isAstNode(node)) return;

  if (
    node.type.startsWith("TS") &&
    !VALUE_WRAPPING_TS_NODES.has(node.type) &&
    !EXECUTABLE_TS_CONTAINER_NODES.has(node.type)
  ) {
    return;
  }
  if (
    (node.type === "TSModuleDeclaration" || node.type === "TSEnumDeclaration") &&
    node.declare === true
  ) {
    return;
  }

  onVisit(node, scope, insideOwnRegisterWrapper);

  if (node.type === "Program" && Array.isArray(node.body)) {
    populateStatementListScope(node.body, scope, fileModule, true);
    for (const stmt of node.body) {
      walkNodeWithScope(stmt, scope, fileModule, insideOwnRegisterWrapper, onVisit);
    }
    return;
  }

  if (
    (node.type === "BlockStatement" || node.type === "TSModuleBlock") &&
    Array.isArray(node.body)
  ) {
    const childScope = createChildScope(scope, false);
    populateStatementListScope(node.body, childScope, fileModule, false);
    for (const stmt of node.body) {
      walkNodeWithScope(stmt, childScope, fileModule, insideOwnRegisterWrapper, onVisit);
    }
    return;
  }

  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  ) {
    const fnScope = createChildScope(scope, true);
    if (node.type === "FunctionExpression") {
      const fnName = identifierName(node.id);
      if (fnName !== null) {
        fnScope.bindings.set(fnName, { kind: "opaque" });
      }
    }
    if (Array.isArray(node.params)) {
      for (const param of node.params) {
        bindPatternOpaque(param, fnScope);
      }
    }
    const nextInWrapper =
      insideOwnRegisterWrapper ||
      (fileModule === NOTIFICATIONS_EVENTS_MODULE &&
        node.type === "FunctionDeclaration" &&
        identifierName(node.id) === "registerActivityEvents");
    if (Array.isArray(node.params)) {
      walkNodeWithScope(node.params, fnScope, fileModule, nextInWrapper, onVisit);
    }
    walkNodeWithScope(node.body, fnScope, fileModule, nextInWrapper, onVisit);
    return;
  }

  if (node.type === "CatchClause") {
    const catchScope = createChildScope(scope, false);
    bindPatternOpaque(node.param, catchScope);
    walkNodeWithScope(node.body, catchScope, fileModule, insideOwnRegisterWrapper, onVisit);
    return;
  }

  if (
    node.type === "ForStatement" ||
    node.type === "ForInStatement" ||
    node.type === "ForOfStatement"
  ) {
    const loopScope = createChildScope(scope, false);
    const head = node.type === "ForStatement" ? node.init : node.left;
    if (isAstNode(head) && head.type === "VariableDeclaration") {
      bindVariableDeclaration(head, loopScope);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "type" || TYPE_CHILD_KEYS.has(key)) continue;
      walkNodeWithScope(child, loopScope, fileModule, insideOwnRegisterWrapper, onVisit);
    }
    return;
  }

  if (node.type === "SwitchStatement") {
    walkNodeWithScope(node.discriminant, scope, fileModule, insideOwnRegisterWrapper, onVisit);
    if (Array.isArray(node.cases)) {
      const switchScope = createChildScope(scope, false);
      for (const switchCase of node.cases) {
        if (isAstNode(switchCase) && Array.isArray(switchCase.consequent)) {
          populateStatementListScope(switchCase.consequent, switchScope, fileModule, false);
        }
      }
      walkNodeWithScope(node.cases, switchScope, fileModule, insideOwnRegisterWrapper, onVisit);
    }
    return;
  }

  for (const [key, child] of Object.entries(node)) {
    if (key === "type" || TYPE_CHILD_KEYS.has(key)) continue;
    if (typeof child === "object" && child !== null) {
      walkNodeWithScope(child, scope, fileModule, insideOwnRegisterWrapper, onVisit);
    }
  }
}

function checkContextMapStatus(docs: Docs): string[] {
  const text = docs.get(CONTEXT_MAP);
  if (text === undefined) return [`${CONTEXT_MAP}: the file is missing`];
  try {
    const { offset, lines } = sectionAt(text, /^## 5\. Boundary rules/, CONTEXT_MAP);
    const table = findTable(lines, ["Rule id", "Status"], CONTEXT_MAP);
    const row = table.rows.find(
      (candidate) => cell(table, candidate, "Rule id", CONTEXT_MAP) === "`events-are-catalogued`",
    );
    if (row === undefined) {
      return [`${CONTEXT_MAP}: §5 Boundary rules has no row for \`events-are-catalogued\``];
    }
    const status = cell(table, row, "Status", CONTEXT_MAP);
    if (status !== "active · B07") {
      return [
        `${CONTEXT_MAP}:${offset + row.index + 1}: events-are-catalogued Status is "${status}"; expected "active · B07"`,
      ];
    }
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

export function checkEventsCatalogued(input: EventsCataloguedInput): string[] {
  const problems: string[] = [];

  const eventsText = input.docs.get(EVENTS_DOC);
  if (eventsText === undefined) {
    return [`${EVENTS_DOC}: the file is missing`];
  }
  if (input.vocabulariesSource === undefined) {
    return [`${VOCABULARIES_FILE}: the file is missing`];
  }

  problems.push(...checkContextMapStatus(input.docs));

  const catalogue = parseEventsCatalogue(eventsText);
  problems.push(...catalogue.problems);

  const vocab = parseVocabularyActivityTuples(input.vocabulariesSource);
  problems.push(...vocab.problems);

  const sortedSources = [...input.sources.entries()].sort(([a], [b]) => a.localeCompare(b));
  type ParsedFile = {
    readonly file: string;
    readonly fileModule: string;
    readonly content: string;
    readonly program: unknown;
    readonly imports: ReadonlyMap<string, ImportBinding>;
  };

  const parsedFiles: ParsedFile[] = [];
  const exportGraph = new Map<string, ModuleExports>();

  for (const [file, content] of sortedSources) {
    const fileModule = stripTsExtension(file);
    const parsed = parseSource(file, content);
    if (parsed.errors.length > 0) {
      problems.push(`${file}:1: failed to parse TypeScript file`);
      continue;
    }
    const imports = collectModuleImports(file, parsed.program);
    exportGraph.set(fileModule, collectModuleExports(file, parsed.program, imports));
    parsedFiles.push({ file, fileModule, content, program: parsed.program, imports });
  }

  for (const { file, fileModule, content, program, imports } of parsedFiles) {
    if (fileModule === NOTIFICATIONS_REGISTRY_MODULE) {
      continue;
    }

    const rootScope = createRootScope();
    for (const [localName, binding] of imports) {
      rootScope.bindings.set(localName, { kind: "import", binding });
    }

    let registerCallsInFile = 0;

    walkNodeWithScope(program, rootScope, fileModule, false, (node, scope, inOwnWrapper) => {
      if (node.type === "ImportExpression") {
        const dynSource = resolveStaticString(node.source, scope);
        if (dynSource !== null) {
          const target = resolveImportTarget(file, dynSource);
          if (targetTouchesNotifications(target, exportGraph)) {
            const line = nodeLine(content, node, 1);
            problems.push(
              `${file}:${line}: dynamic import() of notifications events/registry is not statically inspectable`,
            );
          }
        }
        return;
      }

      if (node.type === "TSImportEqualsDeclaration") {
        const ref = node.moduleReference;
        if (isAstNode(ref) && ref.type === "TSExternalModuleReference") {
          const rawSpec = stringLiteralValue(ref.expression);
          if (rawSpec !== null) {
            const target = resolveImportTarget(file, rawSpec);
            if (targetTouchesNotifications(target, exportGraph)) {
              const line = nodeLine(content, node, 1);
              problems.push(
                `${file}:${line}: dynamic require() of notifications events/registry is not statically inspectable`,
              );
            }
          }
        }
        return;
      }

      if (node.type !== "CallExpression") return;

      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const callLine = nodeLine(content, node, 1);

      const directCalleeIdent = identifierName(node.callee);
      if (directCalleeIdent === "require" && lookupScope(scope, "require") === undefined) {
        const reqSpec = resolveStaticString(args[0], scope);
        if (reqSpec !== null) {
          const target = resolveImportTarget(file, reqSpec);
          if (targetTouchesNotifications(target, exportGraph)) {
            problems.push(
              `${file}:${callLine}: dynamic require() of notifications events/registry is not statically inspectable`,
            );
          }
        }
        return;
      }

      if (inOwnWrapper) {
        return;
      }

      const calleeKind = resolveNotificationsCallee(node.callee, scope, exportGraph);
      if (calleeKind === null) return;

      switch (calleeKind) {
        case "registerActivityEvents": {
          registerCallsInFile += 1;
          const tupleRef = resolveVocabularyTuple(args[0], scope, exportGraph, vocab.tuples);
          if (tupleRef === null) {
            problems.push(
              `${file}:${callLine}: registerActivityEvents() must pass an exported *_ACTIVITY_TYPES tuple from ${VOCABULARIES_FILE}`,
            );
          }

          const registrationNodes = resolveStrictArrayElements(args[1], scope);
          if (registrationNodes === null) {
            problems.push(
              `${file}:${callLine}: registerActivityEvents() registrations must be statically inspectable`,
            );
            return;
          }
          if (registrationNodes.length === 0) {
            problems.push(
              `${file}:${callLine}: registerActivityEvents() registrations must be a non-empty static array`,
            );
            return;
          }

          for (const regItem of registrationNodes) {
            const resolvedReg = resolveExpression(regItem.node, regItem.scope, false);
            const regLine = nodeLine(content, resolvedReg?.node, callLine);
            if (
              resolvedReg === null ||
              !isAstNode(resolvedReg.node) ||
              resolvedReg.node.type !== "ObjectExpression"
            ) {
              problems.push(
                `${file}:${regLine}: registerActivityEvents() entry must be an object literal`,
              );
              continue;
            }

            const eventLookup = objectPropertyLookup(resolvedReg.node, "event", resolvedReg.scope);
            const eventName =
              eventLookup.kind === "static"
                ? resolveStaticString(eventLookup.value, eventLookup.scope)
                : null;
            if (eventName === null) {
              problems.push(
                `${file}:${regLine}: registerActivityEvents() entry must declare a static string event name`,
              );
              continue;
            }

            const catalogEntry = catalogue.entries.get(eventName);
            if (catalogEntry === undefined) {
              problems.push(
                `${file}:${regLine}: registered event "${eventName}" has no row in ${EVENTS_DOC} §2`,
              );
            }

            const activitiesLookup = objectPropertyLookup(
              resolvedReg.node,
              "activities",
              resolvedReg.scope,
            );
            const activityNodes =
              activitiesLookup.kind === "static"
                ? resolveStrictArrayElements(activitiesLookup.value, activitiesLookup.scope)
                : null;
            if (activityNodes === null || activityNodes.length === 0) {
              problems.push(
                `${file}:${regLine}: registered event "${eventName}" must declare a static non-empty activities array`,
              );
              continue;
            }

            for (const specItem of activityNodes) {
              const resolvedSpec = resolveExpression(specItem.node, specItem.scope, false);
              const specLine = nodeLine(content, resolvedSpec?.node, regLine);
              if (
                resolvedSpec === null ||
                !isAstNode(resolvedSpec.node) ||
                resolvedSpec.node.type !== "ObjectExpression"
              ) {
                problems.push(
                  `${file}:${specLine}: activity spec for "${eventName}" must be an object literal`,
                );
                continue;
              }
              const typeLookup = objectPropertyLookup(
                resolvedSpec.node,
                "type",
                resolvedSpec.scope,
              );
              const typeName =
                typeLookup.kind === "static"
                  ? resolveStaticString(typeLookup.value, typeLookup.scope)
                  : null;
              if (typeName === null) {
                problems.push(
                  `${file}:${specLine}: activity spec for "${eventName}" must declare a static string type`,
                );
                continue;
              }
              if (!vocab.allTypes.has(typeName)) {
                problems.push(
                  `${file}:${specLine}: activity type "${typeName}" for "${eventName}" is listed in no activity-type tuple in ${VOCABULARIES_FILE}`,
                );
              } else if (tupleRef !== null && !tupleRef.values.has(typeName)) {
                problems.push(
                  `${file}:${specLine}: activity type "${typeName}" for "${eventName}" is not in ${tupleRef.name} of ${VOCABULARIES_FILE}`,
                );
              }
              if (catalogEntry !== undefined) {
                if (catalogEntry.activityTypes.size === 0) {
                  problems.push(
                    `${file}:${specLine}: event "${eventName}" registers activity "${typeName}", but ${EVENTS_DOC}:${catalogEntry.line} marks it as writing no Activity row`,
                  );
                } else if (!catalogEntry.activityTypes.has(typeName)) {
                  problems.push(
                    `${file}:${specLine}: activity type "${typeName}" for "${eventName}" is not listed in the Activity column of ${EVENTS_DOC}:${catalogEntry.line}`,
                  );
                }
              }
            }
          }
          return;
        }
        case "emit": {
          const firstArgStr = resolveStaticString(args[0], scope);
          if (firstArgStr !== null && !catalogue.entries.has(firstArgStr)) {
            problems.push(
              `${file}:${callLine}: emit() event "${firstArgStr}" has no row in ${EVENTS_DOC} §2`,
            );
          }

          const candidates = collectEmitObjectCandidates(args[2], scope, exportGraph);
          for (const candidate of candidates) {
            const itemLine = nodeLine(content, candidate.node, callLine);
            const eventLookup = objectPropertyLookup(candidate.node, "event", candidate.scope);
            switch (eventLookup.kind) {
              case "absent":
                break;
              case "dynamic":
                problems.push(
                  `${file}:${itemLine}: emit() event literal must declare a static string event name`,
                );
                break;
              case "static": {
                const eventName = resolveStaticString(eventLookup.value, eventLookup.scope);
                if (eventName === null) {
                  problems.push(
                    `${file}:${itemLine}: emit() event literal must declare a static string event name`,
                  );
                } else if (!catalogue.entries.has(eventName)) {
                  problems.push(
                    `${file}:${itemLine}: emit() event "${eventName}" has no row in ${EVENTS_DOC} §2`,
                  );
                }
                break;
              }
              default: {
                const exhaustive: never = eventLookup;
                throw new Error(`unexpected object property lookup: ${String(exhaustive)}`);
              }
            }
          }
          return;
        }
        case "emitNotice": {
          const resolvedInput = resolveExpression(args[1], scope, true);
          if (
            resolvedInput !== null &&
            isAstNode(resolvedInput.node) &&
            resolvedInput.node.type === "ObjectExpression"
          ) {
            const typeLookup = objectPropertyLookup(
              resolvedInput.node,
              "type",
              resolvedInput.scope,
            );
            switch (typeLookup.kind) {
              case "absent":
                break;
              case "dynamic":
                problems.push(
                  `${file}:${callLine}: emitNotice() type must not be shadowed by a trailing dynamic spread or computed key`,
                );
                break;
              case "static": {
                const typeName = resolveStaticString(typeLookup.value, typeLookup.scope);
                if (typeName !== null) {
                  if (!vocab.allTypes.has(typeName)) {
                    problems.push(
                      `${file}:${callLine}: emitNotice() activity type "${typeName}" is listed in no activity-type tuple in ${VOCABULARIES_FILE}`,
                    );
                  }
                  if (!catalogue.allActivityTypes.has(typeName)) {
                    problems.push(
                      `${file}:${callLine}: emitNotice() activity type "${typeName}" is not listed in ${EVENTS_DOC} §2`,
                    );
                  }
                }
                break;
              }
              default: {
                const exhaustive: never = typeLookup;
                throw new Error(`unexpected object property lookup: ${String(exhaustive)}`);
              }
            }
          }
          return;
        }
        default: {
          const exhaustive: never = calleeKind;
          throw new Error(`unexpected notifications callee kind: ${String(exhaustive)}`);
        }
      }
    });

    if (
      SERVICE_EVENTS_FILE.test(file) &&
      fileModule !== NOTIFICATIONS_EVENTS_MODULE &&
      registerCallsInFile === 0
    ) {
      problems.push(`${file}:1: service events file contains no registerActivityEvents() call`);
    }
  }

  return problems;
}

function isScannedSource(file: string): boolean {
  if (!file.startsWith("apps/") && !file.startsWith("packages/")) return false;
  if (!SOURCE_FILE_EXT.test(file)) return false;
  if (TEST_FILE_PATTERN.test(file)) return false;
  return true;
}

function isRegularFile(fullPath: string): boolean {
  return lstatSync(fullPath, { throwIfNoEntry: false })?.isFile() === true;
}

export function readEventsCataloguedInput(
  root = REPO_ROOT,
  tree = readTree(root),
): EventsCataloguedInput {
  let vocabulariesSource: string | undefined;
  const vocabPath = join(root, VOCABULARIES_FILE);
  if (tree.files.includes(VOCABULARIES_FILE) && isRegularFile(vocabPath)) {
    vocabulariesSource = readFileSync(vocabPath, "utf8");
  }
  const sources = new Map<string, string>();
  for (const file of tree.files) {
    if (!isScannedSource(file)) continue;
    const fullPath = join(root, file);
    if (!isRegularFile(fullPath)) continue;
    sources.set(file, readFileSync(fullPath, "utf8"));
  }
  return { docs: tree.docs, vocabulariesSource, sources };
}
