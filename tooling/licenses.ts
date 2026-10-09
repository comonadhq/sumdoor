// licenses gate (ADR 0001 D3–D4): every package resolved in bun.lock — shipped or not, direct or
// transitive — is judged by the licence its installed package.json declares, and NOTICE.md §2.2
// is rendered from the packages the apps ship. Standalone in B01/S2; B03/S1 folds it into
// docs:check as the licenses leg, behaviour unchanged.
//
//   bun tooling/licenses.ts            the table on stdout
//   bun tooling/licenses.ts --write    render NOTICE.md §2.2
//   bun tooling/licenses.ts --check    exit 1 when §2.2 is stale or any package fails
//
// The core (lockfile, SPDX evaluation, judging, rendering) is pure; `audit` and `main` read the disk.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..");

// Source: ADR 0001 D4.
export const ALLOWED: readonly string[] = [
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "CC0-1.0",
  "Unlicense",
];
// Source: ADR 0001 D3 — §2.2 counts shipped packages under these and names every other one.
export const COUNTED_ONLY: readonly string[] = [
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "CC0-1.0",
  "Unlicense",
];
// Source: ADR 0001 D4 — refused, never excepted: the GPL family (Lesser and Affero included),
// SSPL, BUSL and non-commercial or source-available terms. Matched anywhere in an id, a WITH
// exception or a non-SPDX value.
const REFUSED: ReadonlyArray<readonly [RegExp, string]> = [
  [/gpl/i, "GPL family"],
  [/sspl/i, "SSPL"],
  [/busl|business source/i, "BUSL"],
  [/cc-by-nc|non-?commercial/i, "non-commercial"],
  [/elastic(?:-2\.0|[\s-]licen[cs]e)/i, "Elastic-2.0"],
  [/commons[\s-]*clause/i, "Commons Clause"],
];

export type LicenceException = { package: string; licence: string; reason: string };
export type VendoredSource = { path: string; component: string; licence: string };
export type Policy = {
  fontPackages: readonly string[];
  exceptions: readonly LicenceException[];
  vendored: readonly VendoredSource[];
};

// OFL-1.1 is allowed only for these packages (ADR 0001 D4); the fonts arrive with B06/S1.
export const FONT_PACKAGES: readonly string[] = [];

// Anything neither allowed nor refused, each row's licence read by hand from the package's own
// files and approved by the owner in review. `package` is a name, or name@version to pin one.
export const EXCEPTIONS: readonly LicenceException[] = [
  {
    package: "caniuse-lite",
    licence: "CC-BY-4.0",
    reason:
      "browser-support data tables that `next` depends on; package.json declares CC-BY-4.0 and the package's LICENSE file is the Creative Commons Attribution 4.0 International text — a permissive attribution licence on data, credited by the package's row in NOTICE.md §2.2",
  },
];

// Tool-generated permissive source vendored into the tree (ADR 0001 D2); B06/S1 adds the base
// components. Each row is judged by the allowlist alone and needs its NOTICE.md §2.1 row.
export const VENDORED: readonly VendoredSource[] = [];

export const POLICY: Policy = {
  fontPackages: FONT_PACKAGES,
  exceptions: EXCEPTIONS,
  vendored: VENDORED,
};

export const BEGIN_MARKER = "<!-- licenses:begin -->";
export const END_MARKER = "<!-- licenses:end -->";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// --- bun.lock -------------------------------------------------------------------------------

// JSON with comments and trailing commas, as Bun writes its text lockfile.
export function parseJsonc(text: string): unknown {
  const skip = (from: number): number => {
    let i = from;
    for (;;) {
      while (i < text.length && " \t\r\n".includes(text[i] as string)) i++;
      if (text.startsWith("//", i)) {
        const end = text.indexOf("\n", i);
        i = end === -1 ? text.length : end;
      } else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        i = end === -1 ? text.length : end + 2;
      } else {
        return i;
      }
    }
  };
  let out = "";
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      i = skip(i);
    } else if (c === ",") {
      const next = text[skip(i + 1)];
      if (next !== "}" && next !== "]") out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out);
}

