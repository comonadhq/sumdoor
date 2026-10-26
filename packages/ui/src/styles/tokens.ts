import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import postcss, { type ChildNode, CssSyntaxError, type Declaration, type Root } from "postcss";

export const REPO_ROOT = join(import.meta.dir, "..", "..", "..", "..");
export const GLOBALS_CSS = join(import.meta.dir, "globals.css");
export const GLOBALS_REPO_PATH = relative(REPO_ROOT, GLOBALS_CSS);

export const BLOCKS = ["theme", "root", "dark", "shared"] as const;
export type Block = (typeof BLOCKS)[number];
const LABEL = {
  theme: "@theme inline",
  root: ":root",
  dark: ".dark",
  shared: ":root, .dark",
} satisfies Record<Block, string>;

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];
const CASCADE = {
  light: ["root", "shared"],
  dark: ["root", "dark", "shared"],
} satisfies Record<Theme, readonly Block[]>;

const SET_BY_NEXT_FONT: ReadonlySet<string> = new Set(["--font-geist-sans", "--font-geist-mono"]);

export type Problem = {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
};
export type Token = {
  readonly name: string;
  readonly value: string;
  readonly line: number;
  readonly column: number;
};
export type TokenSheet = {
  readonly file: string;
  readonly blocks: Readonly<Record<Block, ReadonlyMap<string, Token>>>;
};
export type Parsed =
  | { readonly ok: true; readonly sheet: TokenSheet }
  | { readonly ok: false; readonly problems: readonly Problem[] };
export type Resolved =
  | { readonly ok: true; readonly values: ReadonlyMap<string, string> }
  | { readonly ok: false; readonly problems: readonly Problem[] };

export function formatProblem({ file, line, column, message }: Problem): string {
  return `${file}:${line}:${column} ${message}`;
}

function problemAt(file: string, node: ChildNode, message: string): Problem {
  const start = node.source?.start;
  return { file, line: start?.line ?? 1, column: start?.column ?? 1, message };
}

type Tree =
  | { readonly ok: true; readonly root: Root }
  | { readonly ok: false; readonly problem: Problem };

// Source: https://www.w3.org/TR/css-syntax-3/#consume-escaped-code-point
function decodeCssIdentifier(value: string): string {
  return value.replace(
    /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\n\r\f]))/giu,
    (_match: string, hex: string | undefined, escaped: string | undefined) => {
      if (hex === undefined) return escaped ?? "";
      const point = Number.parseInt(hex, 16);
      return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)
        ? "\uFFFD"
        : String.fromCodePoint(point);
    },
  );
}

function parse(css: string, file: string): Tree {
  try {
    const root = postcss.parse(css, { from: file });
    root.walkDecls((declaration) => {
      declaration.prop = decodeCssIdentifier(declaration.prop);
    });
    return { ok: true, root };
  } catch (error) {
    if (!(error instanceof CssSyntaxError)) throw error;
    return {
      ok: false,
      problem: { file, line: error.line ?? 1, column: error.column ?? 1, message: error.reason },
    };
  }
}

function blockOf(node: ChildNode): Block | undefined {
  if (node.type === "atrule")
    return node.name === "theme" && node.params.trim() === "inline" ? "theme" : undefined;
  if (node.type !== "rule") return undefined;
  switch (node.selectors.join(", ")) {
    case ":root":
      return "root";
    case ".dark":
      return "dark";
    case ":root, .dark":
      return "shared";
    default:
      return undefined;
  }
}

function customProperties(node: ChildNode): Declaration[] {
  if (node.type === "decl") return node.prop.startsWith("--") ? [node] : [];
  const found: Declaration[] = [];
  if (node.type === "rule" || node.type === "atrule") {
    node.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) found.push(decl);
    });
  }
  return found;
}

export function parseTokens(css: string, file: string): Parsed {
  const tree = parse(css, file);
  if (!tree.ok) return { ok: false, problems: [tree.problem] };
  const blocks: Record<Block, Map<string, Token>> = {
    theme: new Map<string, Token>(),
    root: new Map<string, Token>(),
    dark: new Map<string, Token>(),
    shared: new Map<string, Token>(),
  };
  const problems: Problem[] = [];
  const seen: Block[] = [];
  const outside = (node: ChildNode) =>
    customProperties(node).map((decl) =>
      problemAt(file, decl, `${decl.prop} is outside the four token blocks`),
    );

  for (const node of tree.root.nodes) {
    const block = blockOf(node);
    if (block === undefined || (node.type !== "rule" && node.type !== "atrule")) {
      problems.push(...outside(node));
      continue;
    }
    if (seen.includes(block)) {
      problems.push(
        problemAt(file, node, `a second ${LABEL[block]} block; each token block appears once`),
      );
      continue;
    }
    const later = seen.find((other) => BLOCKS.indexOf(other) > BLOCKS.indexOf(block));
    if (later !== undefined)
      problems.push(
        problemAt(
          file,
          node,
          `the ${LABEL[block]} block must come before the ${LABEL[later]} block`,
        ),
      );
    seen.push(block);
    for (const child of node.nodes ?? []) {
      if (child.type !== "decl") {
        problems.push(...outside(child));
        continue;
      }
      if (!child.prop.startsWith("--")) continue;
      if (child.important)
        problems.push(problemAt(file, child, `${child.prop} is marked !important`));
      if (blocks[block].has(child.prop))
        problems.push(problemAt(file, child, `${child.prop} is declared twice in ${LABEL[block]}`));
      const start = child.source?.start;
      blocks[block].set(child.prop, {
        name: child.prop,
        value: child.value.trim(),
        line: start?.line ?? 1,
        column: start?.column ?? 1,
      });
    }
  }
  for (const block of BLOCKS)
    if (!seen.includes(block))
      problems.push({ file, line: 1, column: 1, message: `the ${LABEL[block]} block is missing` });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, sheet: { file, blocks } };
}

