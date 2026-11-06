import { posix } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API, SymbolFlags } from "typescript/unstable/async";
import { createVirtualFileSystem } from "typescript/unstable/fs";
import { z } from "zod";
import { readTexts } from "./docs-check/read";
import { listFiles, REPO_ROOT } from "./never-name";

export type Sources = ReadonlyMap<string, string>;
export interface GateReport {
  readonly diagnostics: readonly string[];
  readonly pending: readonly string[];
}

export function gateExit(report: GateReport): number {
  return report.diagnostics.length === 0 ? 0 : 1;
}

export function repositorySources(root = REPO_ROOT): Sources {
  return readTexts(
    listFiles(root),
    (path) =>
      /\.(?:[cm]?[jt]sx?|sql|json|toml|md|ya?ml|template)$/.test(path) || /Dockerfile$/.test(path),
    root,
  );
}

export type Binding =
  | { readonly kind: "unbound" }
  | {
      readonly kind: "named-import";
      readonly id: number;
      readonly module: string;
      readonly name: string;
    }
  | {
      readonly kind: "parameter";
      readonly id: number;
      readonly declaration: ts.ParameterDeclaration;
    }
  | { readonly kind: "constant"; readonly id: number; readonly value: ts.Expression }
  | { readonly kind: "unsupported"; readonly id: number };

export interface SourceAnalysis {
  readonly diagnostics: readonly string[];
  readonly files: ReadonlyMap<string, ts.SourceFile>;
  readonly bindings: ReadonlyMap<ts.Identifier, Binding>;
}

export function binding(identifier: ts.Identifier, analysis: SourceAnalysis): Binding {
  const result = analysis.bindings.get(identifier);
  if (!result) throw new Error("missing extracted lexical binding");
  return result;
}

function declaredBinding(id: number, declarations: readonly (ts.Node | undefined)[]): Binding {
  const [declaration] = declarations;
  if (declarations.length !== 1 || !declaration) return { kind: "unsupported", id };
  if (ts.isImportSpecifier(declaration)) {
    const imported = declaration.parent.parent.parent;
    if (
      ts.isImportDeclaration(imported) &&
      ts.isStringLiteralLikeNode(imported.moduleSpecifier) &&
      imported.importClause?.phaseModifier === undefined &&
      !declaration.isTypeOnly
    )
      return {
        kind: "named-import",
        id,
        module: imported.moduleSpecifier.text,
        name: declaration.propertyName?.text ?? declaration.name.text,
      };
  }
  if (ts.isParameterDeclaration(declaration)) return { kind: "parameter", id, declaration };
  if (
    ts.isVariableDeclaration(declaration) &&
    ts.isIdentifier(declaration.name) &&
    declaration.initializer &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0
  )
    return { kind: "constant", id, value: declaration.initializer };
  return { kind: "unsupported", id };
}

function sourceProject(sources: Sources, paths: readonly string[]) {
  const root = "/nech-source";
  const configPath = `${root}/tsconfig.json`;
  const virtual = Object.fromEntries(
    paths.map((path) => [`${root}/${path}`, sources.get(path) ?? ""]),
  );
  virtual[configPath] = JSON.stringify({
    files: paths,
    compilerOptions: { noLib: true, noResolve: true, allowJs: true, jsx: "preserve" },
  });
  const api = new API({ cwd: root, fs: createVirtualFileSystem(virtual) });
  return { api, root, configPath };
}

async function sourceSyntax(sources: Sources): Promise<ReadonlyMap<string, ts.SourceFile>> {
  const paths = [...sources.keys()].filter(codeSource);
  if (paths.length === 0) return new Map();
  const { api, root, configPath } = sourceProject(sources, paths);
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [configPath] });
    try {
      const project = snapshot.getProject(configPath);
      if (!project) throw new Error("TypeScript did not open the syntax project");
      const parsed = new Map<string, ts.SourceFile>();
      for (const path of paths) {
        const file = await project.program.getSourceFile(`${root}/${path}`);
        if (!file) throw new Error(`TypeScript did not parse ${path}`);
        parsed.set(path, file);
      }
      return parsed;
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
}

function sourceRuntime(path: string): ResolutionRuntime {
  return /^apps\/(?:dashboard|website|docs)\//.test(path)
    ? "next"
    : path.startsWith("apps/jobs/")
      ? "bundled"
      : "bun";
}

