// The never-build list (ADR 0002): parser, scanner and report for tooling/never-build.txt.
// Standalone: `bun tooling/never-build.ts` prints one line per hit and exits 1 on any hit, on an
// allow line that silences nothing, on a malformed list line and on a symlink it cannot scan.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..");
export const LIST_FILE = "tooling/never-build.txt";

export type RuleKind = "path" | "dep" | "code" | "sql";
const KINDS: readonly string[] = ["path", "dep", "code", "sql", "allow"];

export interface Rule {
  kind: RuleKind;
  pattern: string;
  in: string[] | null;
  row: number;
  reason: string;
  line: number;
}

export interface Allow {
  glob: string;
  pattern: string;
  reason: string;
  line: number;
}

export interface NeverBuildList {
  source: string;
  rules: Rule[];
  allows: Allow[];
}

export interface Hit {
  file: string;
  line: number;
  rule: Rule;
  match: string;
}

export interface ScanResult {
  hits: Hit[];
  silenced: Hit[];
  unusedAllows: Allow[];
}

export interface ParseProblem {
  line: number;
  message: string;
}

export class NeverBuildParseError extends Error {
  constructor(
    readonly source: string,
    readonly problems: ParseProblem[],
  ) {
    super(problems.map((p) => `${source}:${p.line}: ${p.message}`).join("\n"));
    this.name = "NeverBuildParseError";
  }
}

// Overrides and resolutions are not dependencies: an override key names what the tree replaces
// (sharp → its stub), never what a package depends on.
export const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const ROOT_CONFIG_FILES = new Set([
  "package.json",
  "turbo.json",
  "biome.json",
  ".oxlintrc.json",
  "lefthook.yml",
]);
// A hook or wrapper may export these; they would point git at another repository's index.
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];
const SCANNED_DIRS = ["apps/", "packages/", "tooling/", ".github/"];
const SKIPPED_SEGMENTS = new Set(["node_modules", ".next", ".turbo", "dist"]);
const REGEX_FLAGS = /^[imsu]*$/;
const DEP_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/(?:\*|[a-z0-9][a-z0-9._-]*)|[a-z0-9][a-z0-9._-]*)$/;

type Finder = (text: string) => string | null;

const finders = new WeakMap<Rule | Allow, Finder>();
const globs = new Map<string, Bun.Glob>();

function glob(pattern: string): Bun.Glob {
  let g = globs.get(pattern);
  if (!g) {
    g = new Bun.Glob(pattern);
    globs.set(pattern, g);
  }
  return g;
}

// A glob ending in /** names its directory too: `apps/worker/**` matches `apps/worker`.
function globMatches(pattern: string, path: string): boolean {
  const g = glob(pattern);
  return g.match(path) || g.match(`${path}/`);
}

function finderFor(target: Rule | Allow): Finder {
  const f = finders.get(target);
  if (!f) throw new Error(`never-build: pattern ${target.pattern} was not parsed`);
  return f;
}

type PatternParse = { pattern: string; finder: Finder; rest: string } | { error: string };

// A pattern is /regex/flags (whitespace allowed inside) or a whitespace-free substring.
function parsePattern(input: string): PatternParse {
  if (!input.startsWith("/")) {
    const m = /^(\S+)(.*)$/.exec(input);
    if (!m?.[1]) return { error: "missing pattern" };
    const needle = m[1];
    return {
      pattern: needle,
      finder: (text) => (text.includes(needle) ? needle : null),
      rest: m[2] ?? "",
    };
  }
  let inClass = false;
  let end = -1;
  for (let i = 1; i < input.length; i++) {
    const c = input[i];
    if (c === "\\") {
      i++;
    } else if (c === "[") {
      inClass = true;
    } else if (c === "]") {
      inClass = false;
    } else if (c === "/" && !inClass) {
      end = i;
      break;
    }
  }
  if (end < 0) return { error: "unterminated /regex/" };
  const tail = /^([a-z]*)(.*)$/s.exec(input.slice(end + 1));
  const flags = tail?.[1] ?? "";
  const rest = tail?.[2] ?? "";
  if (!REGEX_FLAGS.test(flags)) return { error: `regex flags "${flags}" (allowed: i, m, s, u)` };
  if (rest !== "" && !/^\s/.test(rest)) return { error: "text directly after a /regex/" };
  const body = input.slice(1, end);
  let regex: RegExp;
  try {
    regex = new RegExp(body, flags);
  } catch (e) {
    return { error: `invalid regex: ${e instanceof Error ? e.message : String(e)}` };
  }
  return {
    pattern: input.slice(0, end + 1 + flags.length),
    finder: (text) => regex.exec(text)?.[0] ?? null,
    rest,
  };
}