export type LockEntry = { key: string; name: string; version: string; meta: Json };
export type Lockfile = {
  workspaces: ReadonlyMap<string, Json>;
  entries: ReadonlyMap<string, LockEntry>;
  patched: readonly string[];
};

// "name@version", the name possibly scoped; the version may itself hold "@" (a tarball URL).
export function splitIdent(ident: string): { name: string; version: string } | null {
  const at = ident.indexOf("@", 1);
  return at <= 0 ? null : { name: ident.slice(0, at), version: ident.slice(at + 1) };
}

export function parseLockfile(text: string): Lockfile {
  const doc = parseJsonc(text);
  if (!isRecord(doc) || !isRecord(doc.workspaces) || !isRecord(doc.packages)) {
    throw new Error("bun.lock: expected `workspaces` and `packages` objects");
  }
  const workspaces = new Map<string, Json>();
  for (const [path, manifest] of Object.entries(doc.workspaces)) {
    if (isRecord(manifest)) workspaces.set(path, manifest);
  }
  const entries = new Map<string, LockEntry>();
  for (const [key, value] of Object.entries(doc.packages)) {
    const tuple: unknown[] = Array.isArray(value) ? value : [];
    const ident = tuple[0];
    const parts = typeof ident === "string" ? splitIdent(ident) : null;
    if (parts === null)
      throw new Error(`bun.lock: packages["${key}"] is not a [name@version, …] tuple`);
    entries.set(key, { key, ...parts, meta: tuple.slice(1).find(isRecord) ?? {} });
  }
  const patched = isRecord(doc.patchedDependencies) ? Object.keys(doc.patchedDependencies) : [];
  return { workspaces, entries, patched };
}

// A lock key is the install path: "a/@scope/b/c" is c inside @scope/b inside a.
export function keySegments(key: string): string[] {
  const parts = key.split("/");
  const segments: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    if (part.startsWith("@") && i + 1 < parts.length) {
      segments.push(`${part}/${parts[i + 1]}`);
      i++;
    } else {
      segments.push(part);
    }
  }
  return segments;
}

// Node resolution over lock keys: the nearest enclosing scope that holds the name wins.
export function resolveDependency(lock: Lockfile, scope: readonly string[], name: string) {
  for (let depth = scope.length; depth >= 0; depth--) {
    const hit = lock.entries.get([...scope.slice(0, depth), name].join("/"));
    if (hit) return hit;
  }
  return undefined;
}

const names = (manifest: Json, field: string): string[] => {
  const value = manifest[field];
  return isRecord(value) ? Object.keys(value) : [];
};

export const isWorkspace = (entry: LockEntry): boolean =>
  entry.version.startsWith("workspace:") || entry.version.startsWith("root:");

export const isPlatformSpecific = (meta: Json): boolean =>
  "os" in meta || "cpu" in meta || "libc" in meta;

// The lock keys reachable from the `dependencies` (and optional ones) of apps/*, through
// production edges only; a Nech package on the way is walked through, never counted.
export function shippedKeys(lock: Lockfile): { keys: Set<string>; unresolved: string[] } {
  const keys = new Set<string>();
  const unresolved: string[] = [];
  const walked = new Set<string>();
  const ownFields = ["dependencies", "optionalDependencies"];
  const queue: Array<{ from: string; scope: string[]; manifest: Json; fields: string[] }> = [];
  for (const [path, manifest] of lock.workspaces) {
    if (!/^apps\/[^/]+$/.test(path)) continue;
    walked.add(path);
    const scope = typeof manifest.name === "string" ? [manifest.name] : [];
    queue.push({ from: path, scope, manifest, fields: ownFields });
  }
  for (let item = queue.pop(); item; item = queue.pop()) {
    for (const field of item.fields) {
      for (const name of names(item.manifest, field)) {
        const hit = resolveDependency(lock, item.scope, name);
        if (!hit) {
          if (field === "dependencies") unresolved.push(`${item.from} → ${name}`);
          continue;
        }
        if (isWorkspace(hit)) {
          const path = hit.version.slice(hit.version.indexOf(":") + 1);
          const manifest = lock.workspaces.get(path);
          if (manifest && !walked.has(path)) {
            walked.add(path);
            queue.push({ from: path, scope: [hit.name], manifest, fields: ownFields });
          }
          continue;
        }
        if (keys.has(hit.key)) continue;
        keys.add(hit.key);
        queue.push({
          from: hit.key,
          scope: keySegments(hit.key),
          manifest: hit.meta,
          fields: [...ownFields, "peerDependencies"],
        });
      }
    }
  }
  return { keys, unresolved };
}

