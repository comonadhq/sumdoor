import { posix } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";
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

export async function parsedSources(sources: Sources): Promise<ReadonlyMap<string, ts.SourceFile>> {
  const paths = [...sources.keys()].filter(productionSource);
  if (paths.length === 0) return new Map();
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
      return parsed;
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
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

export function access(input: ts.Node): readonly string[] | undefined {
  const node = normalize(input);
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const prefix = access(node.expression);
    return prefix === undefined ? undefined : [...prefix, node.name.text];
  }
  if (
    ts.isElementAccessExpression(node) &&
    node.argumentExpression &&
    ts.isStringLiteralLikeNode(node.argumentExpression)
  ) {
    const prefix = access(node.expression);
    return prefix === undefined ? undefined : [...prefix, node.argumentExpression.text];
  }
  return undefined;
}

export function imports(file: ts.SourceFile): readonly string[] {
  const found: string[] = [];
  walk(file, (node) => {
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

export function importPath(from: string, specifier: string, sources: Sources): string {
  const configured = configuredAlias(from, specifier, sources);
  const candidate =
    configured ??
    (specifier.startsWith(".")
      ? posix.normalize(posix.join(posix.dirname(from), specifier))
      : specifier.startsWith("@nech/")
        ? (() => {
            const [name = "", ...tail] = specifier.slice(6).split("/");
            const parent = ["api", "dashboard", "website", "docs", "jobs"].includes(name)
              ? "apps"
              : "packages";
            return `${parent}/${name}/${tail.length === 0 ? "src/index" : `src/${tail.join("/")}`}`;
          })()
        : specifier);
  return (
    [candidate, `${candidate}.ts`, `${candidate}.tsx`, `${candidate}/index.ts`].find((path) =>
      sources.has(path),
    ) ?? candidate
  );
}

export function productionSource(path: string): boolean {
  return (
    /\.[cm]?[jt]sx?$/.test(path) &&
    !/(?:^|\/)(?:__tests__|e2e|__fixtures__)\/|\.(?:test|spec)\./.test(path)
  );
}

export function printReport(report: GateReport): void {
  for (const line of report.pending) console.log(`pending: ${line}`);
  for (const line of report.diagnostics) console.error(line);
  process.exitCode = gateExit(report);
}

function configuredAlias(from: string, specifier: string, sources: Sources): string | undefined {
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
      for (const [pattern, targets] of Object.entries(config.compilerOptions?.paths ?? {})) {
        const [prefix = "", suffix = ""] = pattern.split("*");
        if (
          specifier.startsWith(prefix) &&
          specifier.endsWith(suffix) &&
          (pattern.includes("*") || pattern === specifier)
        ) {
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
            if (
              [candidate, `${candidate}.ts`, `${candidate}.tsx`, `${candidate}/index.ts`].some(
                (path) => sources.has(path),
              )
            )
              return candidate;
          }
        }
      }
    }
    const parent = posix.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}
