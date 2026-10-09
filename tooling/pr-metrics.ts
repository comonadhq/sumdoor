// PR-hardening metrics (.claude/skills/pr-review-hardening): AST counts of the TypeScript escape
// hatches a review loop must never increase, suppression directives counted in the parser's
// comments only (a marker in a string or a regex is not a suppression). Read-only.
//   bun tooling/pr-metrics.ts [--root <dir>]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { gitEnv } from "./never-name";

export type Metrics = {
  files: number;
  nonConstAsCasts: number;
  angleBracketCasts: number;
  nonNullAssertions: number;
  explicitAny: number;
  doubleCastsViaUnknown: number;
  suppressionComments: number;
  parseErrors: string[];
};

const SUPPRESSION =
  /@ts-(?:ignore|expect-error|nocheck)|eslint-disable(?:-next-line|-line)?|type-coverage:ignore|biome-ignore(?:-all)?|oxlint-disable/g;

type AstNode = { type?: unknown; [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAsConst(node: AstNode): boolean {
  const annotation = node.typeAnnotation;
  return (
    isNode(annotation) &&
    annotation.type === "TSTypeReference" &&
    isNode(annotation.typeName) &&
    annotation.typeName.type === "Identifier" &&
    annotation.typeName.name === "const"
  );
}

function isCastToUnknown(node: unknown): boolean {
  return (
    isNode(node) &&
    node.type === "TSAsExpression" &&
    isNode(node.typeAnnotation) &&
    node.typeAnnotation.type === "TSUnknownKeyword"
  );
}

export function emptyMetrics(): Metrics {
  return {
    files: 0,
    nonConstAsCasts: 0,
    angleBracketCasts: 0,
    nonNullAssertions: 0,
    explicitAny: 0,
    doubleCastsViaUnknown: 0,
    suppressionComments: 0,
    parseErrors: [],
  };
}

export function measureSource(file: string, text: string, metrics: Metrics): void {
  metrics.files += 1;
  const result = parseSync(file, text, {
    lang: file.endsWith(".tsx") ? "tsx" : "ts",
    sourceType: "module",
  });
  if (result.errors.length > 0) metrics.parseErrors.push(file);
  for (const comment of result.comments) {
    metrics.suppressionComments += (comment.value.match(SUPPRESSION) ?? []).length;
  }

  const stack: unknown[] = [result.program];
  while (stack.length > 0) {
    const value = stack.pop();
    if (Array.isArray(value)) {
      stack.push(...value);
      continue;
    }
    if (!isNode(value)) continue;
    switch (value.type) {
      case "TSAsExpression":
        if (!isAsConst(value)) metrics.nonConstAsCasts += 1;
        if (isCastToUnknown(value.expression)) metrics.doubleCastsViaUnknown += 1;
        break;
      case "TSTypeAssertion":
        metrics.angleBracketCasts += 1;
        break;
      case "TSNonNullExpression":
        metrics.nonNullAssertions += 1;
        break;
      case "TSAnyKeyword":
        metrics.explicitAny += 1;
        break;
      case "VariableDeclarator":
      case "PropertyDefinition":
        // A definite-assignment assertion (`let x!: T`, `field!: T`) is a non-null assertion too.
        if (value.definite === true) metrics.nonNullAssertions += 1;
        break;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== "type" && typeof child === "object" && child !== null) stack.push(child);
    }
  }
}

// Every TypeScript module extension; declaration files (.d.ts, .d.mts, .d.cts) are not measured.
const TYPESCRIPT = ["*.ts", "*.tsx", "*.mts", "*.cts"];
const DECLARATION = /\.d\.[mc]?ts$/;

export function listTypeScriptFiles(root: string): string[] {
  const out = execFileSync("git", ["-C", root, "ls-files", "-z", "--", ...TYPESCRIPT], {
    encoding: "utf8",
    env: gitEnv(),
  });
  return out
    .split("\0")
    .filter((file) => file !== "" && !DECLARATION.test(file))
    .filter((file) => existsSync(join(root, file)))
    .sort();
}

export function measureRepository(root: string): Metrics {
  const metrics = emptyMetrics();
  for (const file of listTypeScriptFiles(root)) {
    measureSource(file, readFileSync(join(root, file), "utf8"), metrics);
  }
  return metrics;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = resolve(at === -1 ? join(import.meta.dir, "..") : (args[at + 1] ?? "."));
  const metrics = measureRepository(root);
  console.log(JSON.stringify(metrics, null, 2));
  // A file that does not parse would be under-counted, so the metric run fails rather than guesses.
  process.exit(metrics.parseErrors.length === 0 ? 0 : 2);
}