// --- SPDX ----------------------------------------------------------------------------------

export type Expr =
  | { kind: "licence"; id: string; exception: string | null }
  | { kind: "and" | "or"; left: Expr; right: Expr };

type Leaf = Extract<Expr, { kind: "licence" }>;

const LICENCE_ID =
  /^(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+$|^[A-Za-z0-9.-]+\+?$/;
const EXCEPTION_ID = /^(?:DocumentRef-[A-Za-z0-9.-]+:)?[A-Za-z0-9.-]+$/;
const OPERATORS = new Set(["AND", "OR", "WITH"]);

// SPDX license expression: WITH binds tightest, then AND, then OR; operators in any case.
// Returns null for anything that is not a well-formed expression.
export function parseSpdx(text: string): Expr | null {
  const tokens = text.replace(/[()]/g, " $& ").trim().split(/\s+/).filter(Boolean);
  let pos = 0;
  const operator = (word: string) => tokens[pos]?.toUpperCase() === word;
  const isWord = (token: string | undefined, shape: RegExp): token is string =>
    token !== undefined && !OPERATORS.has(token.toUpperCase()) && shape.test(token);
  const atom = (): Expr | null => {
    const token = tokens[pos++];
    if (token === "(") {
      const inner = or();
      return inner && tokens[pos++] === ")" ? inner : null;
    }
    if (!isWord(token, LICENCE_ID)) return null;
    if (!operator("WITH")) return { kind: "licence", id: token, exception: null };
    pos++;
    const exception = tokens[pos++];
    return isWord(exception, EXCEPTION_ID) ? { kind: "licence", id: token, exception } : null;
  };
  const chain = (kind: "and" | "or", next: () => Expr | null): Expr | null => {
    let left = next();
    while (left && operator(kind.toUpperCase())) {
      pos++;
      const right = next();
      left = right ? { kind, left, right } : null;
    }
    return left;
  };
  const and = () => chain("and", atom);
  const or = (): Expr | null => chain("or", and);
  const expr = tokens.length > 0 ? or() : null;
  return expr && pos === tokens.length ? expr : null;
}

export function refusedMarker(text: string): string | null {
  return REFUSED.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

// `-or-later`, `-only` and `+` are judged by the base licence (ADR 0001 D4).
export const baseLicence = (id: string): string =>
  id.replace(/\+$/, "").replace(/-(?:or-later|only)$/i, "");

const leaves = (expr: Expr): Leaf[] =>
  expr.kind === "licence" ? [expr] : [...leaves(expr.left), ...leaves(expr.right)];

// The base ids an EXCEPTIONS row's licence names, lower-cased; none for free text.
export function licenceIds(text: string): Set<string> {
  const expr = parseSpdx(text);
  return new Set(expr ? leaves(expr).map((leaf) => baseLicence(leaf.id).toLowerCase()) : []);
}

type State = "allowed" | "refused" | "unlisted";
type Outcome = { state: State; notes: string[] };
type Subject = { name: string; patched: boolean };

const ALLOWED_LOWER = new Set(ALLOWED.map((id) => id.toLowerCase()));
const NO_IDS: ReadonlySet<string> = new Set();

function judgeLeaf(
  leaf: Leaf,
  subject: Subject,
  policy: Policy,
  extra: ReadonlySet<string>,
): Outcome {
  const shown = leaf.exception ? `${leaf.id} WITH ${leaf.exception}` : leaf.id;
  const marker = refusedMarker(leaf.id) ?? (leaf.exception ? refusedMarker(leaf.exception) : null);
  if (marker) return { state: "refused", notes: [`${shown} (${marker})`] };
  const base = baseLicence(leaf.id);
  if (/^OFL-1\.1(?:-(?:no-)?RFN)?$/i.test(base)) {
    return policy.fontPackages.includes(subject.name)
      ? { state: "allowed", notes: [] }
      : { state: "refused", notes: [`${shown} outside FONT_PACKAGES`] };
  }
  if (/^MPL-2\.0$/i.test(base)) {
    return subject.patched
      ? { state: "refused", notes: [`${shown} patched through patchedDependencies`] }
      : { state: "allowed", notes: [] };
  }
  const lower = base.toLowerCase();
  if (ALLOWED_LOWER.has(lower) || extra.has(lower)) return { state: "allowed", notes: [] };
  return { state: "unlisted", notes: [`${shown} is not on the allowlist`] };
}

// OR passes if either side passes; AND only if both do.
function evaluate(expr: Expr, judge: (leaf: Leaf) => Outcome): Outcome {
  if (expr.kind === "licence") return judge(expr);
  const left = evaluate(expr.left, judge);
  const right = evaluate(expr.right, judge);
  const states = [left.state, right.state];
  const notes = [...left.notes, ...right.notes];
  if (expr.kind === "or" && states.includes("allowed")) return { state: "allowed", notes: [] };
  if (expr.kind === "and" && states.every((state) => state === "allowed")) {
    return { state: "allowed", notes: [] };
  }
  const refused = expr.kind === "or" ? !states.includes("unlisted") : states.includes("refused");
  return { state: refused ? "refused" : "unlisted", notes };
}

export type Candidate = {
  name: string;
  version: string;
  declared: string | null;
  patched: boolean;
};
export type Verdict = {
  ok: boolean;
  licence: string;
  basis: "allowlist" | "exception" | "refused" | "unlisted";
  reason: string;
};

export function findException(
  exceptions: readonly LicenceException[],
  name: string,
  version: string,
): LicenceException | undefined {
  return exceptions.find((row) => row.package === name || row.package === `${name}@${version}`);
}

// A missing or non-SPDX value passes only on an EXCEPTIONS row whose hand-read licence is not
// refused; the row's own ids count as allowed for that package alone.
function byException(
  pkg: Candidate,
  policy: Policy,
  exception: LicenceException | undefined,
  shown: string,
  why: string,
): Verdict {
  if (!exception) {
    return {
      ok: false,
      licence: shown,
      basis: "unlisted",
      reason: `${why}: needs an EXCEPTIONS row`,
    };
  }
  const marker = refusedMarker(exception.licence);
  const expr = parseSpdx(exception.licence);
  const read = expr
    ? evaluate(expr, (leaf) => judgeLeaf(leaf, pkg, policy, licenceIds(exception.licence)))
    : null;
  if (marker || (read && read.state !== "allowed")) {
    const notes = marker ? `${exception.licence} (${marker})` : (read?.notes.join("; ") ?? "");
    return {
      ok: false,
      licence: exception.licence,
      basis: "refused",
      reason: `${why}; the EXCEPTIONS row reads ${notes}: refused, never excepted`,
    };
  }
  return {
    ok: true,
    licence: exception.licence,
    basis: "exception",
    reason: `${why}; ${exception.reason}`,
  };
}

export function judgeLicence(pkg: Candidate, policy: Policy): Verdict {
  const exception = findException(policy.exceptions, pkg.name, pkg.version);
  const declared = pkg.declared?.trim() || null;
  if (declared === null) return byException(pkg, policy, exception, "none declared", "no licence");
  const expr = parseSpdx(declared);
  if (expr === null) {
    const marker = refusedMarker(declared);
    if (marker) {
      const reason = `names a refused licence (${marker}): never excepted`;
      return { ok: false, licence: declared, basis: "refused", reason };
    }
    return byException(pkg, policy, exception, declared, "not an SPDX expression");
  }
  const strict = evaluate(expr, (leaf) => judgeLeaf(leaf, pkg, policy, NO_IDS));
  if (strict.state === "allowed")
    return { ok: true, licence: declared, basis: "allowlist", reason: "" };
  const notes = strict.notes.join("; ");
  if (strict.state === "refused") {
    return { ok: false, licence: declared, basis: "refused", reason: `${notes}: never excepted` };
  }
  if (!exception) {
    return {
      ok: false,
      licence: declared,
      basis: "unlisted",
      reason: `${notes}: needs an EXCEPTIONS row`,
    };
  }
  const relaxed = evaluate(expr, (leaf) =>
    judgeLeaf(leaf, pkg, policy, licenceIds(exception.licence)),
  );
  if (relaxed.state === "allowed") {
    return { ok: true, licence: declared, basis: "exception", reason: exception.reason };
  }
  const reason = `the EXCEPTIONS row (${exception.licence}) does not cover ${relaxed.notes.join("; ")}`;
  return { ok: false, licence: declared, basis: "unlisted", reason };
}

// package.json `license` (an SPDX string, or the old { type } object), else the legacy
// `licenses` array, read as a choice between its entries.
export function declaredLicence(manifest: Json): string | null {
  const one = (value: unknown): string | null => {
    if (typeof value === "string") return value.trim() || null;
    if (isRecord(value) && typeof value.type === "string") return value.type.trim() || null;
    return null;
  };
  const licence = one(manifest.license);
  if (licence !== null || !Array.isArray(manifest.licenses))
    return licence ?? one(manifest.licenses);
  const ids = manifest.licenses.map(one).filter((id): id is string => id !== null);
  if (ids.length <= 1) return ids[0] ?? null;
  return `(${ids.map((id) => (id.includes(" ") ? `(${id})` : id)).join(" OR ")})`;
}

export const isPatched = (keys: readonly string[], name: string, version: string): boolean =>
  keys.some((key) => key === name || key === `${name}@${version}`);

// --- checks ----------------------------------------------------------------------------------

export type PackageReport = Candidate & {
  shipped: boolean;
  platform: boolean;
  source: "installed" | "lockfile" | "absent";
  verdict: Verdict | null; // null: skipped, not installed on this platform
};

export function checkExceptions(policy: Policy, packages: readonly PackageReport[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of policy.exceptions) {
    const label = `EXCEPTIONS ${row.package || "(no package)"}`;
    if (!row.package.trim() || !row.licence.trim() || !row.reason.trim()) {
      problems.push(`${label}: package, licence and reason are all required`);
    }
    if (seen.has(row.package)) problems.push(`${label}: listed twice`);
    seen.add(row.package);
    const marker = refusedMarker(row.licence);
    if (marker) {
      problems.push(
        `${label}: ${row.licence} is refused (${marker}); an exception never covers it`,
      );
    }
    const matches = packages.filter((p) => findException([row], p.name, p.version));
    if (matches.length === 0) {
      problems.push(`${label}: matches no package in bun.lock`);
      continue;
    }
    const without = { ...policy, exceptions: policy.exceptions.filter((other) => other !== row) };
    const judged = matches.filter((p) => p.source !== "absent");
    if (judged.length > 0 && judged.every((p) => judgeLicence(p, without).ok)) {
      problems.push(`${label}: not needed — every matching package passes the allowlist`);
    }
  }
  return problems;
}

// The body rows of the first table under `### <heading> `, split into trimmed cells.
export function noticeRows(notice: string, heading: string): string[][] {
  const lines = notice.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`### ${heading} `));
  if (start === -1) return [];
  const rows: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3} /.test(line)) break;
    if (!line.startsWith("|") || /^\|[\s|:-]+$/.test(line.trim())) continue;
    rows.push(
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
  }
  return rows.slice(1);
}

