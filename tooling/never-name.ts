// never-name gate (ADR 0001 D2, DZ-72): no text file carries a token whose SHA-256 is listed in
// never-name.sha256. The list holds hashes only, so it never carries a word, and nothing here
// ever prints a token — a hit is reported as file:line and the hash's first 8 hex characters.
// Standalone in B01/S2; B03/S1 folds it into docs:check as the never-name leg.
//
// Listing: `git ls-files -co --exclude-standard` — every tracked file (the contract) plus every
// untracked file git does not ignore, so a new file is caught before it is first committed. On a
// clean checkout (CI) the untracked half is empty and the scan equals `git ls-files`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..");
export const LIST_PATH = join(import.meta.dir, "never-name.sha256");

const HASH_LINE = /^[0-9a-f]{64}$/;
const TOKEN_SPLIT = /[^a-z0-9]+/;
const SKIPPED_NAMES = new Set(["bun.lock"]);
// A hook or wrapper may export these; they would point `git -C <root>` at another repository.
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

export type HashList = { hashes: ReadonlySet<string>; errors: string[] };
export type Hit = { file: string; line: number; prefix: string };
// A path hit names the path by its 1-based position in `git ls-files -co --exclude-standard`,
// because printing the path would print the token.
export type PathHit = { index: number; prefix: string };
export type Scan = { scanned: string[]; hits: Hit[]; pathHits: PathHit[] };
export type Report = { ok: boolean; scanned: number; problems: string[] };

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

export function sha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return env;
}

export function listFiles(root: string): string[] {
  const out = execFileSync("git", ["-C", root, "ls-files", "-z", "-co", "--exclude-standard"], {
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(out.split("\0").filter((path) => path !== ""))].sort();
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

export function scanText(
  file: string,
  text: string,
  hashes: ReadonlySet<string>,
  cache: Map<string, string> = new Map(),
): Hit[] {
  const hits: Hit[] = [];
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
        hits.push({ file, line: i + 1, prefix: hash.slice(0, 8) });
      }
    }
  });
  return hits;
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

export function scanTree(root: string, hashes: ReadonlySet<string>): Scan {
  const cache = new Map<string, string>();
  const scanned: string[] = [];
  const hits: Hit[] = [];
  const pathHits: PathHit[] = [];
  const files = listFiles(root);
  files.forEach((file, i) => {
    pathHits.push(...scanPath(i + 1, file, hashes, cache));
  });
  for (const file of files) {
    if (SKIPPED_NAMES.has(basename(file))) continue;
    const text = readText(join(root, file));
    if (text === null) continue;
    scanned.push(file);
    hits.push(...scanText(file, text, hashes, cache));
  }
  return { scanned, hits, pathHits };
}

export function formatHit(hit: Hit): string {
  return `${hit.file}:${hit.line}: ${hit.prefix}`;
}

export function formatPathHit(hit: PathHit): string {
  return `path #${hit.index} in \`git ls-files -co --exclude-standard\`: ${hit.prefix}`;
}

export function checkNeverName(root = REPO_ROOT, listPath = LIST_PATH): Report {
  const list = readList(listPath);
  const { scanned, hits, pathHits } = scanTree(root, list.hashes);
  const problems = [...list.errors, ...pathHits.map(formatPathHit), ...hits.map(formatHit)];
  return { ok: problems.length === 0, scanned: scanned.length, problems };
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
  console.log(`never-name: ${report.scanned} files scanned, ${report.problems.length} problem(s)`);
  process.exit(report.ok ? 0 : 1);
}
