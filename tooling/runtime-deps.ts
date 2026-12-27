import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";

import { parseSync } from "oxc-parser";

export const REPO_ROOT = resolve(import.meta.dir, "..");

export const VIRTUAL_MODULE_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  "apps/docs": ["fumadocs-mdx:collections"],
};

export interface WorkspaceManifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

export interface WorkspaceSourceFile {
  readonly path: string;
  readonly content: string;
}

export interface WorkspaceRuntimeInput {
  readonly workspaceDir: string;
  readonly manifest: WorkspaceManifest;
  readonly files: readonly WorkspaceSourceFile[];
  readonly pathAliases?: readonly string[];
}

export type RuntimeDepFailureKind =
  | "dev_dependency_only"
  | "undeclared_dependency"
  | "dynamic_specifier"
  | "parse_error"
  | "missing_manifest"
  | "invalid_manifest";

export interface RuntimeDepViolation {
  readonly kind: RuntimeDepFailureKind;
  readonly workspaceDir: string;
  readonly file: string;
  readonly specifier?: string;
  readonly packageName?: string;
  readonly message: string;
}

export type RuntimeDepsVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly violations: readonly RuntimeDepViolation[] };

type RequireLoaderKind = "require" | "import.meta.require";

export type RuntimeLoaderKind = "import" | RequireLoaderKind;

export type RuntimeSpecifierEntry =
  | { readonly kind: "exact"; readonly value: string }
  | { readonly kind: "prefix"; readonly value: string; readonly loader: RuntimeLoaderKind }
  | { readonly kind: "unresolvable"; readonly loader: RuntimeLoaderKind };

type ExtractSpecifiersResult =
  | { readonly ok: true; readonly entries: readonly RuntimeSpecifierEntry[] }
  | { readonly ok: false; readonly errors: readonly string[] };

type SpecifierCandidate =
  | { readonly kind: "exact"; readonly value: string }
  | { readonly kind: "prefix"; readonly value: string };

interface ExprResolution {
  readonly candidates: readonly SpecifierCandidate[];
  readonly hasUnresolvable: boolean;
}

type RuntimeValue = RequireLoaderKind | "createRequire" | "import.meta" | "node:module";

type RuntimeValues = ReadonlySet<RuntimeValue>;

interface RuntimeValueQuery {
  readonly known: Map<Binding, Set<RuntimeValue>>;
  readonly visited: Set<Binding>;
  grew: boolean;
}

interface PropertyStep {
  readonly key: unknown;
  readonly computed: boolean;
}

interface ValueSource {
  readonly init: unknown;
  readonly path: readonly PropertyStep[];
  readonly scope: Scope;
}

interface Binding {
  readonly sources: readonly ValueSource[];
  readonly constant: boolean;
}

interface PatternContext {
  readonly target: Scope;
  readonly lexical: Scope;
  readonly constant: boolean;
  readonly visitExpression?: (expression: unknown) => void;
}

interface Scope {
  readonly parent: Scope | null;
  readonly bindings: Map<string, Binding>;
}

type AstNode = { readonly type?: unknown; readonly [key: string]: unknown };

const MAX_SPECIFIER_CANDIDATES = 32;
const NO_RUNTIME_VALUES: RuntimeValues = new Set();
const NODE_MODULE_SPECIFIERS = new Set(["module", "node:module"]);
const NODE_MODULE_SELF_EXPORTS = new Set(["default", "Module"]);
const TSCONFIG_EXPORT_CONDITIONS = new Set(["require", "types", "node", "default"]);
const DEFAULT_EXPORT_STEP: PropertyStep = {
  key: { type: "Identifier", name: "default" },
  computed: false,
};

const WORKSPACE_GROUPS = ["apps", "packages"] as const;
const WORKSPACE_SRC_PREFIX = /^(?:apps|packages)\/[^/]+\/src\//;
const WORKSPACE_SRC_TEST_DIR = /^(?:apps|packages)\/[^/]+\/src\/test\//;
const RUNTIME_SOURCE_EXTENSION = /\.(?:[mc]?[jt]s|[jt]sx)$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
const TEST_OR_STORY_FILE = /(?:\.(?:test|test-d|spec|stories)|_test)\.(?:[mc]?[jt]s|[jt]sx)$/;
const SKIPPED_DIR_SEGMENTS = new Set(["node_modules", ".next", ".turbo", "dist", "__tests__"]);
const NODE_MODULES_TARGET = /(?:^|[\\/])node_modules(?:[\\/]|$)/;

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

const VAR_SCOPE_BOUNDARIES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "StaticBlock",
  "TSModuleDeclaration",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNode(value: unknown): value is AstNode {
  return isRecord(value);
}

function createScope(parent: Scope | null): Scope {
  return { parent, bindings: new Map() };
}

function lookupBinding(scope: Scope, name: string): Binding | undefined {
  let current: Scope | null = scope;
  while (current !== null) {
    const found = current.bindings.get(name);
    if (found !== undefined) return found;
    current = current.parent;
  }
  return undefined;
}

function declareBinding(
  scope: Scope,
  name: string,
  sources: readonly ValueSource[],
  constant: boolean,
): void {
  const existing = scope.bindings.get(name);
  scope.bindings.set(
    name,
    existing === undefined
      ? { sources, constant }
      : { sources: [...existing.sources, ...sources], constant: false },
  );
}

function declareIdentifier(
  id: unknown,
  scope: Scope,
  sources: readonly ValueSource[] = [],
  constant = false,
): void {
  if (isNode(id) && id.type === "Identifier" && typeof id.name === "string") {
    declareBinding(scope, id.name, sources, constant);
  }
}

function bindPattern(
  pattern: unknown,
  sources: readonly ValueSource[],
  context: PatternContext,
): void {
  if (!isNode(pattern)) return;
  switch (pattern.type) {
    case "Identifier": {
      declareIdentifier(pattern, context.target, sources, context.constant);
      break;
    }
    case "RestElement": {
      bindPattern(pattern.argument, [], context);
      break;
    }
    case "AssignmentPattern": {
      context.visitExpression?.(pattern.right);
      const fallback: ValueSource = { init: pattern.right, path: [], scope: context.lexical };
      bindPattern(pattern.left, [...sources, fallback], { ...context, constant: false });
      break;
    }
    case "TSParameterProperty": {
      bindPattern(pattern.parameter, sources, context);
      break;
    }
    case "ArrayPattern": {
      if (Array.isArray(pattern.elements)) {
        for (const element of pattern.elements) {
          bindPattern(element, [], context);
        }
      }
      break;
    }
    case "ObjectPattern": {
      if (Array.isArray(pattern.properties)) {
        for (const prop of pattern.properties) {
          if (!isNode(prop)) continue;
          if (prop.type === "RestElement") {
            bindPattern(prop.argument, sources, { ...context, constant: false });
          } else if (prop.type === "Property") {
            const step: PropertyStep = { key: prop.key, computed: prop.computed === true };
            if (step.computed) context.visitExpression?.(step.key);
            const propertySources = sources.map((source) => ({
              ...source,
              path: [...source.path, step],
            }));
            bindPattern(prop.value, propertySources, context);
          }
        }
      }
      break;
    }
    default:
      break;
  }
}