export function checkVendored(
  policy: Policy,
  notice: string,
  exists: (path: string) => boolean,
): string[] {
  const problems: string[] = [];
  const rows = noticeRows(notice, "2.1");
  for (const row of policy.vendored) {
    const label = `VENDORED ${row.path || "(no path)"}`;
    if (!row.path.trim() || !row.component.trim() || !row.licence.trim()) {
      problems.push(`${label}: path, component and licence are all required`);
      continue;
    }
    const expr = parseSpdx(row.licence);
    const subject = { name: row.component, patched: false };
    const outcome = expr
      ? evaluate(expr, (leaf) => judgeLeaf(leaf, subject, policy, NO_IDS))
      : null;
    if (outcome?.state !== "allowed") {
      const notes = outcome ? ` (${outcome.notes.join("; ")})` : " (not an SPDX expression)";
      problems.push(
        `${label}: ${row.licence} is outside the allowlist${notes}; nothing else is vendored`,
      );
    }
    if (!exists(row.path)) problems.push(`${label}: the path does not exist`);
    const path = row.path.replace(/\/+$/, "");
    const listed = rows.some(
      (cells) =>
        (cells[0] ?? "").toLowerCase().includes(row.component.toLowerCase()) &&
        cells.join("|").includes(path) &&
        (cells[1] ?? "").toLowerCase().includes(row.licence.toLowerCase()),
    );
    if (!listed) {
      problems.push(
        `${label}: no NOTICE.md §2.1 row names ${row.component}, its path and ${row.licence}`,
      );
    }
  }
  return problems;
}

