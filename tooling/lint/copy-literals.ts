import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";
import { parseSync } from "oxc-parser";

// Source: ADR 0023 D8; B06/S4 copy-literals gate.
const COPY_SCAN_DIRS = ["apps/dashboard/src", "packages/ui/src", "packages/email/src"] as const;
const ALLOWLIST_PATHS = [
  /\/design-system\//,
  /\/admin\//,
  /\/brand\//,
  /\/gallery\//,
  /\/labels\.tsx$/,
  /\/(?:opengraph-image|icon)\.tsx$/,
] as const;
const ALLOWLIST_TAGS = new Set(["code", "Kbd", "kbd"]);
const CHECKED_PROPS = new Set(["placeholder", "title", "aria-label", "alt", "label"]);
const HAS_LETTERS = /\p{L}/u;

type AstNode = { readonly type?: unknown; readonly [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsxElementName(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "JSXIdentifier" && typeof node.name === "string") return node.name;
  if (node.type === "JSXMemberExpression") return jsxElementName(node.property);
  return null;
}

export function loadBaseline(baselinePath: string): ReadonlySet<string> {
  if (!existsSync(baselinePath)) return new Set();
  const lines = readFileSync(baselinePath, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  return new Set(lines.map((line) => line.split(/\s+/)[0] ?? ""));
}

function staticStringValue(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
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

export function checkCopyLiterals(path: string, source: string): string[] {
  const normalized = path.replaceAll("\\", "/");
  if (ALLOWLIST_PATHS.some((pattern) => pattern.test(normalized))) return [];

  const parsed = parseSync(path, source);
  if (parsed.errors.length > 0) return ["cannot parse TSX source"];

  const problems: string[] = [];

  const visit = (node: unknown, insideAllowedTag: boolean, insideJsxChildren: boolean) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, insideAllowedTag, insideJsxChildren);
      return;
    }
    if (!isNode(node)) return;

    if (node.type === "JSXElement" && isNode(node.openingElement)) {
      const tagName = jsxElementName(node.openingElement.name);
      const nextAllowed = insideAllowedTag || (tagName !== null && ALLOWLIST_TAGS.has(tagName));
      visit(node.openingElement, insideAllowedTag, false);
      visit(node.children, nextAllowed, true);
      return;
    }

    if (node.type === "JSXFragment") {
      visit(node.children, insideAllowedTag, true);
      return;
    }

    if (node.type === "JSXText" && !insideAllowedTag && typeof node.value === "string") {
      const trimmed = node.value.trim();
      if (trimmed.length > 0 && HAS_LETTERS.test(trimmed)) {
        problems.push(`JSX text literal "${trimmed.slice(0, 48)}"`);
      }
      return;
    }

    if (node.type === "JSXExpressionContainer" && insideJsxChildren && !insideAllowedTag) {
      const literal = staticStringValue(node.expression);
      if (literal !== null) {
        const trimmed = literal.trim();
        if (trimmed.length > 0 && HAS_LETTERS.test(trimmed)) {
          problems.push(`JSX text literal "${trimmed.slice(0, 48)}"`);
        }
        return;
      }
      if (isNode(node.expression) && node.expression.type === "ConditionalExpression") {
        for (const branch of [node.expression.consequent, node.expression.alternate]) {
          const branchLit = staticStringValue(branch);
          if (branchLit !== null && HAS_LETTERS.test(branchLit.trim())) {
            problems.push(`JSX text literal "${branchLit.trim().slice(0, 48)}"`);
          } else {
            visit(branch, insideAllowedTag, true);
          }
        }
        visit(node.expression.test, insideAllowedTag, false);
        return;
      }
      if (isNode(node.expression) && node.expression.type === "LogicalExpression") {
        visit(node.expression.left, insideAllowedTag, false);
        const rightLit = staticStringValue(node.expression.right);
        if (rightLit !== null && HAS_LETTERS.test(rightLit.trim())) {
          problems.push(`JSX text literal "${rightLit.trim().slice(0, 48)}"`);
        } else {
          visit(node.expression.right, insideAllowedTag, true);
        }
        return;
      }
    }

    if (node.type === "JSXAttribute" && !insideAllowedTag && isNode(node.name)) {
      const propName = typeof node.name.name === "string" ? node.name.name : null;
      if (propName !== null && CHECKED_PROPS.has(propName) && isNode(node.value)) {
        const literal =
          staticStringValue(node.value) ??
          (node.value.type === "JSXExpressionContainer"
            ? staticStringValue(node.value.expression)
            : null);
        if (literal !== null && HAS_LETTERS.test(literal)) {
          problems.push(`prop ${propName} literal "${literal.slice(0, 48)}"`);
        }
      }
      if (isNode(node.value)) {
        visit(node.value, insideAllowedTag, false);
      }
      return;
    }

    for (const [key, child] of Object.entries(node)) {
      if (key !== "type" && typeof child === "object" && child !== null) {
        visit(child, insideAllowedTag, false);
      }
    }
  };

  visit(parsed.program, false, false);
  return problems;
}

export function findExternalCatalogues(root: string): string[] {
  const bad = new Set<string>();
  const patterns = ["**/locales/*.ts", "**/messages/**/*.json"] as const;
  for (const dir of ["apps", "packages"]) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const pattern of patterns) {
      for (const rel of new Glob(pattern).scanSync({ cwd: abs })) {
        if (rel.includes("node_modules/")) continue;
        const full = `${dir}/${rel}`.replaceAll("\\", "/");
        if (!full.startsWith("packages/i18n/")) {
          bad.add(`${full}: copy catalogue must live in packages/i18n`);
        }
      }
    }
  }
  return [...bad].sort();
}

export function scanCopyLiterals(
  root: string,
  baselinePath = join(root, "tooling/lint/copy-literals.baseline.txt"),
): {
  readonly files: number;
  readonly problems: string[];
} {
  const baseline = loadBaseline(baselinePath);
  const problems: string[] = [...findExternalCatalogues(root)];
  const files: string[] = [];

  for (const dir of COPY_SCAN_DIRS) {
    const abs = join(root, dir);
    if (!existsSync(abs)) {
      problems.push(`${dir}: expected scan root is missing`);
      continue;
    }
    for (const rel of new Glob("**/*.{ts,tsx}").scanSync({ cwd: abs })) {
      if (rel.includes(".test.") || rel.includes(".test-d.") || rel.includes(".stories.")) continue;
      const full = `${dir}/${rel}`.replaceAll("\\", "/");
      if (baseline.has(full)) continue;
      files.push(full);
    }
  }

  files.sort();
  for (const path of files) {
    for (const problem of checkCopyLiterals(path, readFileSync(join(root, path), "utf8"))) {
      problems.push(`${path}: ${problem}`);
    }
  }
  return { files: files.length, problems };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const { files, problems } = scanCopyLiterals(root);
  for (const problem of problems) console.error(problem);
  console.log(`copy-literals: ${files} files, ${problems.length} failures`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