// Commas split `in` globs except inside {braces}.
function splitGlobs(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of list) {
    if (c === "{") depth++;
    if (c === "}") depth--;
    if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

type ParsedLine = { rule: Rule } | { allow: Allow } | { error: string };

function parseLine(trimmed: string, line: number): ParsedLine {
  const head = /^(\S+)\s+(.*)$/.exec(trimmed);
  const kind = head?.[1] ?? trimmed;
  if (!KINDS.includes(kind))
    return { error: `unknown kind "${kind}" (path, dep, code, sql, allow)` };
  if (!head?.[2]) return { error: `malformed ${kind} line: missing pattern` };
  let rest = head[2];

  let allowGlob: string | null = null;
  if (kind === "allow") {
    const g = /^(\S+)\s+(.*)$/.exec(rest);
    if (!g?.[1] || !g[2]) return { error: "malformed allow line: expected allow <glob> <pattern>" };
    allowGlob = g[1];
    rest = g[2];
  }

  let pattern: string;
  let finder: Finder | null = null;
  if (kind === "code" || kind === "sql" || kind === "allow") {
    const p = parsePattern(rest);
    if ("error" in p) return { error: `malformed ${kind} line: ${p.error}` };
    pattern = p.pattern;
    finder = p.finder;
    rest = p.rest.trimStart();
  } else {
    const m = /^(\S+)(.*)$/.exec(rest);
    pattern = m?.[1] ?? "";
    rest = (m?.[2] ?? "").trimStart();
    if (kind === "dep" && !DEP_NAME.test(pattern)) {
      return { error: `malformed dep line: "${pattern}" is not a package name or @scope/*` };
    }
    if (kind === "path" && (pattern.startsWith("/") || pattern.startsWith("./"))) {
      return { error: `malformed path line: "${pattern}" must be relative to the repository root` };
    }
  }

  let inGlobs: string[] | null = null;
  const inMatch = /^in\s+(\S+)(.*)$/.exec(rest);
  if (inMatch?.[1]) {
    if (kind !== "code" && kind !== "sql") {
      return { error: `malformed ${kind} line: "in" applies to code and sql only` };
    }
    inGlobs = splitGlobs(inMatch[1]);
    if (inGlobs.some((g) => g === ""))
      return { error: `malformed ${kind} line: empty glob in "in"` };
    rest = (inMatch[2] ?? "").trimStart();
  }

  if (!rest.startsWith("|")) {
    return {
      error:
        kind === "allow"
          ? "allow without a reason: expected | <reason>"
          : `malformed ${kind} line: expected | <row> <reason> after the pattern`,
    };
  }
  const tail = rest.slice(1).trim();

  if (allowGlob !== null && finder !== null) {
    if (tail === "") return { error: "allow without a reason" };
    const allow: Allow = { glob: allowGlob, pattern, reason: tail, line };
    finders.set(allow, finder);
    return { allow };
  }

  const rowReason = /^(\d+)\s+(\S.*)$/.exec(tail);
  if (!rowReason?.[1] || !rowReason[2]) {
    return { error: `malformed ${kind} line: expected | <row> <reason>, got "| ${tail}"` };
  }
  const row = Number(rowReason[1]);
  if (row < 1) return { error: `malformed ${kind} line: row ${row} is not an ADR 0002 D1 row` };
  const rule: Rule = {
    kind: kind as RuleKind,
    pattern,
    in: inGlobs,
    row,
    reason: rowReason[2],
    line,
  };
  if (finder) finders.set(rule, finder);
  return { rule };
}

/** Strict: every malformed line is reported with its number, and any one fails the whole list. */
export function parseNeverBuild(text: string, source = LIST_FILE): NeverBuildList {
  const rules: Rule[] = [];
  const allows: Allow[] = [];
  const problems: ParseProblem[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const parsed = parseLine(trimmed, i + 1);
    if ("error" in parsed) problems.push({ line: i + 1, message: parsed.error });
    else if ("allow" in parsed) allows.push(parsed.allow);
    else rules.push(parsed.rule);
  });
  if (problems.length > 0) throw new NeverBuildParseError(source, problems);
  return { source, rules, allows };
}

export function loadNeverBuild(root = REPO_ROOT): NeverBuildList {
  return parseNeverBuild(readFileSync(join(root, LIST_FILE), "utf8"), LIST_FILE);
}