// --- NOTICE.md §2.2 --------------------------------------------------------------------------

export type ShippedRow = { name: string; version: string; licence: string; platform: boolean };

const cell = (text: string): string => text.replaceAll("|", "\\|");
const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
const spell = (ids: readonly string[]): string =>
  `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;

// Deterministic on every platform: an os/cpu-restricted binary is installed only where it runs,
// so it is counted once in a line of its own instead of under a licence.
export function renderSection(rows: readonly ShippedRow[]): string {
  const counted = [
    ...new Map(
      rows.filter((row) => !row.platform).map((row) => [`${row.name}@${row.version}`, row]),
    ).values(),
  ];
  const platform = new Set(rows.filter((r) => r.platform).map((r) => `${r.name}@${r.version}`));
  const counts = new Map<string, number>();
  for (const row of counted) counts.set(row.licence, (counts.get(row.licence) ?? 0) + 1);
  const byCount = [...counts].sort(([a, m], [b, n]) => n - m || compare(a, b));
  const named = [
    ...new Map(
      counted
        .filter((row) => !COUNTED_ONLY.includes(row.licence))
        .map((row) => [`${row.name} ${row.licence}`, row]),
    ).values(),
  ].sort((a, b) => compare(a.name, b.name) || compare(a.licence, b.licence));
  const lines = [
    `_Rendered by \`bun tooling/licenses.ts --write\` from \`bun.lock\` and the installed packages; never edited by hand. Counted: the ${plural(counted.length, "package")} reachable from the \`dependencies\` of \`apps/*\`, production dependencies only, transitively._`,
    "",
    "| Licence | Packages |",
    "|---|---|",
    ...byCount.map(([licence, n]) => `| ${cell(licence)} | ${n} |`),
    "",
  ];
  if (named.length === 0) {
    lines.push(`No shipped package is outside ${spell(COUNTED_ONLY)}.`);
  } else {
    lines.push(
      `Shipped packages outside ${spell(COUNTED_ONLY)}:`,
      "",
      "| Package | Licence |",
      "|---|---|",
      ...named.map((row) => `| \`${row.name}\` | ${cell(row.licence)} |`),
    );
  }
  if (platform.size > 0) {
    lines.push(
      "",
      `Not counted: ${plural(platform.size, "platform-specific binary package")} (\`os\`/\`cpu\`-restricted in \`bun.lock\`); each platform installs only its own, and the check judges them where they are installed.`,
    );
  }
  return lines.join("\n");
}