function bindDeclarators(declaration: AstNode, target: Scope, lexical: Scope): void {
  const decls = Array.isArray(declaration.declarations) ? declaration.declarations : [];
  for (const decl of decls) {
    if (!isNode(decl) || decl.type !== "VariableDeclarator") continue;
    const hasInit = decl.init !== null && decl.init !== undefined;
    bindPattern(decl.id, hasInit ? [{ init: decl.init, path: [], scope: lexical }] : [], {
      target,
      lexical,
      constant: declaration.kind === "const" && hasInit,
    });
  }
}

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

function nextInTypeContext(parent: AstNode, key: string, parentInType: boolean): boolean {
  if (parentInType) return true;
  if (parent.declare === true) return true;
  if (TYPE_CHILD_KEYS.has(key)) return true;
  const parentType = typeof parent.type === "string" ? parent.type : "";
  if (parentType.startsWith("TS") && !isExecutableTsValueEdge(parent, parentType, key)) {
    return true;
  }
  return false;
}

function hoistVars(node: unknown, targetScope: Scope, lexicalScope: Scope): void {
  if (Array.isArray(node)) {
    for (const item of node) hoistVars(item, targetScope, lexicalScope);
    return;
  }
  if (!isNode(node)) return;
  if (node.declare === true) return;
  const nodeType = typeof node.type === "string" ? node.type : "";
  if (VAR_SCOPE_BOUNDARIES.has(nodeType)) return;
  if (nodeType === "VariableDeclaration" && node.kind === "var") {
    bindDeclarators(node, targetScope, lexicalScope);
    return;
  }
  const childScope = openLexicalScope(node, lexicalScope);
  for (const [key, child] of Object.entries(node)) {
    if (key === "type" || TYPE_CHILD_KEYS.has(key)) continue;
    if (typeof child === "object" && child !== null) {
      if (nodeType.startsWith("TS") && !isExecutableTsValueEdge(node, nodeType, key)) continue;
      hoistVars(child, targetScope, childScope);
    }
  }
}

function importSpecifierPath(spec: AstNode): readonly PropertyStep[] {
  switch (spec.type) {
    case "ImportSpecifier":
      return [{ key: spec.imported, computed: false }];
    case "ImportDefaultSpecifier":
      return [DEFAULT_EXPORT_STEP];
    default:
      return [];
  }
}

function collectDirectDeclaration(node: AstNode, scope: Scope): void {
  if (node.declare === true) return;
  switch (node.type) {
    case "VariableDeclaration": {
      if (node.kind !== "var") bindDeclarators(node, scope, scope);
      break;
    }
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration": {
      declareIdentifier(node.id, scope);
      break;
    }
    case "ImportDeclaration": {
      if (node.importKind === "type") return;
      const specs = Array.isArray(node.specifiers) ? node.specifiers : [];
      for (const spec of specs) {
        if (!isNode(spec) || spec.importKind === "type") continue;
        const source: ValueSource = { init: node, path: importSpecifierPath(spec), scope };
        declareIdentifier(spec.local, scope, [source], true);
      }
      break;
    }
    case "TSImportEqualsDeclaration": {
      if (node.importKind === "type") return;
      const source: ValueSource = { init: node.moduleReference, path: [], scope };
      declareIdentifier(node.id, scope, [source], true);
      break;
    }
    case "ExportNamedDeclaration": {
      if (node.exportKind === "type") return;
      if (isNode(node.declaration)) {
        collectDirectDeclaration(node.declaration, scope);
      }
      break;
    }
    case "ExportDefaultDeclaration": {
      if (
        isNode(node.declaration) &&
        (node.declaration.type === "FunctionDeclaration" ||
          node.declaration.type === "ClassDeclaration")
      ) {
        collectDirectDeclaration(node.declaration, scope);
      }
      break;
    }
    default:
      break;
  }
}

function collectStatementListBindings(statements: unknown, scope: Scope): void {
  if (!Array.isArray(statements)) return;
  for (const stmt of statements) {
    if (isNode(stmt)) {
      collectDirectDeclaration(stmt, scope);
    }
  }
}

function openLexicalScope(node: AstNode, parent: Scope): Scope {
  const scope = createScope(parent);
  switch (node.type) {
    case "BlockStatement": {
      collectStatementListBindings(node.body, scope);
      return scope;
    }
    case "SwitchStatement": {
      const cases = Array.isArray(node.cases) ? node.cases : [];
      for (const switchCase of cases) {
        if (isNode(switchCase)) collectStatementListBindings(switchCase.consequent, scope);
      }
      return scope;
    }
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement": {
      const head = node.type === "ForStatement" ? node.init : node.left;
      if (isNode(head)) collectDirectDeclaration(head, scope);
      return scope;
    }
    case "CatchClause": {
      bindPattern(node.param, [], { target: scope, lexical: scope, constant: false });
      return scope;
    }
    default:
      return parent;
  }
}

function declareVarScope(statements: unknown, scope: Scope): void {
  hoistVars(statements, scope, scope);
  collectStatementListBindings(statements, scope);
}