/** The `dep` patterns, for the workspace-deps leg (B03/S2). */
export function depPatterns(list: NeverBuildList): string[] {
  return list.rules.filter((r) => r.kind === "dep").map((r) => r.pattern);
}

export function matchesDep(pattern: string, name: string): boolean {
  return pattern.endsWith("/*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return env;
}

/** Tracked plus untracked-not-ignored files, so ignored build output never counts. */
export function listRepoFiles(root: string): string[] {
  const out = execFileSync("git", ["-C", root, "ls-files", "-z", "-co", "--exclude-standard"], {
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 256 * 1024 * 1024,
  });
  const files = new Set<string>();
  for (const f of out.split("\0")) {
    if (f !== "") files.add(f.replace(/\/$/, ""));
  }
  return [...files].sort();
}

export function isSkipped(file: string): boolean {
  if (file === LIST_FILE) return true;
  const segments = file.split("/");
  if (segments.some((s) => SKIPPED_SEGMENTS.has(s))) return true;
  const base = segments[segments.length - 1] ?? "";
  return base === "bun.lock" || base.endsWith(".generated.ts");
}

export function isScanned(file: string): boolean {
  if (isSkipped(file)) return false;
  if (SCANNED_DIRS.some((d) => file.startsWith(d))) return true;
  return !file.includes("/") && (ROOT_CONFIG_FILES.has(file) || glob("*.config.*").match(file));
}

// A scanned file's bytes decoded as tsc reads a source file: a UTF-16 byte-order mark (FF FE
// little-endian, FE FF big-endian) selects UTF-16, and anything else is UTF-8 with its BOM dropped.
// tsc 7 type-checks a UTF-16 file, so a spelling in one is code; read as UTF-8 it would be
// interleaved with NUL bytes and match nothing. tenant-alias decodes through this function too.
export function decodeSource(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}

// A tracked symlink is read through to its target, so a hit is reported under the link's own
// path and an `in` glob applies to it (a linked apps/*/next.config.ts is the app's config). A link
// that dangles, or whose target is not a regular file inside the repository, cannot be scanned,
// so the run fails naming it rather than passing it unread. Every scanned file is read, a NUL byte
// included (ADR 0002 D2 skips no binary file): a source file holding one is still code.
function readText(root: string, file: string): string | null {
  const abs = join(root, file);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(abs);
  } catch {
    return null; // tracked but deleted in the working tree
  }
  if (!stat.isSymbolicLink() && !stat.isFile()) return null;
  return decodeSource(readFileSync(stat.isSymbolicLink() ? linkTarget(root, file) : abs));
}

function linkTarget(root: string, file: string): string {
  const abs = join(root, file);
  const inside = `${realpathSync(root)}${sep}`;
  let real: string | null;
  try {
    real = realpathSync(abs);
  } catch {
    real = null; // a dangling link
  }
  if (real?.startsWith(inside) && statSync(real).isFile()) return real;
  throw new Error(
    `never-build: ${file} is a symlink to ${readlinkSync(abs)}, not a regular file inside the repository, so it cannot be scanned`,
  );
}

