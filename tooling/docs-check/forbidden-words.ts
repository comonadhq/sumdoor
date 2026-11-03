import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, realpathSync, type Stats, statSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { parseSync } from "oxc-parser";
import { cell, findTable, prose, rowCells, sectionAt } from "../markdown";
import { decodeSource } from "../never-build";
import { gitEnv, REPO_ROOT } from "../never-name";
import type { Docs } from "./read";

export const GLOSSARY = "docs/product/glossary.md";
const SECTION = /^## Forbidden words\b/;
// Source: glossary.md §Forbidden words, the scopes `ui` and `docs` and "Exempt everywhere".
const UI_ROOTS = [
  "apps/dashboard/",
  "apps/website/",
  "apps/docs/",
  "packages/ui/",
  "packages/email/",
  "packages/cli/",
];
const CATALOGUES = "packages/i18n/messages/";
const DOCS_FILES = ["AGENTS.md", "REVIEW.md", "README.md"];
const EXEMPT = ["NOTICE.md", "ADR 0001", "ADR 0002"];
const ALIASES_COLUMN = "Aliases to avoid";
const CODE = /\.(?:[mc]?[jt]s|[jt]sx)$/;

export type Scope = "ui" | "docs" | "all";
export type Word = { text: string; caseSensitive: boolean };
export type Rule = { line: number; words: Word[]; instead: string; scope: Scope; exempt: string[] };

function isScope(value: string): value is Scope {
  return value === "ui" || value === "docs" || value === "all";
}

export function parseRules(glossary: string): Rule[] {
  const where = `${GLOSSARY} §Forbidden words`;
  const { offset, lines } = sectionAt(glossary, SECTION, where);
  const table = findTable(lines, ["Forbidden", "Write instead", "Scope"], where);
  return table.rows.map((row) => {
    const line = offset + row.index + 1;
    const forbidden = cell(table, row, "Forbidden", where);
    const word = /`([^`]+)`( \(case-sensitive\))?/g;
    const words = [...forbidden.matchAll(word)].map((match) => ({
      text: match[1] ?? "",
      caseSensitive: match[2] !== undefined,
    }));
    const rest = forbidden.replace(word, "").replace(/ \((?:as|for) [^()]+\)$/, "");
    if (words.length === 0 || rest.replace(/[, ]/g, "") !== "") {
      throw new Error(`${GLOSSARY}:${line}: cannot read the Forbidden cell "${forbidden}"`);
    }
    const scopeCell = cell(table, row, "Scope", where);
    const scope = /^(\S+)(.*)$/.exec(scopeCell);
    const name = scope?.[1] ?? "";
    const tail = (scope?.[2] ?? "").trim();
    if (!isScope(name)) {
      throw new Error(`${GLOSSARY}:${line}: the Scope "${scopeCell}" is not ui, docs or all`);
    }
    const exempt = tail.startsWith("except ")
      ? [...tail.matchAll(/`([^`]+)`|ADR \d{4}/g)].map((match) => match[1] ?? match[0])
      : [];
    if (tail !== "" && exempt.length === 0 && !/^\(.+\)$/.test(tail)) {
      throw new Error(`${GLOSSARY}:${line}: cannot read the Scope "${scopeCell}"`);
    }
    return { line, words, instead: cell(table, row, "Write instead", where), scope: name, exempt };
  });
}

function covers(entry: string, path: string): boolean {
  const adr = /^ADR (\d{4})$/.exec(entry)?.[1];
  if (adr !== undefined) return path.startsWith(`docs/adr/${adr}-`);
  if (entry.endsWith("/**")) return path.startsWith(entry.slice(0, -2));
  return path === entry;
}

export function isDocs(path: string): boolean {
  return (
    path.endsWith(".md") &&
    (path.startsWith("docs/") || DOCS_FILES.includes(path) || /^\.github\/[^/]+\.md$/.test(path))
  );
}

