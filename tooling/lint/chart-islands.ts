import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";
import { parseSync } from "oxc-parser";

// Source: ADR 0007 D4 and D7; docs/product/design-system.md §5 and §9 (R7).
const CHART_SCAN_DIRS = ["packages/ui/src", "apps/dashboard/src", "apps/website/src"] as const;
const CLIENT_ONLY_LIBS = new Set(["recharts", "@vis.gl/react-google-maps"]);

type AstNode = { readonly type?: unknown; readonly [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringLiteralOf(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (
    node.type === "TemplateLiteral" &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    isNode(node.quasis[0]) &&
    isNode(node.quasis[0].value) &&
    typeof node.quasis[0].value.cooked === "string"
  ) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

function isClientOnlySpecifier(specifier: string): boolean {
  for (const lib of CLIENT_ONLY_LIBS) {
    if (specifier === lib || specifier.startsWith(`${lib}/`)) return true;
  }
  return false;
}

function hasUseClientDirective(body: readonly unknown[]): boolean {
  for (const statement of body) {
    if (!isNode(statement) || statement.type !== "ExpressionStatement") break;
    const directive =
      typeof statement.directive === "string"
        ? statement.directive
        : isNode(statement.expression) &&
            statement.expression.type === "Literal" &&
            typeof statement.expression.value === "string"
          ? statement.expression.value
          : null;
    if (directive === null) break;
    if (directive === "use client") return true;
  }
  return false;
}

export function checkChartIsland(path: string, source: string): string[] {
  const parsed = parseSync(path, source);
  if (parsed.errors.length > 0) return ["cannot parse chart source"];

  const imported = new Set<string>();
  const stack: unknown[] = [parsed.program];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      stack.push(...current);
      continue;
    }
    if (!isNode(current)) continue;

    if (
      current.type === "ImportDeclaration" ||
      current.type === "ExportNamedDeclaration" ||
      current.type === "ExportAllDeclaration" ||
      current.type === "ImportExpression"
    ) {
      const specifier = stringLiteralOf(current.source);
      if (specifier !== null && isClientOnlySpecifier(specifier)) {
        imported.add(specifier);
      }
    }

    for (const [key, child] of Object.entries(current)) {
      if (key !== "type" && typeof child === "object" && child !== null) stack.push(child);
    }
  }

  if (imported.size === 0) return [];
  if (hasUseClientDirective(parsed.program.body)) return [];
  return [...imported]
    .sort()
    .map((specifier) => `${specifier} imported without a top-level 'use client' directive`);
}

export function scanChartIslands(root: string): {
  readonly files: number;
  readonly problems: string[];
} {
  const problems: string[] = [];
  const files: string[] = [];
  for (const dir of CHART_SCAN_DIRS) {
    const abs = join(root, dir);
    if (!existsSync(abs)) {
      problems.push(`${dir}: expected scan root is missing`);
      continue;
    }
    for (const rel of new Glob("**/*.{ts,tsx}").scanSync({ cwd: abs })) {
      if (rel.includes(".test.") || rel.includes(".test-d.") || rel.includes(".stories.")) continue;
      files.push(join(dir, rel));
    }
  }
  files.sort();
  for (const path of files) {
    for (const problem of checkChartIsland(path, readFileSync(join(root, path), "utf8"))) {
      problems.push(`${path}: ${problem}`);
    }
  }
  return { files: files.length, problems };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const { files, problems } = scanChartIslands(root);
  for (const problem of problems) console.error(problem);
  console.log(`chart-islands: ${files} files, ${problems.length} failures`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