// `"alias": "npm:<name>@<range>"` installs <name>.
function aliasTarget(spec: unknown): string | null {
  if (typeof spec !== "string" || !spec.startsWith("npm:")) return null;
  const target = spec.slice(4);
  const at = target.indexOf("@", 1);
  return at < 0 ? target : target.slice(0, at);
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The first `"<key>":` after the field's own key; 0 when the layout defeats the search.
function lineOfKey(lines: string[], field: string, key: string): number {
  const keyAt = (name: string, from: number) => {
    const needle = new RegExp(`${escapeRegex(JSON.stringify(name))}\\s*:`);
    return lines.findIndex((l, n) => n >= from && needle.test(l));
  };
  const i = keyAt(key, Math.max(keyAt(field, 0), 0));
  return i < 0 ? 0 : i + 1;
}

function scanPaths(files: string[], rules: Rule[], hits: Hit[]): void {
  for (const rule of rules) {
    const seen = new Set<string>();
    for (const file of files) {
      const segments = file.split("/");
      for (let k = 1; k <= segments.length; k++) {
        const candidate = segments.slice(0, k).join("/");
        const isDir = k < segments.length;
        const g = glob(rule.pattern);
        if (g.match(candidate) || (isDir && g.match(`${candidate}/`))) {
          if (!seen.has(candidate)) {
            seen.add(candidate);
            hits.push({ file: candidate, line: 0, rule, match: candidate });
          }
          break;
        }
      }
    }
  }
}

function scanDeps(root: string, files: string[], rules: Rule[], hits: Hit[]): void {
  for (const file of files) {
    if (file !== "package.json" && !file.endsWith("/package.json")) continue;
    const text = readText(root, file);
    if (text === null) continue;
    let manifest: unknown;
    try {
      manifest = JSON.parse(text);
    } catch (e) {
      throw new Error(`never-build: ${file} is not valid JSON: ${(e as Error).message}`);
    }
    if (typeof manifest !== "object" || manifest === null) continue;
    const lines = text.split(/\r?\n/);
    const seen = new Set<string>();
    for (const field of DEP_FIELDS) {
      const deps = (manifest as Record<string, unknown>)[field];
      if (typeof deps !== "object" || deps === null) continue;
      for (const [key, spec] of Object.entries(deps)) {
        const names = [key, aliasTarget(spec)].filter((n): n is string => n !== null);
        for (const rule of rules) {
          const name = names.find((n) => matchesDep(rule.pattern, n));
          if (name === undefined) continue;
          const line = lineOfKey(lines, field, key);
          const id = `${line}\0${rule.line}`;
          if (seen.has(id)) continue;
          seen.add(id);
          hits.push({ file, line, rule, match: name });
        }
      }
    }
  }
}

function scanContent(root: string, files: string[], rules: Rule[], hits: Hit[]): void {
  for (const file of files) {
    if (!isScanned(file)) continue;
    const applicable = rules.filter(
      (r) =>
        (r.kind === "code" || file.endsWith(".sql")) &&
        (r.in === null || r.in.some((g) => globMatches(g, file))),
    );
    if (applicable.length === 0) continue;
    const text = readText(root, file);
    if (text === null) continue;
    text.split(/\r?\n/).forEach((content, i) => {
      for (const rule of applicable) {
        const match = finderFor(rule)(content);
        if (match !== null) hits.push({ file, line: i + 1, rule, match });
      }
    });
  }
}

/** An allow silences a hit in a file its glob matches, when it names the rule's own spelling or matches the hit. */
function allowFor(hit: Hit, allows: Allow[]): Allow | undefined {
  return allows.find(
    (a) =>
      globMatches(a.glob, hit.file) &&
      (a.pattern === hit.rule.pattern || finderFor(a)(hit.match) !== null),
  );
}

export function scanNeverBuild(
  root: string,
  list: NeverBuildList,
  files: string[] = listRepoFiles(root),
): ScanResult {
  const kept = files.filter((f) => !isSkipped(f));
  const all: Hit[] = [];
  scanPaths(
    kept,
    list.rules.filter((r) => r.kind === "path"),
    all,
  );
  scanDeps(
    root,
    kept,
    list.rules.filter((r) => r.kind === "dep"),
    all,
  );
  scanContent(
    root,
    kept,
    list.rules.filter((r) => r.kind === "code" || r.kind === "sql"),
    all,
  );
  all.sort((a, b) =>
    a.file === b.file ? a.line - b.line || a.rule.line - b.rule.line : a.file < b.file ? -1 : 1,
  );
  const hits: Hit[] = [];
  const silenced: Hit[] = [];
  const used = new Set<Allow>();
  for (const hit of all) {
    const allow = allowFor(hit, list.allows);
    if (allow) {
      used.add(allow);
      silenced.push(hit);
    } else {
      hits.push(hit);
    }
  }
  return { hits, silenced, unusedAllows: list.allows.filter((a) => !used.has(a)) };
}

/** `<file>:<line>: <kind> <pattern> — row <n>: <reason>`; a path hit reports line 0. */
export function formatHit(hit: Hit): string {
  const { kind, pattern, row, reason } = hit.rule;
  return `${hit.file}:${hit.line}: ${kind} ${pattern} — row ${row}: ${reason}`;
}

export function formatUnusedAllow(allow: Allow, source = LIST_FILE): string {
  return `${source}:${allow.line}: allow ${allow.glob} ${allow.pattern} — silences nothing; remove it`;
}

if (import.meta.main) {
  let list: NeverBuildList;
  try {
    list = loadNeverBuild();
  } catch (e) {
    console.log(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
  let result: ScanResult;
  try {
    result = scanNeverBuild(REPO_ROOT, list);
  } catch (e) {
    console.log(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
  for (const hit of result.hits) console.log(formatHit(hit));
  for (const allow of result.unusedAllows) console.log(formatUnusedAllow(allow, list.source));
  if (result.hits.length > 0 || result.unusedAllows.length > 0) process.exit(1);
  console.log(`never-build: ${list.rules.length} rules, clean`);
}