export function readSection(notice: string): string | null {
  const begin = notice.indexOf(BEGIN_MARKER);
  const end = notice.indexOf(END_MARKER);
  return begin === -1 || end < begin ? null : notice.slice(begin + BEGIN_MARKER.length, end).trim();
}

export function spliceSection(notice: string, body: string): string {
  const begin = notice.indexOf(BEGIN_MARKER);
  const end = notice.indexOf(END_MARKER);
  if (begin === -1 || end < begin) {
    throw new Error(`NOTICE.md: §2.2 needs ${BEGIN_MARKER} … ${END_MARKER}`);
  }
  return `${notice.slice(0, begin + BEGIN_MARKER.length)}\n${body}\n${notice.slice(end)}`;
}

// --- the disk --------------------------------------------------------------------------------

function readJson(path: string): Json | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

// Bun's isolated store first (node_modules/.bun/<name>@<version>[+peer hash]), then the hoisted
// layout along the lock key, then a file:/link: source; a registry package must match its ident.
export function locateManifest(root: string, storeDirs: readonly string[], entry: LockEntry) {
  const local = /^(?:file|link):(.+)$/.exec(entry.version)?.[1];
  const store = `${entry.name.replace("/", "+")}@${entry.version.replace(/[/:]/g, "+")}`;
  const candidates = [
    ...storeDirs
      .filter((dir) => dir === store || dir.startsWith(`${store}+`))
      .sort(compare)
      .map((dir) => join(root, "node_modules", ".bun", dir, "node_modules", entry.name)),
    join(root, "node_modules", keySegments(entry.key).join("/node_modules/")),
    ...(local === undefined ? [] : [join(root, local)]),
  ];
  for (const dir of candidates) {
    const manifest = readJson(join(dir, "package.json"));
    if (!manifest) continue;
    if (local !== undefined) return manifest;
    if (manifest.name === entry.name && manifest.version === entry.version) return manifest;
  }
  return null;
}