export function loadTokens(file = GLOBALS_CSS): TokenSheet {
  const parsed = parseTokens(readFileSync(file, "utf8"), relative(REPO_ROOT, file));
  if (!parsed.ok) throw new Error(parsed.problems.map(formatProblem).join("\n"));
  return parsed.sheet;
}

function stringEnd(value: string, open: number): number {
  const quote = value.charAt(open);
  let index = open + 1;
  while (index < value.length && value.charAt(index) !== quote)
    index += value.charAt(index) === "\\" ? 2 : 1;
  return index;
}

function closingParen(value: string, open: number): number | undefined {
  let depth = 0;
  for (let index = open; index < value.length; index += 1) {
    const char = value.charAt(index);
    if (char === "\\") index += 1;
    else if (char === '"' || char === "'") index = stringEnd(value, index);
    else if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

function topLevelComma(text: string): number {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) return index;
  }
  return -1;
}

type Lookup = (name: string, fallback: string | undefined) => string | undefined;

function substitute(value: string, lookup: Lookup): string | undefined {
  let out = "";
  let index = 0;
  while (index < value.length) {
    const start = value.indexOf("var(", index);
    if (start < 0 || /[\w-]/.test(value.charAt(start - 1))) {
      const end = start < 0 ? value.length : start + 4;
      out += value.slice(index, end);
      index = end;
      continue;
    }
    const close = closingParen(value, start + 3);
    if (close === undefined) return out + value.slice(index);
    const inner = value.slice(start + 4, close);
    const comma = topLevelComma(inner);
    const name = decodeCssIdentifier((comma < 0 ? inner : inner.slice(0, comma)).trim());
    const replaced = lookup(name, comma < 0 ? undefined : inner.slice(comma + 1).trim());
    if (replaced === undefined) return undefined;
    out += value.slice(index, start) + replaced;
    index = close + 1;
  }
  return out;
}

export function resolveTheme(sheet: TokenSheet, theme: Theme): Resolved {
  const declared = new Map<string, Token>();
  for (const block of ["theme", ...CASCADE[theme]] as const)
    for (const [name, token] of sheet.blocks[block])
      if (!name.endsWith("*")) declared.set(name, token);

  const values = new Map<string, string>();
  const failed = new Set<string>();
  const problems: Problem[] = [];
  const report = (token: Token, message: string) =>
    problems.push({ file: sheet.file, line: token.line, column: token.column, message });

  const resolve = (token: Token, trail: readonly string[]): string | undefined => {
    const known = values.get(token.name);
    if (known !== undefined || failed.has(token.name)) return known;
    const loop = trail.indexOf(token.name);
    if (loop >= 0) {
      const cycle = [...trail.slice(loop), token.name];
      for (const name of cycle) failed.add(name);
      report(token, `${cycle.join(" -> ")} is a cycle`);
      return undefined;
    }
    const lookup: Lookup = (name, fallback) => {
      const target = declared.get(name);
      if (target !== undefined) return resolve(target, [...trail, token.name]);
      if (fallback !== undefined) return substitute(fallback, lookup);
      if (SET_BY_NEXT_FONT.has(name)) return `var(${name})`;
      report(token, `${token.name} refers to ${name}, which no token block declares`);
      return undefined;
    };
    const value = substitute(token.value, lookup);
    if (value === undefined) failed.add(token.name);
    else values.set(token.name, value);
    return value;
  };

  for (const token of declared.values()) resolve(token, []);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

export function appStylesheets(root: string): string[] {
  const apps = join(root, "apps");
  if (!existsSync(apps)) return [];
  return readdirSync(apps)
    .flatMap((app) => {
      const src = join(apps, app, "src");
      if (!existsSync(src)) return [];
      return readdirSync(src, { recursive: true, encoding: "utf8" })
        .filter((path) => path.endsWith(".css"))
        .map((path) => `apps/${app}/src/${path}`);
    })
    .sort();
}

export function appStylesheetProblems(
  css: string,
  file: string,
  sheet: TokenSheet,
): readonly Problem[] {
  const tree = parse(css, file);
  if (!tree.ok) return [tree.problem];
  const tokens = new Set(BLOCKS.flatMap((block) => [...sheet.blocks[block].keys()]));
  const problems: Problem[] = [];
  tree.root.walk((node) => {
    if (node.type === "atrule" && node.name === "theme")
      problems.push(problemAt(file, node, `@theme declares tokens outside ${GLOBALS_REPO_PATH}`));
    if (node.type === "decl" && tokens.has(node.prop))
      problems.push(problemAt(file, node, `${node.prop} sets a token of ${GLOBALS_REPO_PATH}`));
  });
  return problems;
}
