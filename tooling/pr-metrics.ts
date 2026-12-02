// PR-hardening metrics (.claude/skills/pr-review-hardening): AST counts of the TypeScript escape
// hatches a review loop must never increase, and the suppression directives in the tracked files of
// the kinds listed in MEASURED below — read from the parser's comments for TypeScript and
// JavaScript sources (a marker in a string or a regex is not a suppression), from the whole text for
// declaration files and the other listed kinds. Read-only.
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

// TypeScript is parsed as a module, with JSX only in .tsx. A JavaScript file is parsed with JSX
// enabled as a module and, when that fails, as a script, so module-only syntax (top-level await in
// an .mjs file) and script-only syntax (a `with` statement in a .cjs file) both parse; a file is a
// parse error only when neither reading accepts it.
function parse(file: string, text: string): ReturnType<typeof parseSync> {
  if (file.endsWith(".tsx")) return parseSync(file, text, { lang: "tsx", sourceType: "module" });
  if (/\.[mc]?ts$/.test(file)) return parseSync(file, text, { lang: "ts", sourceType: "module" });
  const asModule = parseSync(file, text, { lang: "jsx", sourceType: "module" });
  if (asModule.errors.length === 0) return asModule;
  return parseSync(file, text, { lang: "jsx", sourceType: "script" });
}

export function measureSource(file: string, text: string, metrics: Metrics): void {
  metrics.files += 1;
  const result = parse(file, text);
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

// A file this pass does not parse — a declaration file, whose escape hatches are not measured, or
// a kind no installed parser reads: every marker in the text counts, so one inside a string
// over-counts and a directive is never missed.
export function measureText(text: string, metrics: Metrics): void {
  metrics.files += 1;
  metrics.suppressionComments += (text.match(SUPPRESSION) ?? []).length;
}

// The file kinds measured: the TypeScript and JavaScript sources, parsed; their declaration files
// (.d.ts, .d.mts, .d.cts) and the other kinds Biome can carry a suppression directive in, scanned as
// text. This is a fixed list, not a mirror of Biome's own: a kind added to the repository that can
// hold a directive joins it in the PR that adds the kind.
const MEASURED = [
  "*.ts",
  "*.tsx",
  "*.mts",
  "*.cts",
  "*.js",
  "*.jsx",
  "*.mjs",
  "*.cjs",
  "*.json",
  "*.jsonc",
  "*.css",
  "*.graphql",
  "*.gql",
  "*.html",
  "*.vue",
  "*.svelte",
  "*.astro",
  "*.grit",
];
const PARSED = /\.(?:[mc]?ts|tsx|[mc]?js|jsx)$/;
const DECLARATION = /\.d\.[mc]?ts$/;

export function isParsed(file: string): boolean {
  return PARSED.test(file) && !DECLARATION.test(file);
}

export function listMeasuredFiles(root: string): string[] {
  const out = execFileSync("git", ["-C", root, "ls-files", "-z", "--", ...MEASURED], {
    encoding: "utf8",
    env: gitEnv(),
  });
  return out
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)))
    .sort();
}

export function measureRepository(root: string): Metrics {
  const metrics = emptyMetrics();
  for (const file of listMeasuredFiles(root)) {
    const text = readFileSync(join(root, file), "utf8");
    if (isParsed(file)) measureSource(file, text, metrics);
    else measureText(text, metrics);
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