export function isCopy(path: string): boolean {
  if (path.startsWith(CATALOGUES)) return path.endsWith(".json");
  return (
    UI_ROOTS.some((root) => path.startsWith(root)) && (CODE.test(path) || /\.mdx?$/.test(path))
  );
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

type AstNode = { type?: unknown; [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SKIPPED_KEYS: Readonly<Record<string, readonly string[]>> = {
  ImportDeclaration: ["source"],
  ExportNamedDeclaration: ["source"],
  ExportAllDeclaration: ["source"],
  ImportExpression: ["source"],
  Property: ["key"],
  PropertyDefinition: ["key"],
  MethodDefinition: ["key"],
  TSPropertySignature: ["key"],
};
const SKIPPED_TYPES = new Set(["TSLiteralType", "TSImportType", "TSExternalModuleReference"]);

function codeCopy(path: string, text: string, requireJsx = false): string | null {
  const lang = path.endsWith(".tsx") ? "tsx" : /\.[mc]?ts$/.test(path) ? "ts" : "jsx";
  const result = parseSync(path, text, { lang, sourceType: "module" });
  if (result.errors.length > 0) return null;
  const kept = blank(text).split("");
  const stack: unknown[] = [result.program];
  let hasJsx = false;
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }
    if (!isNode(node) || typeof node.type !== "string" || SKIPPED_TYPES.has(node.type)) continue;
    if (node.type === "ExpressionStatement" && typeof node.directive === "string") continue;
    if (node.type === "JSXElement" || node.type === "JSXFragment") hasJsx = true;
    if (node.type === "JSXAttribute" && isNode(node.name) && node.name.name === "data-slot")
      continue;
    if (
      node.type === "TemplateElement" &&
      isNode(node.value) &&
      typeof node.value.raw === "string" &&
      node.value.raw.includes("<") &&
      typeof node.start === "number"
    ) {
      const raw = node.value.raw;
      const nested = codeCopy("fixture.tsx", raw, true);
      if (nested !== null) {
        const start = text.indexOf(raw, node.start);
        if (start !== -1) {
          for (let at = 0; at < raw.length; at += 1) kept[start + at] = nested[at] ?? " ";
          continue;
        }
      }
    }
    const copy =
      node.type === "JSXText" ||
      node.type === "TemplateElement" ||
      (node.type === "Literal" && typeof node.value === "string");
    if (copy && typeof node.start === "number" && typeof node.end === "number") {
      for (let at = node.start; at < node.end; at += 1) kept[at] = text[at] ?? " ";
    }
    const skipped = SKIPPED_KEYS[node.type] ?? [];
    for (const [key, child] of Object.entries(node)) {
      if (!skipped.includes(key) && typeof child === "object" && child !== null) stack.push(child);
    }
  }
  return requireJsx && !hasJsx ? null : kept.join("");
}

function catalogueCopy(text: string): string {
  return text.replace(/"(?:[^"\\\n]|\\.)*"(\s*:)?|[^\n]/g, (token, colon: string | undefined) =>
    token.startsWith('"') && colon === undefined ? token : blank(token),
  );
}

function pipesOf(line: string): number[] {
  return [...line.matchAll(/(?<!\\)\|/g)].map((match) => match.index ?? 0);
}

function glossaryProse(text: string): string {
  let column = -1;
  let inSection = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^## /.test(line)) inSection = SECTION.test(line);
      if (inSection) return blank(line);
      const cells = rowCells(line);
      if (cells === null) {
        column = -1;
        return line;
      }
      if (cells.includes(ALIASES_COLUMN)) column = cells.indexOf(ALIASES_COLUMN);
      const pipes = pipesOf(line);
      const from = pipes[column];
      const to = pipes[column + 1];
      if (from === undefined || to === undefined) return line;
      return `${line.slice(0, from + 1)}${blank(line.slice(from + 1, to))}${line.slice(to)}`;
    })
    .join("\n");
}