export type Audit = {
  packages: PackageReport[];
  own: number;
  section: string;
  notice: string | null;
  problems: string[];
};

export function audit(root: string, policy: Policy): Audit {
  const lock = parseLockfile(readFileSync(join(root, "bun.lock"), "utf8"));
  const rootManifest = readJson(join(root, "package.json")) ?? {};
  const patchedKeys = [...lock.patched, ...names(rootManifest, "patchedDependencies")];
  const shipped = shippedKeys(lock);
  const problems = shipped.unresolved.map((edge) => `bun.lock: ${edge} does not resolve`);
  const storePath = join(root, "node_modules", ".bun");
  const storeDirs = existsSync(storePath) ? readdirSync(storePath) : [];

  let own = 0;
  const groups = new Map<string, LockEntry[]>();
  for (const entry of lock.entries.values()) {
    if (isWorkspace(entry)) {
      own++;
      continue;
    }
    const id = `${entry.name}@${entry.version}`;
    groups.set(id, [...(groups.get(id) ?? []), entry]);
  }

  const packages: PackageReport[] = [];
  for (const [id, entries] of groups) {
    const { name, version, meta } = entries[0] as LockEntry;
    const installed = entries.map((e) => locateManifest(root, storeDirs, e)).find(Boolean) ?? null;
    const fromLock = installed ? null : declaredLicence(meta);
    const base = {
      name,
      version,
      patched: isPatched(patchedKeys, name, version),
      shipped: entries.some((entry) => shipped.keys.has(entry.key)),
      platform: entries.some((entry) => isPlatformSpecific(entry.meta)),
    };
    if (installed || fromLock !== null) {
      const declared = installed ? declaredLicence(installed) : fromLock;
      const report: PackageReport = {
        ...base,
        declared,
        source: installed ? "installed" : "lockfile",
        verdict: judgeLicence({ ...base, declared }, policy),
      };
      packages.push(report);
      if (report.verdict && !report.verdict.ok) {
        problems.push(`${id}: ${report.verdict.licence} — ${report.verdict.reason}`);
      }
    } else if (base.platform) {
      packages.push({ ...base, declared: null, source: "absent", verdict: null });
    } else {
      const reason = "not installed and bun.lock carries no licence: run `bun install`";
      const verdict: Verdict = { ok: false, licence: "unknown", basis: "unlisted", reason };
      packages.push({ ...base, declared: null, source: "absent", verdict });
      problems.push(`${id}: ${reason}`);
    }
  }
  packages.sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version));

  const noticePath = join(root, "NOTICE.md");
  const notice = existsSync(noticePath) ? readFileSync(noticePath, "utf8") : null;
  problems.push(...checkExceptions(policy, packages));
  problems.push(...checkVendored(policy, notice ?? "", (path) => existsSync(join(root, path))));
  const section = renderSection(
    packages
      .filter((p) => p.shipped)
      .map((p) => ({ ...p, licence: p.verdict?.licence ?? p.declared ?? "unknown" })),
  );
  return { packages, own, section, notice, problems };
}

