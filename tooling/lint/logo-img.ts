import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { parseSync } from "oxc-parser";

// Source: ADR 0007 D5 and D7; docs/product/design-system.md §1 P10 and §9.
const AUTH_ROUTE = /\/(?:\(public\)|login|verify|auth|oauth(?:-callback)?)(?:\/|$)/;
const LOGO_SPECIFIER = /(?:logo-img|\/brand)(?:$|\/)/;
const LOGO_ELEMENT = /^(?:LogoImg|img)$/;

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

function jsxElementNameOf(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "JSXIdentifier" && typeof node.name === "string") return node.name;
  if (node.type === "JSXMemberExpression") return jsxElementNameOf(node.property);
  return null;
}

export function checkLogos(path: string, source: string): string[] {
  const parsed = parseSync(path, source);
  if (parsed.errors.length > 0) return ["cannot parse logo source"];
  const auth = AUTH_ROUTE.test(path.replaceAll("\\", "/"));
  let usesNextImage = false;
  let usesAuthLogo = false;

  const stack: unknown[] = [parsed.program];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      stack.push(...current);
      continue;
    }
    if (!isNode(current)) continue;

    switch (current.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "ImportExpression": {
        const specifier = stringLiteralOf(current.source);
        if (specifier === "next/image") usesNextImage = true;
        if (auth && specifier !== null && LOGO_SPECIFIER.test(specifier)) usesAuthLogo = true;
        break;
      }
      case "JSXOpeningElement": {
        const name = jsxElementNameOf(current.name);
        if (auth && name !== null && LOGO_ELEMENT.test(name)) usesAuthLogo = true;
        break;
      }
    }

    for (const [key, child] of Object.entries(current)) {
      if (key !== "type" && typeof child === "object" && child !== null) stack.push(child);
    }
  }

  const problems: string[] = [];
  if (usesNextImage) problems.push("next/image is forbidden in financial UI");
  if (usesAuthLogo) problems.push("logos are forbidden on authentication routes");
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const files = ["packages/ui/src", "apps/dashboard/src"].flatMap((dir) =>
    [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: join(root, dir) })]
      .filter((path) => !path.includes(".test."))
      .map((path) => join(dir, path)),
  );
  const problems = files.flatMap((path) =>
    checkLogos(path, readFileSync(join(root, path), "utf8")).map(
      (problem) => `${path}: ${problem}`,
    ),
  );
  for (const problem of problems) console.error(problem);
  console.log(`logo-img: ${files.length} files, ${problems.length} failures`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