function copyOf(path: string, text: string): string | null {
  if (path === GLOSSARY) return prose(glossaryProse(text));
  if (path.endsWith(".json")) return catalogueCopy(text);
  if (CODE.test(path)) return codeCopy(path, text);
  return prose(text);
}

function patternOf(word: Word): RegExp {
  const escaped = word.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, word.caseSensitive ? "g" : "gi");
}

export function checkForbiddenWords(texts: Docs): string[] {
  const glossary = texts.get(GLOSSARY);
  if (glossary === undefined) return [`${GLOSSARY}: the file is missing`];
  let rules: Rule[];
  try {
    rules = parseRules(glossary);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const problems: string[] = [];
  for (const [path, text] of [...texts].sort(([a], [b]) => a.localeCompare(b))) {
    const docs = isDocs(path);
    const ui = isCopy(path);
    if ((!docs && !ui) || EXEMPT.some((entry) => covers(entry, path))) continue;
    const copy = copyOf(path, text);
    if (copy === null) {
      problems.push(`${path}:1: does not parse, so its copy cannot be read for forbidden words`);
      continue;
    }
    const starts = [0, ...[...copy.matchAll(/\n/g)].map((match) => (match.index ?? 0) + 1)];
    const lineOf = (index: number) => starts.filter((start) => start <= index).length;
    const hits: { index: number; sentence: string }[] = [];
    for (const rule of rules) {
      const applies = rule.scope === "all" || (rule.scope === "docs" ? docs : ui);
      if (!applies || rule.exempt.some((entry) => covers(entry, path))) continue;
      for (const word of rule.words) {
        for (const match of copy.matchAll(patternOf(word))) {
          const index = match.index ?? 0;
          const hit = match[0].replace(/\s+/g, " ");
          hits.push({
            index,
            sentence: `${path}:${lineOf(index)}: "${hit}" is forbidden in ${rule.scope} (${GLOSSARY}:${rule.line}): write ${rule.instead}`,
          });
        }
      }
    }
    problems.push(...hits.sort((a, b) => a.index - b.index).map((hit) => hit.sentence));
  }
  return problems;
}

export type Allowed = { text: string; reason: string };

export const ALLOW: readonly Allowed[] = [
  {
    text: "TURBO_TEAM",
    reason: "Turborepo's remote-cache environment variable; the vendor names it",
  },
  {
    text: "Team ID",
    reason: "Apple's name for a developer account identifier (Sign in with Apple, signing keys)",
  },
];

const SCOPES = ["apps", "packages", "tooling"];
export const SELF: readonly string[] = [
  "tooling/docs-check/forbidden-words.ts",
  "tooling/docs-check.test.ts",
];
export const FIXTURES = "tooling/__fixtures__/names/";
const SKIPPED_SEGMENTS = new Set(["node_modules", ".next", ".turbo", "dist"]);
const SKIPPED_NAMES = new Set(["bun.lock", "bun.lockb"]);
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".icns",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".zip",
  ".gz",
  ".br",
  ".mp3",
  ".mp4",
  ".webm",
  ".mov",
  ".wasm",
  ".bin",
]);
const ALIASES = new Set(["team", "teams", "teamid", "teamids"]);
// A word is a run of identifier characters plus `-`, so CSS classes and slugs are words too.
export const WORD = /[A-Za-z0-9_$-]+/g;
const SEPARATORS = /[_$-]+/;
// Case boundaries: `HTTPTeamID` → HTTP, Team, ID; `teamName2` → team, Name, 2.
const CASE_PIECE = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;
const IDENTIFIER_CHAR = "[A-Za-z0-9_$]";

const ALLOW_PATTERNS = ALLOW.map(
  ({ text }) =>
    new RegExp(
      `(?<!${IDENTIFIER_CHAR})${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${IDENTIFIER_CHAR})`,
      "g",
    ),
);

export type Alias = { line: number; match: string };

