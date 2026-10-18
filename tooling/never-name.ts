// never-name gate (ADR 0001 D2, ADR 0025 D1): no text file but bun.lock outside AGENT_TOOLING_PATHS
// holds a never-name.sha256 token. A hit names file:line or git's path position, never the token.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..");
export const LIST_PATH = join(import.meta.dir, "never-name.sha256");
// The listing a path position counts in, spelled as a reader runs it.
export const LISTING = "git ls-files -co --exclude-standard";

const HASH_LINE = /^[0-9a-f]{64}$/;
const TOKEN_SPLIT = /[^a-z0-9]+/;
const SKIPPED_NAMES = new Set(["bun.lock"]);
export const AGENT_TOOLING_PATHS: readonly string[] = [
  ".claude/rules/standards/",
  ".claude/skills/pr-review-hardening/SKILL.md",
  ".claude/pr-review-hardening.profile.md",
  ".astack/",
  "docs/agents/",
];
// A hook or wrapper may export these; they would point `git -C <root>` at another repository.
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

export type HashList = { hashes: ReadonlySet<string>; errors: string[] };
export type Hit = { file: string; line: number; prefix: string };
// A path that carries a listed token is named by its 1-based position in the raw output of
// `git ls-files -co --exclude-standard` (git's order, duplicates kept), because printing the path
// would print the token. A content hit in such a file is named the same way and carries its line.
export type PathHit = { index: number; line?: number; prefix: string };
export type Scan = { scanned: string[]; agentTooling: string[]; hits: Hit[]; pathHits: PathHit[] };
export type Report = { ok: boolean; scanned: number; agentTooling: number; problems: string[] };

// One hash per line, 64 lowercase hex characters, nothing else; a single trailing newline is
// allowed. A bad line is reported by number only — it may be a word pasted by mistake.
export function parseList(text: string, label = "never-name.sha256"): HashList {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const hashes = new Set<string>();
  const errors: string[] = [];
  lines.forEach((line, i) => {
    if (HASH_LINE.test(line)) hashes.add(line);
    else errors.push(`${label}:${i + 1}: not 64 lowercase hex characters`);
  });
  return { hashes, errors };
}

export function readList(path = LIST_PATH): HashList {
  return parseList(readFileSync(path, "utf8"), basename(path));
}

export function isAgentTooling(path: string): boolean {
  return AGENT_TOOLING_PATHS.some((entry) =>
    entry.endsWith("/") ? path.startsWith(entry) : path === entry,
  );
}

export function sha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return env;
}