function openFunctionBodyScope(statements: unknown, paramScope: Scope): Scope {
  const bodyFunctions = createScope(null);
  for (const stmt of Array.isArray(statements) ? statements : []) {
    if (isNode(stmt) && stmt.type === "FunctionDeclaration" && isNode(stmt.body)) {
      collectDirectDeclaration(stmt, bodyFunctions);
    }
  }
  const inherited = [...paramScope.bindings].filter(([name]) => !bodyFunctions.bindings.has(name));
  const bodyScope: Scope = { parent: paramScope, bindings: new Map(inherited) };
  declareVarScope(statements, bodyScope);
  return bodyScope;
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

function deduplicateCandidates(candidates: readonly SpecifierCandidate[]): SpecifierCandidate[] {
  const seen = new Set<string>();
  const unique: SpecifierCandidate[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.kind}:${candidate.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(candidate);
  }
  return unique;
}

function concatResolutions(left: ExprResolution, right: ExprResolution): ExprResolution {
  const combined: SpecifierCandidate[] = [];
  let hasUnresolvable = left.hasUnresolvable;

  for (const lhs of left.candidates) {
    if (lhs.kind === "prefix") {
      combined.push(lhs);
      continue;
    }
    for (const rhs of right.candidates) {
      combined.push({ kind: rhs.kind, value: lhs.value + rhs.value });
    }
    if (right.hasUnresolvable) {
      combined.push({ kind: "prefix", value: lhs.value });
    }
  }

  const deduped = deduplicateCandidates(combined);
  if (deduped.length > MAX_SPECIFIER_CANDIDATES) {
    return { candidates: [], hasUnresolvable: true };
  }
  if (deduped.length === 0 && !hasUnresolvable) {
    hasUnresolvable = true;
  }
  return { candidates: deduped, hasUnresolvable };
}

function extractCookedQuasi(node: unknown): string | null {
  if (isNode(node) && isNode(node.value) && typeof node.value.cooked === "string") {
    return node.value.cooked;
  }
  return null;
}

function resolveExpressionSpecifiers(
  node: unknown,
  scope: Scope,
  visiting: ReadonlySet<Binding>,
): ExprResolution {
  const unwrapped = unwrapExpression(node);
  if (!isNode(unwrapped)) {
    return { candidates: [], hasUnresolvable: true };
  }

  switch (unwrapped.type) {
    case "Literal": {
      if (typeof unwrapped.value === "string") {
        return {
          candidates: [{ kind: "exact", value: unwrapped.value }],
          hasUnresolvable: false,
        };
      }
      return { candidates: [], hasUnresolvable: true };
    }
    case "Identifier": {
      if (typeof unwrapped.name !== "string") {
        return { candidates: [], hasUnresolvable: true };
      }
      const binding = lookupBinding(scope, unwrapped.name);
      if (binding === undefined || !binding.constant || visiting.has(binding)) {
        return { candidates: [], hasUnresolvable: true };
      }
      const [source] = binding.sources;
      if (source === undefined || source.path.length > 0) {
        return { candidates: [], hasUnresolvable: true };
      }
      return resolveExpressionSpecifiers(source.init, source.scope, new Set(visiting).add(binding));
    }
    case "TemplateLiteral": {
      const quasis = unwrapped.quasis;
      const expressions = unwrapped.expressions;
      if (
        !Array.isArray(quasis) ||
        !Array.isArray(expressions) ||
        quasis.length !== expressions.length + 1
      ) {
        return { candidates: [], hasUnresolvable: true };
      }
      const first = extractCookedQuasi(quasis[0]);
      if (first === null) {
        return { candidates: [], hasUnresolvable: true };
      }
      let current: ExprResolution = {
        candidates: [{ kind: "exact", value: first }],
        hasUnresolvable: false,
      };
      for (let i = 0; i < expressions.length; i += 1) {
        const nextQuasi = extractCookedQuasi(quasis[i + 1]);
        if (nextQuasi === null) {
          return { candidates: [], hasUnresolvable: true };
        }
        const exprRes = resolveExpressionSpecifiers(expressions[i], scope, visiting);
        current = concatResolutions(current, exprRes);
        current = concatResolutions(current, {
          candidates: [{ kind: "exact", value: nextQuasi }],
          hasUnresolvable: false,
        });
      }
      return current;
    }
    case "BinaryExpression": {
      if (unwrapped.operator !== "+") {
        return { candidates: [], hasUnresolvable: true };
      }
      const leftRes = resolveExpressionSpecifiers(unwrapped.left, scope, visiting);
      const rightRes = resolveExpressionSpecifiers(unwrapped.right, scope, visiting);
      return concatResolutions(leftRes, rightRes);
    }
    case "ConditionalExpression": {
      const consequent = resolveExpressionSpecifiers(unwrapped.consequent, scope, visiting);
      const alternate = resolveExpressionSpecifiers(unwrapped.alternate, scope, visiting);
      const combined = deduplicateCandidates([...consequent.candidates, ...alternate.candidates]);
      if (combined.length > MAX_SPECIFIER_CANDIDATES) {
        return { candidates: [], hasUnresolvable: true };
      }
      return {
        candidates: combined,
        hasUnresolvable: consequent.hasUnresolvable || alternate.hasUnresolvable,
      };
    }
    case "LogicalExpression": {
      if (unwrapped.operator !== "||" && unwrapped.operator !== "??") {
        return { candidates: [], hasUnresolvable: true };
      }
      const leftRes = resolveExpressionSpecifiers(unwrapped.left, scope, visiting);
      const rightRes = resolveExpressionSpecifiers(unwrapped.right, scope, visiting);
      const combined = deduplicateCandidates([...leftRes.candidates, ...rightRes.candidates]);
      if (combined.length > MAX_SPECIFIER_CANDIDATES) {
        return { candidates: [], hasUnresolvable: true };
      }
      return {
        candidates: combined,
        hasUnresolvable: leftRes.hasUnresolvable || rightRes.hasUnresolvable,
      };
    }
    default:
      return { candidates: [], hasUnresolvable: true };
  }
}

function isImportMetaNode(node: unknown): boolean {
  const unwrapped = unwrapExpression(node);
  return (
    isNode(unwrapped) &&
    unwrapped.type === "MetaProperty" &&
    isNode(unwrapped.meta) &&
    unwrapped.meta.type === "Identifier" &&
    unwrapped.meta.name === "import" &&
    isNode(unwrapped.property) &&
    unwrapped.property.type === "Identifier" &&
    unwrapped.property.name === "meta"
  );
}

function possibleStrings(node: unknown, scope: Scope): readonly string[] {
  const { candidates } = resolveExpressionSpecifiers(node, scope, new Set());
  return candidates.flatMap((candidate) => (candidate.kind === "exact" ? [candidate.value] : []));
}

function possiblePropertyNames(step: PropertyStep, scope: Scope): readonly string[] {
  if (step.computed) return possibleStrings(step.key, scope);
  if (!isNode(step.key)) return [];
  const name = step.key.type === "Identifier" ? step.key.name : step.key.value;
  return typeof name === "string" ? [name] : [];
}

function readRuntimeProperty(owner: RuntimeValue, name: string): RuntimeValue | null {
  switch (owner) {
    case "import.meta":
      return name === "require" ? "import.meta.require" : null;
    case "node:module":
      if (name === "createRequire") return "createRequire";
      return NODE_MODULE_SELF_EXPORTS.has(name) ? "node:module" : null;
    case "createRequire":
    case "require":
    case "import.meta.require":
      return null;
    default: {
      const exhaustive: never = owner;
      throw new Error(`Unhandled runtime value: ${String(exhaustive)}`);
    }
  }
}

function readRuntimeProperties(
  owners: RuntimeValues,
  step: PropertyStep,
  scope: Scope,
): RuntimeValues {
  const values = new Set<RuntimeValue>();
  if (owners.size === 0) return values;
  for (const name of possiblePropertyNames(step, scope)) {
    for (const owner of owners) {
      const value = readRuntimeProperty(owner, name);
      if (value !== null) values.add(value);
    }
  }
  return values;
}

function isRequireLoader(value: RuntimeValue): value is RequireLoaderKind {
  return value === "require" || value === "import.meta.require";
}

function evaluateBinding(binding: Binding, query: RuntimeValueQuery): RuntimeValues {
  const values = query.known.get(binding) ?? new Set<RuntimeValue>();
  if (query.visited.has(binding)) return values;
  query.visited.add(binding);
  query.known.set(binding, values);

  const previousSize = values.size;
  for (const source of binding.sources) {
    let resolved = evaluateRuntimeValues(source.init, source.scope, query);
    for (const step of source.path) {
      resolved = readRuntimeProperties(resolved, step, source.scope);
    }
    for (const value of resolved) values.add(value);
  }
  if (values.size > previousSize) query.grew = true;
  return values;
}

function evaluateCall(call: AstNode, scope: Scope, query: RuntimeValueQuery): RuntimeValues {
  const callees = evaluateRuntimeValues(call.callee, scope, query);
  const values = new Set<RuntimeValue>();
  if (callees.has("createRequire")) values.add("require");
  if ([...callees].some(isRequireLoader) && Array.isArray(call.arguments)) {
    for (const value of nodeModuleFrom(call.arguments[0], scope)) values.add(value);
  }
  return values;
}

function nodeModuleFrom(source: unknown, scope: Scope): RuntimeValues {
  return possibleStrings(source, scope).some((value) => NODE_MODULE_SPECIFIERS.has(value))
    ? new Set(["node:module"])
    : NO_RUNTIME_VALUES;
}

function evaluateRuntimeValues(
  node: unknown,
  scope: Scope,
  query: RuntimeValueQuery,
): RuntimeValues {
  if (isImportMetaNode(node)) return new Set(["import.meta"]);
  const value = unwrapExpression(node);
  if (!isNode(value)) return NO_RUNTIME_VALUES;

  const eitherOf = (left: unknown, right: unknown): RuntimeValues =>
    new Set([
      ...evaluateRuntimeValues(left, scope, query),
      ...evaluateRuntimeValues(right, scope, query),
    ]);

  switch (value.type) {
    case "Identifier": {
      if (typeof value.name !== "string") return NO_RUNTIME_VALUES;
      const binding = lookupBinding(scope, value.name);
      if (binding !== undefined) return evaluateBinding(binding, query);
      return value.name === "require" ? new Set(["require"]) : NO_RUNTIME_VALUES;
    }
    case "MemberExpression": {
      const step: PropertyStep = { key: value.property, computed: value.computed === true };
      return readRuntimeProperties(evaluateRuntimeValues(value.object, scope, query), step, scope);
    }
    case "TSQualifiedName": {
      const step: PropertyStep = { key: value.right, computed: false };
      return readRuntimeProperties(evaluateRuntimeValues(value.left, scope, query), step, scope);
    }
    case "CallExpression":
      return evaluateCall(value, scope, query);
    case "ImportDeclaration":
    case "ImportExpression":
      return nodeModuleFrom(value.source, scope);
    case "TSExternalModuleReference":
      return nodeModuleFrom(value.expression, scope);
    case "AwaitExpression":
      return evaluateRuntimeValues(value.argument, scope, query);
    case "ConditionalExpression":
      return eitherOf(value.consequent, value.alternate);
    case "LogicalExpression":
      return eitherOf(value.left, value.right);
    case "SequenceExpression":
      return Array.isArray(value.expressions)
        ? evaluateRuntimeValues(value.expressions.at(-1), scope, query)
        : NO_RUNTIME_VALUES;
    default:
      return NO_RUNTIME_VALUES;
  }
}

function resolveRuntimeValues(node: unknown, scope: Scope): RuntimeValues {
  const known = new Map<Binding, Set<RuntimeValue>>();
  while (true) {
    const query: RuntimeValueQuery = { known, visited: new Set(), grew: false };
    const values = evaluateRuntimeValues(node, scope, query);
    if (!query.grew) return values;
  }
}

function parserLangForFile(filePath: string): "ts" | "tsx" | "js" | "jsx" {
  if (filePath.endsWith(".tsx")) return "tsx";
  if (filePath.endsWith(".jsx")) return "jsx";
  if (/\.(?:js|mjs|cjs)$/.test(filePath)) return "js";
  return "ts";
}

function parserSourceTypeForFile(filePath: string): "commonjs" | "module" {
  if (/\.(?:cjs|cts)$/.test(filePath)) return "commonjs";
  return "module";
}

export function isRuntimeSourceFile(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/");
  if (!WORKSPACE_SRC_PREFIX.test(normalized)) return false;
  if (!RUNTIME_SOURCE_EXTENSION.test(normalized)) return false;
  if (DECLARATION_FILE.test(normalized)) return false;
  if (TEST_OR_STORY_FILE.test(normalized)) return false;
  if (WORKSPACE_SRC_TEST_DIR.test(normalized)) return false;
  const segments = normalized.split("/");
  return !segments.some((segment) => SKIPPED_DIR_SEGMENTS.has(segment));
}

export function extractRuntimeImportSpecifiers(
  filePath: string,
  content: string,
): ExtractSpecifiersResult {
  const parsed = parseSync(filePath, content, {
    lang: parserLangForFile(filePath),
    sourceType: parserSourceTypeForFile(filePath),
    preserveParens: false,
  });
  if (parsed.errors.length > 0) {
    return {
      ok: false,
      errors: parsed.errors.map((error) => error.message),
    };
  }

  const exactSpecifiers = new Set<string>();
  const prefixSpecifiers = new Map<string, RuntimeLoaderKind>();
  const unresolvableLoaders = new Set<RuntimeLoaderKind>();

  function recordDynamicExpression(expr: unknown, scope: Scope, loader: RuntimeLoaderKind): void {
    const resolved = resolveExpressionSpecifiers(expr, scope, new Set());
    for (const candidate of resolved.candidates) {
      if (candidate.kind === "exact") {
        exactSpecifiers.add(candidate.value);
      } else if (!prefixSpecifiers.has(candidate.value)) {
        prefixSpecifiers.set(candidate.value, loader);
      }
    }
    if (resolved.hasUnresolvable) {
      unresolvableLoaders.add(loader);
    }
  }

  function recordStaticSource(sourceNode: unknown): void {
    const unwrapped = unwrapExpression(sourceNode);
    if (isNode(unwrapped) && unwrapped.type === "Literal" && typeof unwrapped.value === "string") {
      exactSpecifiers.add(unwrapped.value);
    }
  }

  function walkChildren(
    node: AstNode,
    scope: Scope,
    inTypeContext: boolean,
    skipKeys?: ReadonlySet<string>,
  ): void {
    for (const [key, child] of Object.entries(node)) {
      if (key === "type" || (skipKeys !== undefined && skipKeys.has(key))) continue;
      if (typeof child === "object" && child !== null) {
        walkValue(child, scope, nextInTypeContext(node, key, inTypeContext));
      }
    }
  }

  let parameterClosures: (() => void)[] | null = null;

  function walkParameters(params: unknown, paramScope: Scope, inTypeContext: boolean): void {
    const closures: (() => void)[] = [];
    parameterClosures = closures;
    for (const param of Array.isArray(params) ? params : []) {
      bindPattern(param, [], {
        target: paramScope,
        lexical: paramScope,
        constant: false,
        visitExpression: (expression) => walkValue(expression, paramScope, inTypeContext),
      });
    }
    parameterClosures = null;
    for (const walkClosure of closures) walkClosure();
  }

  function walkValue(value: unknown, scope: Scope, inTypeContext: boolean): void {
    if (Array.isArray(value)) {
      for (const item of value) {
        walkValue(item, scope, inTypeContext);
      }
      return;
    }
    if (!isNode(value)) return;

    if (!inTypeContext) {
      switch (value.type) {
        case "ImportDeclaration": {
          if (value.importKind !== "type") {
            const specs = Array.isArray(value.specifiers) ? value.specifiers : [];
            const hasValueSpecifier =
              specs.length === 0 ||
              specs.some((spec) => isNode(spec) && spec.importKind !== "type");
            if (hasValueSpecifier) {
              recordStaticSource(value.source);
            }
          }
          break;
        }
        case "ExportNamedDeclaration": {
          if (value.exportKind !== "type" && value.source !== null && value.source !== undefined) {
            const specs = Array.isArray(value.specifiers) ? value.specifiers : [];
            const hasValueSpecifier =
              specs.length === 0 ||
              specs.some((spec) => isNode(spec) && spec.exportKind !== "type");
            if (hasValueSpecifier) {
              recordStaticSource(value.source);
            }
          }
          break;
        }
        case "ExportAllDeclaration": {
          if (value.exportKind !== "type") {
            recordStaticSource(value.source);
          }
          break;
        }
        case "ImportExpression": {
          recordDynamicExpression(value.source, scope, "import");
          break;
        }
        case "TSImportEqualsDeclaration": {
          if (
            value.importKind !== "type" &&
            value.declare !== true &&
            isNode(value.moduleReference) &&
            value.moduleReference.type === "TSExternalModuleReference"
          ) {
            recordStaticSource(value.moduleReference.expression);
          }
          break;
        }
        case "CallExpression": {
          const loader = [...resolveRuntimeValues(value.callee, scope)].find(isRequireLoader);
          if (loader !== undefined) {
            if (Array.isArray(value.arguments) && value.arguments.length >= 1) {
              recordDynamicExpression(value.arguments[0], scope, loader);
            } else {
              unresolvableLoaders.add(loader);
            }
          }
          break;
        }
        default:
          break;
      }
    }

    switch (value.type) {
      case "Program": {
        const programScope = createScope(null);
        declareVarScope(value.body, programScope);
        walkChildren(value, programScope, inTypeContext);
        return;
      }
      case "BlockStatement":
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement":
      case "CatchClause": {
        walkChildren(value, openLexicalScope(value, scope), inTypeContext);
        return;
      }
      case "TSModuleBlock":
      case "StaticBlock": {
        const varScope = createScope(scope);
        declareVarScope(value.body, varScope);
        walkChildren(value, varScope, inTypeContext);
        return;
      }
      case "SwitchStatement": {
        walkValue(
          value.discriminant,
          scope,
          nextInTypeContext(value, "discriminant", inTypeContext),
        );
        const switchScope = openLexicalScope(value, scope);
        walkChildren(value, switchScope, inTypeContext, new Set(["discriminant"]));
        return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        if (parameterClosures !== null) {
          parameterClosures.push(() => walkValue(value, scope, inTypeContext));
          return;
        }
        const paramScope = createScope(scope);
        if (value.type === "FunctionExpression") declareIdentifier(value.id, paramScope);
        for (const param of Array.isArray(value.params) ? value.params : []) {
          if (isNode(param)) walkValue(param.decorators, scope, inTypeContext);
        }
        walkParameters(value.params, paramScope, inTypeContext);

        const bodyInTypeContext = nextInTypeContext(value, "body", inTypeContext);
        if (isNode(value.body) && value.body.type === "BlockStatement") {
          const bodyScope = openFunctionBodyScope(value.body.body, paramScope);
          walkChildren(value.body, bodyScope, bodyInTypeContext);
        } else {
          walkValue(value.body, paramScope, bodyInTypeContext);
        }
        return;
      }
      case "ClassBody": {
        if (parameterClosures !== null) {
          parameterClosures.push(() => walkValue(value, scope, inTypeContext));
          return;
        }
        walkChildren(value, scope, inTypeContext);
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        walkValue(value.decorators, scope, nextInTypeContext(value, "decorators", inTypeContext));
        walkValue(value.superClass, scope, nextInTypeContext(value, "superClass", inTypeContext));
        let classScope = scope;
        if (
          value.type === "ClassExpression" &&
          isNode(value.id) &&
          value.id.type === "Identifier" &&
          typeof value.id.name === "string"
        ) {
          classScope = createScope(scope);
          declareIdentifier(value.id, classScope);
        }
        walkChildren(value, classScope, inTypeContext, new Set(["decorators", "superClass"]));
        return;
      }
      default:
        walkChildren(value, scope, inTypeContext);
    }
  }

  walkValue(parsed.program, createScope(null), false);

  const entries: RuntimeSpecifierEntry[] = [];
  for (const value of [...exactSpecifiers].sort((a, b) => a.localeCompare(b))) {
    entries.push({ kind: "exact", value });
  }
  for (const [value, loader] of [...prefixSpecifiers.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    entries.push({ kind: "prefix", value, loader });
  }
  for (const loader of [...unresolvableLoaders].sort((a, b) => a.localeCompare(b))) {
    entries.push({ kind: "unresolvable", loader });
  }

  return { ok: true, entries };
}

function stripQueryAndHash(specifier: string): string {
  return specifier.split(/[?#]/, 1)[0] ?? specifier;
}

function isAllowedVirtualModule(workspaceDir: string, specifier: string): boolean {
  const allowed = VIRTUAL_MODULE_ALLOWLIST[workspaceDir] ?? [];
  return allowed.some((prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`));
}

function isAllowedVirtualModulePrefix(workspaceDir: string, prefixValue: string): boolean {
  const allowed = VIRTUAL_MODULE_ALLOWLIST[workspaceDir] ?? [];
  return allowed.some((prefix) => prefixValue.startsWith(`${prefix}/`));
}

function isBuiltinSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith("node:") ||
    specifier === "bun" ||
    specifier.startsWith("bun:") ||
    isBuiltin(specifier)
  );
}

function matchesPathAliasExact(clean: string, pathAliases: readonly string[]): boolean {
  for (const pattern of pathAliases) {
    const starIndex = pattern.indexOf("*");
    if (starIndex !== -1) {
      if (starIndex === 0 || pattern.indexOf("*", starIndex + 1) !== -1) continue;
      const prefix = pattern.slice(0, starIndex);
      const suffix = pattern.slice(starIndex + 1);
      if (
        clean.startsWith(prefix) &&
        clean.endsWith(suffix) &&
        clean.length >= prefix.length + suffix.length
      ) {
        return true;
      }
      continue;
    }
    if (pattern.endsWith("/")) {
      if (clean.startsWith(pattern)) return true;
      continue;
    }
    if (clean === pattern) return true;
  }
  return false;
}

function matchesPathAliasPrefix(prefixValue: string, pathAliases: readonly string[]): boolean {
  for (const pattern of pathAliases) {
    const starIndex = pattern.indexOf("*");
    if (starIndex !== -1) {
      if (starIndex === 0 || pattern.indexOf("*", starIndex + 1) !== -1) continue;
      const prefix = pattern.slice(0, starIndex);
      const suffix = pattern.slice(starIndex + 1);
      if (suffix.length === 0 && prefixValue.startsWith(prefix)) {
        return true;
      }
      continue;
    }
    if (pattern.endsWith("/") && prefixValue.startsWith(pattern)) {
      return true;
    }
  }
  return false;
}

export function resolveExternalPackageName(
  workspaceDir: string,
  specifier: string,
  pathAliases: readonly string[] = [],
): string | null {
  const clean = stripQueryAndHash(specifier);
  if (
    clean === "." ||
    clean === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  ) {
    return null;
  }

  if (isBuiltinSpecifier(specifier)) return null;
  if (matchesPathAliasExact(clean, pathAliases)) return null;
  if (isAllowedVirtualModule(workspaceDir, clean)) return null;

  if (clean.startsWith("@")) {
    const parts = clean.split("/");
    const scope = parts[0] ?? "";
    const name = parts[1] ?? "";
    if (parts.length >= 2 && scope.length > 1 && name.length > 0) {
      return `${scope}/${name}`;
    }
    return clean;
  }
  return clean.split("/", 1)[0] ?? clean;
}

type PrefixResolution =
  { readonly resolved: true; readonly packageName: string | null } | { readonly resolved: false };

function resolveExternalPackagePrefix(
  workspaceDir: string,
  prefixValue: string,
  pathAliases: readonly string[],
): PrefixResolution {
  const queryIndex = prefixValue.search(/[?#]/);
  if (queryIndex !== -1) {
    if (queryIndex === 0) return { resolved: false };
    return {
      resolved: true,
      packageName: resolveExternalPackageName(workspaceDir, prefixValue, pathAliases),
    };
  }

  if (prefixValue.startsWith("./") || prefixValue.startsWith("../")) {
    return { resolved: true, packageName: null };
  }
  if (prefixValue.startsWith("node:") || prefixValue.startsWith("bun:")) {
    return { resolved: true, packageName: null };
  }
  if (matchesPathAliasPrefix(prefixValue, pathAliases)) {
    return { resolved: true, packageName: null };
  }
  if (isAllowedVirtualModulePrefix(workspaceDir, prefixValue)) {
    return { resolved: true, packageName: null };
  }

  if (prefixValue.startsWith("@")) {
    const parts = prefixValue.split("/");
    const scope = parts[0] ?? "";
    const name = parts[1] ?? "";
    if (parts.length >= 3 && scope.length > 1 && name.length > 0) {
      return { resolved: true, packageName: `${scope}/${name}` };
    }
    return { resolved: false };
  }

  const parts = prefixValue.split("/");
  const first = parts[0] ?? "";
  if (parts.length >= 2 && first.length > 0) {
    return { resolved: true, packageName: first };
  }
  return { resolved: false };
}

function recordPackageViolation(
  workspaceDir: string,
  filePath: string,
  specifier: string,
  packageName: string,
  runtimeDeps: ReadonlySet<string>,
  devDeps: ReadonlySet<string>,
  violations: RuntimeDepViolation[],
): void {
  if (runtimeDeps.has(packageName)) return;

  if (devDeps.has(packageName)) {
    violations.push({
      kind: "dev_dependency_only",
      workspaceDir,
      file: filePath,
      specifier,
      packageName,
      message: `${filePath}: runtime import "${specifier}" resolves to "${packageName}", which is declared only in ${workspaceDir}/package.json devDependencies`,
    });
  } else {
    violations.push({
      kind: "undeclared_dependency",
      workspaceDir,
      file: filePath,
      specifier,
      packageName,
      message: `${filePath}: runtime import "${specifier}" resolves to "${packageName}", which is missing from ${workspaceDir}/package.json dependencies and peerDependencies`,
    });
  }
}

export function verifyWorkspaceRuntimeDeps(
  workspaces: readonly WorkspaceRuntimeInput[],
): RuntimeDepsVerdict {
  const violations: RuntimeDepViolation[] = [];

  for (const workspace of workspaces) {
    const runtimeDeps = new Set<string>([
      ...Object.keys(workspace.manifest.dependencies ?? {}),
      ...Object.keys(workspace.manifest.peerDependencies ?? {}),
    ]);
    const devDeps = new Set<string>(Object.keys(workspace.manifest.devDependencies ?? {}));
    const pathAliases = workspace.pathAliases ?? [];

    for (const file of workspace.files) {
      if (!isRuntimeSourceFile(file.path)) continue;
      const extracted = extractRuntimeImportSpecifiers(file.path, file.content);
      if (!extracted.ok) {
        violations.push({
          kind: "parse_error",
          workspaceDir: workspace.workspaceDir,
          file: file.path,
          message: `${file.path}: failed to parse module (${extracted.errors.join("; ")})`,
        });
        continue;
      }

      for (const entry of extracted.entries) {
        switch (entry.kind) {
          case "exact": {
            const packageName = resolveExternalPackageName(
              workspace.workspaceDir,
              entry.value,
              pathAliases,
            );
            if (packageName === null) break;
            recordPackageViolation(
              workspace.workspaceDir,
              file.path,
              entry.value,
              packageName,
              runtimeDeps,
              devDeps,
              violations,
            );
            break;
          }
          case "prefix": {
            const resolved = resolveExternalPackagePrefix(
              workspace.workspaceDir,
              entry.value,
              pathAliases,
            );
            if (!resolved.resolved) {
              violations.push({
                kind: "dynamic_specifier",
                workspaceDir: workspace.workspaceDir,
                file: file.path,
                specifier: entry.value,
                message: `${file.path}: dynamic ${entry.loader}() prefix "${entry.value}" does not identify a relative path, built-in, configured alias, or complete package name`,
              });
              break;
            }
            if (resolved.packageName === null) break;
            recordPackageViolation(
              workspace.workspaceDir,
              file.path,
              entry.value,
              resolved.packageName,
              runtimeDeps,
              devDeps,
              violations,
            );
            break;
          }
          case "unresolvable": {
            violations.push({
              kind: "dynamic_specifier",
              workspaceDir: workspace.workspaceDir,
              file: file.path,
              message: `${file.path}: dynamic ${entry.loader}() specifier cannot be statically resolved`,
            });
            break;
          }
          default: {
            const exhaustive: never = entry;
            throw new Error(`Unhandled entry kind: ${JSON.stringify(exhaustive)}`);
          }
        }
      }
    }
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

function stripJsoncCommentsAndTrailingCommas(text: string): string {
  let noComments = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? "";
    const next = text[i + 1] ?? "";

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    noComments += ch;
    i += 1;
  }

  let out = "";
  inString = false;
  escaped = false;
  for (let j = 0; j < noComments.length; j += 1) {
    const ch = noComments[j] ?? "";
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < noComments.length && /\s/.test(noComments[k] ?? "")) {
        k += 1;
      }
      const lookahead = noComments[k];
      if (lookahead === "}" || lookahead === "]") {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function isExistingFile(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readJsoncRecord(filePath: string): Record<string, unknown> | null {
  if (!isExistingFile(filePath)) return null;
  try {
    const parsed: unknown = JSON.parse(
      stripJsoncCommentsAndTrailingCommas(readFileSync(filePath, "utf8").replace(/^\uFEFF/, "")),
    );
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function findTsconfigFile(targets: readonly string[]): string | null {
  return targets.find((target) => target.endsWith(".json") && isExistingFile(target)) ?? null;
}

function resolveTsconfigDirectory(dir: string): string | null {
  const targets: string[] = [];
  const declared = readJsoncRecord(join(dir, "package.json"))?.tsconfig;
  if (typeof declared === "string") {
    const target = join(dir, declared);
    targets.push(target, `${target}.json`, join(target, "tsconfig.json"));
  }
  return findTsconfigFile([...targets, join(dir, "tsconfig.json")]);
}

function listExportTargets(entry: unknown): readonly string[] {
  if (typeof entry === "string") return entry.startsWith("./") ? [entry] : [];
  if (Array.isArray(entry)) return entry.flatMap(listExportTargets);
  if (!isRecord(entry)) return [];
  return Object.entries(entry).flatMap(([condition, nested]) =>
    TSCONFIG_EXPORT_CONDITIONS.has(condition) ? listExportTargets(nested) : [],
  );
}

function resolveExportTargets(packageExports: unknown, subpath: string): readonly string[] {
  const hasSubpaths =
    isRecord(packageExports) && Object.keys(packageExports).some((key) => key.startsWith("."));
  const table = hasSubpaths ? packageExports : { ".": packageExports };
  if (Object.hasOwn(table, subpath)) return listExportTargets(table[subpath]);

  let bestPrefixLength = 0;
  let bestSuffixLength = 0;
  let targets: readonly string[] = [];
  for (const [key, entry] of Object.entries(table)) {
    const [prefix, suffix, extra] = key.split("*");
    if (!prefix || suffix === undefined || extra !== undefined) continue;
    if (prefix.length < bestPrefixLength) continue;
    if (prefix.length === bestPrefixLength && suffix.length <= bestSuffixLength) continue;
    if (subpath.length < prefix.length + suffix.length) continue;
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
    bestPrefixLength = prefix.length;
    bestSuffixLength = suffix.length;
    targets = listExportTargets(entry).map((target) => target.replaceAll("*", () => matched));
  }
  return targets;
}

function resolvePackageTsconfig(packageDir: string, subpath: string): string | null {
  const packageExports = readJsoncRecord(join(packageDir, "package.json"))?.exports;
  if (packageExports !== undefined && packageExports !== null) {
    const targets = resolveExportTargets(packageExports, subpath === "" ? "." : `./${subpath}`);
    return findTsconfigFile(targets.map((target) => join(packageDir, target)));
  }
  const entry = join(packageDir, subpath);
  return findTsconfigFile([entry, `${entry}.json`]) ?? resolveTsconfigDirectory(entry);
}

function ancestorDirectories(startDir: string): readonly string[] {
  const dirs = [startDir];
  for (let dir = startDir; dirname(dir) !== dir; dir = dirname(dir)) dirs.push(dirname(dir));
  return dirs;
}

function resolveTsconfigExtendsTarget(fromFile: string, specifier: string): string | null {
  const fromDir = dirname(fromFile);
  if (/^(?:\.{1,2})?\//.test(specifier)) {
    const target = resolve(fromDir, specifier);
    if (isExistingFile(target)) return target;
    return target.endsWith(".json") ? null : findTsconfigFile([`${target}.json`]);
  }
  if (specifier === "." || specifier === "..") {
    return resolveTsconfigDirectory(resolve(fromDir, specifier));
  }

  const segments = specifier.split("/");
  const nameLength = specifier.startsWith("@") ? 2 : 1;
  const packageName = segments.slice(0, nameLength).join("/");
  const subpath = segments.slice(nameLength).join("/");
  if (packageName === "") return null;

  const ancestors = ancestorDirectories(fromDir);
  const ownPackageDir = ancestors.find((dir) => isExistingFile(join(dir, "package.json")));
  if (ownPackageDir !== undefined) {
    const own = readJsoncRecord(join(ownPackageDir, "package.json"));
    if (own?.name === packageName && own.exports !== undefined && own.exports !== null) {
      const found = resolvePackageTsconfig(ownPackageDir, subpath);
      if (found !== null) return found;
    }
  }
  for (const dir of ancestors) {
    const found = resolvePackageTsconfig(join(dir, "node_modules", packageName), subpath);
    if (found !== null) return realpathSync(found);
  }
  return null;
}

function readEffectiveTsconfigPaths(configPath: string, results: Map<string, unknown>): unknown {
  if (results.has(configPath)) return results.get(configPath);
  results.set(configPath, undefined);

  const config = readJsoncRecord(configPath);
  if (config === null) return undefined;

  let effective: unknown;
  const { compilerOptions } = config;
  if (isRecord(compilerOptions) && Object.hasOwn(compilerOptions, "paths")) {
    effective = compilerOptions.paths;
  } else {
    const parents: readonly unknown[] = Array.isArray(config.extends)
      ? config.extends
      : [config.extends];
    for (const parent of parents) {
      if (typeof parent !== "string") continue;
      const target = resolveTsconfigExtendsTarget(configPath, parent);
      if (target === null) continue;
      const inherited = readEffectiveTsconfigPaths(target, results);
      if (inherited !== undefined) effective = inherited;
    }
  }
  results.set(configPath, effective);
  return effective;
}

function readWorkspacePathAliases(root: string, workspaceDir: string): readonly string[] {
  const paths = readEffectiveTsconfigPaths(resolve(root, workspaceDir, "tsconfig.json"), new Map());
  if (!isRecord(paths)) return [];

  const aliases: string[] = [];
  for (const [pattern, rawTargets] of Object.entries(paths)) {
    if (pattern.length === 0 || pattern.startsWith("*")) continue;
    if (!Array.isArray(rawTargets) || rawTargets.length === 0) continue;
    const allLocalStrings = rawTargets.every(
      (target) =>
        typeof target === "string" && target.length > 0 && !NODE_MODULES_TARGET.test(target),
    );
    if (allLocalStrings) aliases.push(pattern);
  }
  return aliases.sort((a, b) => a.localeCompare(b));
}

function parseDependencyMap(
  raw: unknown,
  field: string,
  manifestPath: string,
  workspaceDir: string,
  violations: RuntimeDepViolation[],
): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    violations.push({
      kind: "invalid_manifest",
      workspaceDir,
      file: manifestPath,
      message: `${manifestPath}: "${field}" must be a JSON object`,
    });
    return undefined;
  }
  const map: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") {
      violations.push({
        kind: "invalid_manifest",
        workspaceDir,
        file: manifestPath,
        message: `${manifestPath}: ${field}["${key}"] must be a string`,
      });
      continue;
    }
    map[key] = value;
  }
  return map;
}

function readWorkspaceManifest(
  root: string,
  workspaceDir: string,
  violations: RuntimeDepViolation[],
): WorkspaceManifest | null {
  const manifestRelPath = `${workspaceDir}/package.json`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(root, manifestRelPath), "utf8"));
  } catch {
    violations.push({
      kind: "invalid_manifest",
      workspaceDir,
      file: manifestRelPath,
      message: `${manifestRelPath}: not readable as JSON`,
    });
    return null;
  }
  if (!isRecord(parsed)) {
    violations.push({
      kind: "invalid_manifest",
      workspaceDir,
      file: manifestRelPath,
      message: `${manifestRelPath}: not a JSON object`,
    });
    return null;
  }

  return {
    name: typeof parsed.name === "string" ? parsed.name : undefined,
    dependencies: parseDependencyMap(
      parsed.dependencies,
      "dependencies",
      manifestRelPath,
      workspaceDir,
      violations,
    ),
    peerDependencies: parseDependencyMap(
      parsed.peerDependencies,
      "peerDependencies",
      manifestRelPath,
      workspaceDir,
      violations,
    ),
    devDependencies: parseDependencyMap(
      parsed.devDependencies,
      "devDependencies",
      manifestRelPath,
      workspaceDir,
      violations,
    ),
  };
}

function collectWorkspaceRuntimeFiles(root: string, workspaceDir: string): WorkspaceSourceFile[] {
  const srcDir = join(root, workspaceDir, "src");
  if (!existsSync(srcDir)) return [];
  try {
    if (!statSync(srcDir).isDirectory()) return [];
  } catch {
    return [];
  }

  const files: WorkspaceSourceFile[] = [];
  function walk(currentDir: string): void {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name);
      const relPath = relative(root, fullPath).split(sep).join("/");
      if (entry.isDirectory()) {
        if (SKIPPED_DIR_SEGMENTS.has(entry.name)) continue;
        if (WORKSPACE_SRC_TEST_DIR.test(`${relPath}/`)) continue;
        walk(fullPath);
        continue;
      }
      if (!isRuntimeSourceFile(relPath)) continue;
      files.push({
        path: relPath,
        content: readFileSync(fullPath, "utf8"),
      });
    }
  }
  walk(srcDir);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function checkRepositoryRuntimeDeps(root: string = REPO_ROOT): RuntimeDepsVerdict {
  const manifestViolations: RuntimeDepViolation[] = [];
  const workspaces: WorkspaceRuntimeInput[] = [];

  for (const group of WORKSPACE_GROUPS) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    const entries = readdirSync(groupDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const name of entries) {
      const workspaceDir = `${group}/${name}`;
      const files = collectWorkspaceRuntimeFiles(root, workspaceDir);
      if (!isExistingFile(join(root, workspaceDir, "package.json"))) {
        if (files.length > 0) {
          manifestViolations.push({
            kind: "missing_manifest",
            workspaceDir,
            file: `${workspaceDir}/package.json`,
            message: `${workspaceDir}/package.json: missing manifest for workspace with runtime source files under ${workspaceDir}/src`,
          });
        }
        continue;
      }
      const manifest = readWorkspaceManifest(root, workspaceDir, manifestViolations);
      if (manifest === null) continue;
      const pathAliases = readWorkspacePathAliases(root, workspaceDir);
      workspaces.push({ workspaceDir, manifest, files, pathAliases });
    }
  }

  const verified = verifyWorkspaceRuntimeDeps(workspaces);
  const allViolations = verified.ok
    ? manifestViolations
    : [...manifestViolations, ...verified.violations];
  return allViolations.length === 0 ? { ok: true } : { ok: false, violations: allViolations };
}