export function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function isAlias(word: string): boolean {
  return word
    .split(SEPARATORS)
    .some(
      (part) =>
        ALIASES.has(part.toLowerCase()) ||
        (part.match(CASE_PIECE) ?? []).some((piece) => ALIASES.has(piece.toLowerCase())),
    );
}

// Blank out allow-listed names, keeping columns, so the rest of the line is still scanned.
function maskAllowed(line: string): string {
  return ALLOW_PATTERNS.reduce(
    (masked, pattern) => masked.replace(pattern, (hit) => " ".repeat(hit.length)),
    line,
  );
}

export function findAliases(text: string): Alias[] {
  const found: Alias[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = maskAllowed(raw);
    for (const hit of line.matchAll(WORD)) {
      const word = hit[0];
      // `"…\nteam"` in a string literal: the escape letter is not part of the word.
      const escaped = line[(hit.index ?? 0) - 1] === "\\" && /^[nrt]/.test(word);
      if (isAlias(word) || (escaped && isAlias(word.slice(1)))) {
        found.push({ line: i + 1, match: word });
      }
    }
  });
  return found;
}

export function skipped(file: string): boolean {
  return (
    SELF.includes(file) ||
    file.startsWith(FIXTURES) ||
    SKIPPED_NAMES.has(basename(file)) ||
    file.split("/").some((segment) => SKIPPED_SEGMENTS.has(segment))
  );
}

export function listScannedFiles(root: string = REPO_ROOT): string[] {
  const out = git(root, ["ls-files", "-z", "-co", "--exclude-standard", "--", ...SCOPES]);
  return [...new Set(out.split("\0"))].filter((file) => file !== "" && !skipped(file)).sort();
}

function regularText(listed: string, readPath: string, stat: Stats): string {
  if (!stat.isFile() || BINARY_EXTENSIONS.has(extname(listed).toLowerCase())) return "";
  return decodeSource(readFileSync(readPath));
}

type Source = { text: string; link: string | null } | { unreadable: string };

function readSource(root: string, file: string): Source | null {
  const path = join(root, file);
  let stat: Stats;
  try {
    stat = lstatSync(path);
  } catch {
    return null;
  }
  if (!stat.isSymbolicLink()) return { text: regularText(file, path, stat), link: null };
  const link = readlinkSync(path);
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return { unreadable: link }; // a dangling link
  }
  const target = statSync(real);
  return real.startsWith(`${realpathSync(root)}${sep}`) && target.isFile()
    ? { text: regularText(file, real, target), link }
    : { unreadable: link };
}

function nameAliases(file: string, reportedDirs: Set<string>): string[] {
  const reports: string[] = [];
  const segments = file.split("/");
  segments.forEach((segment, i) => {
    const hit = findAliases(segment)[0];
    if (hit === undefined) return;
    if (i === segments.length - 1) {
      reports.push(`${file}: ${hit.match} (file name)`);
      return;
    }
    const dir = `${segments.slice(0, i + 1).join("/")}/`;
    if (!reportedDirs.has(dir)) {
      reportedDirs.add(dir);
      reports.push(`${dir}: ${hit.match} (directory name)`);
    }
  });
  return reports;
}

export function scanTenantAlias(root: string = REPO_ROOT): string[] {
  const reports: string[] = [];
  const reportedDirs = new Set<string>();
  for (const file of listScannedFiles(root)) {
    const source = readSource(root, file);
    if (source === null) continue;
    reports.push(...nameAliases(file, reportedDirs));
    if ("unreadable" in source) {
      reports.push(
        `${file}: a symlink to ${source.unreadable}, not a regular file inside the repository, so it cannot be scanned`,
      );
      continue;
    }
    for (const { match } of findAliases(source.link ?? "")) {
      reports.push(`${file}: ${match} (link target)`);
    }
    for (const { line, match } of findAliases(source.text)) {
      reports.push(`${file}:${line}: ${match}`);
    }
  }
  return reports;
}