// Git's own order, unsorted and with duplicates: untracked files come first and an unmerged path is
// listed once per stage, so entry n is line n of LISTING's output.
export function listFiles(root: string): string[] {
  const out = execFileSync("git", ["-C", root, "ls-files", "-z", "-co", "--exclude-standard"], {
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\0").filter((path) => path !== "");
}

// Git stores a symlink as its target path, so that string is what gets scanned; a path listed
// but missing from disk (deleted, not yet staged) or not a regular file is skipped.
function readText(path: string): string | null {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink()) return readlinkSync(path);
  if (!stat.isFile()) return null;
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return null;
  return bytes.toString("utf8");
}

// The token stays inside this module: callers get the line and the hash prefix only.
type Match = { line: number; prefix: string };

function matchText(text: string, hashes: ReadonlySet<string>, cache: Map<string, string>): Match[] {
  const matches: Match[] = [];
  const lines = text.toLowerCase().split("\n");
  lines.forEach((line, i) => {
    const seen = new Set<string>();
    for (const token of line.split(TOKEN_SPLIT)) {
      if (token === "") continue;
      let hash = cache.get(token);
      if (hash === undefined) {
        hash = sha256(token);
        cache.set(token, hash);
      }
      if (hashes.has(hash) && !seen.has(hash)) {
        seen.add(hash);
        matches.push({ line: i + 1, prefix: hash.slice(0, 8) });
      }
    }
  });
  return matches;
}

export function scanText(
  file: string,
  text: string,
  hashes: ReadonlySet<string>,
  cache: Map<string, string> = new Map(),
): Hit[] {
  return matchText(text, hashes, cache).map(({ line, prefix }) => ({ file, line, prefix }));
}

export function scanPath(
  index: number,
  path: string,
  hashes: ReadonlySet<string>,
  cache: Map<string, string> = new Map(),
): PathHit[] {
  const found = new Set<string>();
  for (const hit of scanText(path, path, hashes, cache)) found.add(hit.prefix);
  return [...found].map((prefix) => ({ index, prefix }));
}

// True when any part of the lower-cased path's words, part of a longer word included
// (`<token>Client.ts`), hashes to a listed entry: printing such a path would print a token.
function pathCarriesToken(path: string, hashes: ReadonlySet<string>): boolean {
  for (const word of path.toLowerCase().split(TOKEN_SPLIT)) {
    for (let start = 0; start < word.length; start++) {
      for (let end = start + 1; end <= word.length; end++) {
        if (hashes.has(sha256(word.slice(start, end)))) return true;
      }
    }
  }
  return false;
}

export function scanTree(root: string, hashes: ReadonlySet<string>): Scan {
  const cache = new Map<string, string>();
  const scanned: string[] = [];
  const agentTooling: string[] = [];
  const hits: Hit[] = [];
  const pathHits: PathHit[] = [];
  // A path listed more than once (an unmerged one) keeps its first position.
  const positions = new Map<string, number>();
  listFiles(root).forEach((file, i) => {
    if (!positions.has(file)) positions.set(file, i + 1);
  });
  const hidden = new Map<string, number>();
  for (const [file, index] of positions) {
    if (isAgentTooling(file)) continue;
    const found = scanPath(index, file, hashes, cache);
    if (found.length > 0) hidden.set(file, index);
    pathHits.push(...found);
  }
  for (const file of [...positions.keys()].sort()) {
    if (isAgentTooling(file)) {
      agentTooling.push(file);
      continue;
    }
    if (SKIPPED_NAMES.has(basename(file))) continue;
    const text = readText(join(root, file));
    if (text === null) continue;
    scanned.push(file);
    const matches = matchText(text, hashes, cache);
    if (matches.length === 0) continue;
    // A path that holds a listed token inside a longer word (`<token>Client.ts`) is no path hit,
    // but printing it would print that token — whichever token the content matched — so such a
    // file's content hits are named by position too.
    const byPosition = hidden.has(file) || pathCarriesToken(file, hashes);
    const index = hidden.get(file) ?? positions.get(file) ?? 0;
    for (const { line, prefix } of matches) {
      if (byPosition) pathHits.push({ index, line, prefix });
      else hits.push({ file, line, prefix });
    }
  }
  pathHits.sort((a, b) => a.index - b.index || (a.line ?? 0) - (b.line ?? 0));
  return { scanned, agentTooling, hits, pathHits };
}

export function formatHit(hit: Hit): string {
  return `${hit.file}:${hit.line}: ${hit.prefix}`;
}

// The path itself is never printed: the command that prints it is.
export function formatPathHit(hit: PathHit): string {
  const where = `path #${hit.index} (\`${LISTING} | sed -n '${hit.index}p'\`)`;
  return hit.line === undefined ? `${where}: ${hit.prefix}` : `${where}:${hit.line}: ${hit.prefix}`;
}

export function checkNeverName(root = REPO_ROOT, listPath = LIST_PATH): Report {
  const list = readList(listPath);
  const { scanned, agentTooling, hits, pathHits } = scanTree(root, list.hashes);
  const problems = [...list.errors, ...pathHits.map(formatPathHit), ...hits.map(formatHit)];
  return {
    ok: problems.length === 0,
    scanned: scanned.length,
    agentTooling: agentTooling.length,
    problems,
  };
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const root = resolve(flag(args, "--root") ?? REPO_ROOT);
  const listPath = resolve(flag(args, "--list") ?? LIST_PATH);
  const report = checkNeverName(root, listPath);
  for (const problem of report.problems) console.error(problem);
  console.log(
    `never-name: ${report.scanned} files scanned, ${report.agentTooling} agent tooling files skipped, ${report.problems.length} problem(s)`,
  );
  process.exit(report.ok ? 0 : 1);
}