export async function analyzedSources(
  sources: Sources,
  roots: readonly string[],
): Promise<SourceAnalysis> {
  const syntax = await sourceSyntax(sources);
  const queue = roots.map((path) => ({ path, runtime: sourceRuntime(path) }));
  const visited = new Set<string>();
  const selected = new Set<string>();
  const diagnostics: string[] = [];
  while (queue.length !== 0) {
    const edge = queue.shift();
    if (!edge) break;
    const key = `${edge.runtime}:${edge.path}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const file = syntax.get(edge.path);
    if (!file) throw new Error(`missing source syntax ${edge.path}`);
    selected.add(edge.path);
    for (const specifier of imports(file, "runtime")) {
      const resolution = resolveImport(edge.path, specifier, sources, edge.runtime);
      if (resolution.kind === "ambiguous") {
        diagnostics.push(`${edge.path}: import graph: ambiguous module resolution`);
        continue;
      }
      if (codeSource(resolution.path) && sources.has(resolution.path))
        queue.push({ path: resolution.path, runtime: edge.runtime });
    }
  }
  return boundSources(sources, [...selected], [...new Set(diagnostics)]);
}

async function boundSources(
  sources: Sources,
  paths: readonly string[],
  diagnostics: readonly string[],
): Promise<SourceAnalysis> {
  if (paths.length === 0) return { files: new Map(), bindings: new Map(), diagnostics };
  const { api, root, configPath } = sourceProject(sources, paths);
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [configPath] });
    try {
      const project = snapshot.getProject(configPath);
      if (!project) throw new Error("TypeScript did not open the source project");
      const parsed = new Map<string, ts.SourceFile>();
      for (const path of paths) {
        const file = await project.program.getSourceFile(`${root}/${path}`);
        if (!file) throw new Error(`TypeScript did not parse ${path}`);
        parsed.set(path, file);
      }
      const syntax = await project.program.getSyntacticDiagnostics();
      if (syntax.length !== 0) throw new Error("source analysis: TypeScript syntax errors");
      const identifiers: ts.Identifier[] = [];
      for (const file of parsed.values())
        walk(file, (node) => {
          if (ts.isIdentifier(node)) identifiers.push(node);
        });
      const symbols = await project.checker.getSymbolAtLocation(identifiers);
      if (symbols.length !== identifiers.length)
        throw new Error("incomplete compiler binding batch");
      const origins = new Map<number, Binding>();
      const unique = new Map(
        symbols.flatMap((symbol) => (symbol ? [[symbol.id, symbol] as const] : [])),
      );
      await Promise.all(
        [...unique.values()].map(async (symbol) => {
          const declarations = await Promise.all(
            symbol.declarations.map((handle) => handle.resolve()),
          );
          origins.set(symbol.id, declaredBinding(symbol.id, declarations));
        }),
      );
      const bindings = new Map<ts.Identifier, Binding>();
      for (const [index, identifier] of identifiers.entries()) {
        const symbol = symbols[index];
        const local =
          symbol && symbol.declarations.length === 0 && identifier.text === "globalThis"
            ? await project.checker.resolveName(
                identifier.text,
                SymbolFlags.Value | SymbolFlags.Alias,
                identifier,
                true,
              )
            : symbol;
        const origin = local ? origins.get(local.id) : ({ kind: "unbound" } as const);
        if (!origin) throw new Error("missing compiler binding origin");
        bindings.set(identifier, origin);
      }
      return { files: parsed, bindings, diagnostics };
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
}

export function functionScope(
  node: ts.Node,
): node is
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

export function owningFunction(node: ts.Node) {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (functionScope(current)) return current;
    current = current.parent;
  }
  return undefined;
}

function assignmentTargets(input: ts.Node): readonly ts.Node[] {
  const node = normalize(input);
  if (ts.isObjectLiteralExpression(node))
    return node.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) return assignmentTargets(property.initializer);
      if (ts.isShorthandPropertyAssignment(property)) return [property.name];
      if (ts.isSpreadAssignment(property)) return assignmentTargets(property.expression);
      return [property];
    });
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(assignmentTargets);
  if (ts.isSpreadElement(node)) return assignmentTargets(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return assignmentTargets(node.left);
  return ts.isOmittedExpression(node) ? [] : [node];
}

export function mutationTargets(node: ts.Node): readonly ts.Node[] {
  const targets: ts.Node[] = [];
  walk(node, (child) => {
    if (
      ts.isBinaryExpression(child) &&
      child.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      child.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      targets.push(...assignmentTargets(child.left));
    if (
      (ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)) &&
      (child.operator === ts.SyntaxKind.PlusPlusToken ||
        child.operator === ts.SyntaxKind.MinusMinusToken)
    )
      targets.push(...assignmentTargets(child.operand));
    if (ts.isDeleteExpression(child)) targets.push(...assignmentTargets(child.expression));
    if (
      (ts.isForOfStatement(child) || ts.isForInStatement(child)) &&
      !ts.isVariableDeclarationList(child.initializer)
    )
      targets.push(...assignmentTargets(child.initializer));
  });
  return targets;
}

export function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

export function normalize(node: ts.Expression): ts.Expression;
export function normalize(node: ts.Node): ts.Node;
export function normalize(node: ts.Node): ts.Node {
  let value = node;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertion(value) ||
    ts.isSatisfiesExpression(value)
  )
    value = value.expression;
  return value;
}

export function outerExpression(node: ts.Node): ts.Node {
  let outer = node;
  while (outer.parent && normalize(outer.parent) === node) outer = outer.parent;
  return outer;
}

export function memberSyntax(input: ts.Node):
  | {
      readonly kind: "static" | "unsupported";
      readonly receiver: ts.Expression;
      readonly name: string | undefined;
    }
  | undefined {
  const node = normalize(input);
  if (ts.isPropertyAccessExpression(node))
    return {
      kind: node.questionDotToken ? "unsupported" : "static",
      receiver: node.expression,
      name: node.name.text,
    };
  if (ts.isElementAccessExpression(node) && node.argumentExpression) {
    const key = normalize(node.argumentExpression);
    const name = ts.isStringLiteralLikeNode(key) ? key.text : undefined;
    return {
      kind: node.questionDotToken || name === undefined ? "unsupported" : "static",
      receiver: node.expression,
      name,
    };
  }
  return undefined;
}

export function member(
  input: ts.Node,
): { readonly receiver: ts.Expression; readonly name: string } | undefined {
  const value = memberSyntax(input);
  return value?.kind === "static" && value.name !== undefined
    ? { receiver: value.receiver, name: value.name }
    : undefined;
}

export function referenceSyntax(input: ts.Node):
  | {
      readonly kind: "static" | "unsupported";
      readonly root: ts.Identifier;
      readonly path: readonly string[];
    }
  | undefined {
  const node = normalize(input);
  if (ts.isNonNullExpression(node)) {
    const value = referenceSyntax(node.expression);
    return value && { ...value, kind: "unsupported" };
  }
  if (ts.isIdentifier(node)) return { kind: "static", root: node, path: [node.text] };
  const access = memberSyntax(node);
  const prefix = access && referenceSyntax(access.receiver);
  return prefix && access?.name !== undefined
    ? {
        kind: prefix.kind === "static" && access.kind === "static" ? "static" : "unsupported",
        root: prefix.root,
        path: [...prefix.path, access.name],
      }
    : undefined;
}

export function reference(
  input: ts.Node,
): { readonly root: ts.Identifier; readonly path: readonly string[] } | undefined {
  const value = referenceSyntax(input);
  return value?.kind === "static" ? { root: value.root, path: value.path } : undefined;
}

export function access(node: ts.Node): readonly string[] | undefined {
  return reference(node)?.path;
}

export function sameBinding(
  left: ts.Identifier,
  right: ts.Identifier,
  analysis: SourceAnalysis,
): boolean {
  const a = binding(left, analysis);
  const b = binding(right, analysis);
  return a.kind === "unbound"
    ? b.kind === "unbound" && left.text === right.text
    : b.kind !== "unbound" && a.id === b.id;
}

export function imports(file: ts.SourceFile, mode: "all" | "runtime" = "all"): readonly string[] {
  const found: string[] = [];
  walk(file, (node) => {
    if (mode === "runtime") {
      if (ts.isImportTypeNode(node) || (ts.isImportEqualsDeclaration(node) && node.isTypeOnly))
        return;
      if (ts.isImportDeclaration(node) && node.importClause) {
        const clause = node.importClause;
        const named = clause.namedBindings;
        if (
          clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (!clause.name &&
            named &&
            ts.isNamedImports(named) &&
            named.elements.length !== 0 &&
            named.elements.every((item) => item.isTypeOnly))
        )
          return;
      }
      if (ts.isExportDeclaration(node)) {
        const named = node.exportClause;
        if (
          node.isTypeOnly ||
          (named &&
            ts.isNamedExports(named) &&
            named.elements.length !== 0 &&
            named.elements.every((item) => item.isTypeOnly))
        )
          return;
      }
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLikeNode(node.moduleSpecifier)
    )
      found.push(node.moduleSpecifier.text);
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteralLikeNode(node.moduleReference.expression)
    )
      found.push(node.moduleReference.expression.text);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLikeNode(argument)) found.push(argument.text);
      else found.push("<dynamic>");
    }
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLikeNode(node.argument.literal)
    )
      found.push(node.argument.literal.text);
  });
  return [...new Set(found)];
}

type ResolutionRuntime = "bun" | "next" | "bundled";
const SOURCE_EXTENSIONS = {
  bun: [".tsx", ".jsx", ".mts", ".ts", ".mjs", ".js", ".cts", ".cjs", ".json"],
  next: [".tsx", ".ts", ".jsx", ".js", ".mjs", ".json"],
  bundled: [".tsx", ".jsx", ".mts", ".ts", ".mjs", ".js", ".cts", ".cjs", ".json"],
} satisfies Readonly<Record<ResolutionRuntime, readonly string[]>>;
const EMITTED_SOURCE: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".mts"],
  ".jsx": [".ts", ".tsx", ".mts"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
function sourceCandidates(candidate: string, runtime: ResolutionRuntime): readonly string[] {
  const extension = posix.extname(candidate);
  if (/^\.[cm]?[jt]sx?$|^\.json$/.test(extension)) {
    const stem = candidate.slice(0, -extension.length);
    return [
      candidate,
      ...(runtime === "bun" ? (EMITTED_SOURCE[extension] ?? []) : []).map(
        (suffix) => `${stem}${suffix}`,
      ),
    ];
  }
  return [
    candidate,
    ...SOURCE_EXTENSIONS[runtime].map((suffix) => `${candidate}${suffix}`),
    ...SOURCE_EXTENSIONS[runtime].map((suffix) => `${candidate}/index${suffix}`),
  ];
}
function workspacePath(specifier: string, sources: Sources): string {
  const [name = "", ...tail] = specifier.slice(6).split("/");
  const parent = ["api", "dashboard", "website", "docs", "jobs"].includes(name)
    ? "apps"
    : "packages";
  const directory = `${parent}/${name}`;
  const text = sources.get(`${directory}/package.json`);
  if (text) {
    const data = z
      .object({ exports: z.union([z.string(), z.record(z.string(), z.string())]).optional() })
      .parse(JSON.parse(text));
    if (data.exports !== undefined) {
      const key = tail.length === 0 ? "." : `./${tail.join("/")}`;
      let target =
        typeof data.exports === "string"
          ? key === "."
            ? data.exports
            : undefined
          : data.exports[key];
      if (target === undefined && typeof data.exports !== "string") {
        for (const [pattern, value] of Object.entries(data.exports).sort(
          ([a], [b]) => b.length - a.length,
        )) {
          const star = pattern.indexOf("*");
          if (star < 0) continue;
          const prefix = pattern.slice(0, star);
          const suffix = pattern.slice(star + 1);
          if (key.startsWith(prefix) && key.endsWith(suffix)) {
            target = value.replace(
              "*",
              key.slice(prefix.length, suffix.length === 0 ? undefined : -suffix.length),
            );
            break;
          }
        }
      }
      if (target === undefined) return specifier;
      if (!target.startsWith("./")) throw new Error("workspace export must name a local source");
      return posix.normalize(posix.join(directory, target));
    }
  }
  return `${directory}/${tail.length === 0 ? "src/index" : `src/${tail.join("/")}`}`;
}
type ImportResolution =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "ambiguous" };

export function resolveImport(
  from: string,
  specifier: string,
  sources: Sources,
  runtime: ResolutionRuntime = "bun",
): ImportResolution {
  const configured = configuredAlias(from, specifier, sources, runtime);
  if (configured?.kind === "ambiguous") return configured;
  const candidate =
    configured?.path ??
    (specifier.startsWith(".")
      ? posix.normalize(posix.join(posix.dirname(from), specifier))
      : specifier.startsWith("@nech/")
        ? workspacePath(specifier, sources)
        : specifier);
  const matches = sourceCandidates(candidate, runtime).filter((path) => sources.has(path));
  if (runtime === "bundled" && matches.length > 1) return { kind: "ambiguous" };
  return { kind: "path", path: sources.has(candidate) ? candidate : (matches[0] ?? candidate) };
}

export function codeSource(path: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(path);
}

export function productionSource(path: string): boolean {
  return (
    codeSource(path) && !/(?:^|\/)(?:__tests__|e2e|__fixtures__)\/|\.(?:test|spec)\./.test(path)
  );
}

export function printReport(report: GateReport): void {
  for (const line of report.pending) console.log(`pending: ${line}`);
  for (const line of report.diagnostics) console.error(line);
  process.exitCode = gateExit(report);
}

type AliasResolution =
  | { readonly kind: "candidate"; readonly path: string }
  | { readonly kind: "ambiguous" };

function configuredAlias(
  from: string,
  specifier: string,
  sources: Sources,
  runtime: ResolutionRuntime,
): AliasResolution | undefined {
  const shape = z.object({
    compilerOptions: z
      .object({
        baseUrl: z.string().optional(),
        paths: z.record(z.string(), z.array(z.string())).optional(),
      })
      .optional(),
  });
  let directory = posix.dirname(from);
  while (true) {
    const text = sources.get(posix.join(directory, "tsconfig.json"));
    if (text) {
      const config = shape.parse(JSON.parse(text));
      const matching = Object.entries(config.compilerOptions?.paths ?? {}).filter(([pattern]) => {
        const [prefix = "", suffix = ""] = pattern.split("*");
        return pattern.includes("*")
          ? specifier.length >= prefix.length + suffix.length &&
              specifier.startsWith(prefix) &&
              specifier.endsWith(suffix)
          : pattern === specifier;
      });
      const exact = matching.find(([pattern]) => !pattern.includes("*"));
      const wildcard = matching
        .filter(([pattern]) => pattern.includes("*"))
        .sort(
          ([left], [right]) => right.indexOf("*") - left.indexOf("*") || right.length - left.length,
        )[0];
      const candidateFor = ([pattern, targets]: (typeof matching)[number]): string | undefined => {
        const [prefix = "", suffix = ""] = pattern.split("*");
        const middle = specifier.slice(
          prefix.length,
          suffix.length === 0 ? undefined : -suffix.length,
        );
        for (const target of targets) {
          const candidate = posix.normalize(
            posix.join(
              directory,
              config.compilerOptions?.baseUrl ?? "",
              target.replace("*", middle),
            ),
          );
          if (sourceCandidates(candidate, runtime).some((path) => sources.has(path)))
            return candidate;
        }
        return undefined;
      };
      if (runtime === "bundled" && matching.length > 1) {
        const resolved = matching.map((entry) => {
          const candidate = candidateFor(entry);
          return candidate === undefined
            ? []
            : sourceCandidates(candidate, runtime).filter((path) => sources.has(path));
        });
        if (resolved.every((paths) => paths.length === 0)) return undefined;
        const file = resolved[0]?.[0];
        return file !== undefined &&
          resolved.every((paths) => paths.length === 1 && paths[0] === file)
          ? { kind: "candidate", path: file }
          : { kind: "ambiguous" };
      }
      const choices = runtime === "bun" ? [exact, wildcard] : [exact ?? wildcard];
      for (const selected of choices) {
        if (!selected) continue;
        const candidate = candidateFor(selected);
        if (candidate !== undefined) return { kind: "candidate", path: candidate };
      }
      if (matching.length !== 0) return undefined;
    }
    const parent = posix.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

export function environmentPath(parts: readonly string[]): boolean {
  return (
    (parts.length === 2 && (parts[0] === "process" || parts[0] === "Bun") && parts[1] === "env") ||
    (parts.length === 3 &&
      parts[0] === "globalThis" &&
      (parts[1] === "process" || parts[1] === "Bun") &&
      parts[2] === "env")
  );
}