export function formatTable(result: Audit): string {
  const status = (p: PackageReport): string => {
    if (!p.verdict) return "skipped: not installed on this platform";
    if (p.verdict.ok) return p.verdict.basis === "exception" ? "ok (EXCEPTIONS)" : "ok";
    return `FAIL ${p.verdict.basis}: ${p.verdict.reason}`;
  };
  const rows = [
    ["Package", "Version", "Licence", "Shipped", "Verdict"],
    ...result.packages.map((p) => [
      p.name,
      p.version,
      p.verdict?.licence ?? "—",
      p.shipped ? "yes" : "",
      status(p),
    ]),
  ];
  const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((row) => (row[i] ?? "").length)));
  const lines = rows.map((row) =>
    row.map((text, i) => (i < widths.length ? text.padEnd(widths[i] ?? 0) : text)).join("  "),
  );
  const judged = result.packages.filter((p) => p.verdict).length;
  const failed = result.packages.filter((p) => p.verdict && !p.verdict.ok).length;
  const skipped = result.packages.length - judged;
  lines.push(
    "",
    `${judged} judged · ${failed} failed · ${skipped} not installed on this platform (judged where installed) · ${result.own} Nech's own packages skipped`,
  );
  return lines.join("\n");
}

export type RunOptions = { root?: string; policy?: Policy; print?: (line: string) => void };

export function main(args: readonly string[], options: RunOptions = {}): number {
  const root = options.root ?? REPO_ROOT;
  const print = options.print ?? ((line: string) => console.log(line));
  const mode = args[0] ?? "table";
  if (args.length > 1 || !["table", "--write", "--check"].includes(mode)) {
    print("usage: bun tooling/licenses.ts [--write | --check]");
    return 2;
  }
  let result: Audit;
  try {
    result = audit(root, options.policy ?? POLICY);
  } catch (error) {
    print(`licenses: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const problems = [...result.problems];
  if (mode === "table") {
    print(formatTable(result));
  } else if (result.notice === null || readSection(result.notice) === null) {
    problems.push(`NOTICE.md: §2.2 needs ${BEGIN_MARKER} … ${END_MARKER}`);
  } else if (mode === "--write") {
    const next = spliceSection(result.notice, result.section);
    if (next !== result.notice) writeFileSync(join(root, "NOTICE.md"), next);
    print("licenses: NOTICE.md §2.2 rendered");
  } else if (readSection(result.notice) !== result.section.trim()) {
    problems.push("NOTICE.md §2.2 is stale: run `bun tooling/licenses.ts --write` and commit it");
  }
  for (const problem of problems) print(`FAIL ${problem}`);
  if (problems.length === 0 && mode === "--check") {
    const judged = result.packages.filter((p) => p.verdict).length;
    print(`licenses: clean — ${judged} packages judged, NOTICE.md §2.2 current`);
  }
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
