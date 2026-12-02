// licenses gate (ADR 0001 D3–D4): every package resolved in bun.lock — shipped or not, direct
// or transitive, for every platform — is judged by the licence its installed package.json
// declares, Sumdoor's own code aside (its workspaces and the file: sources under tooling/stubs/,
// matched by resolution: B01 open question 5), and NOTICE.md §2.2 is rendered from the packages
// the apps ship. Standalone in B01/S2; B03/S1 folds it into docs:check as the licenses leg,
// behaviour unchanged.
//
//   bun tooling/licenses.ts            the table on stdout
//   bun tooling/licenses.ts --write    render NOTICE.md §2.2
//   bun tooling/licenses.ts --check    exit 1 when §2.2 is stale or any package fails
//   bun tooling/licenses.ts --local    the table for this checkout's node_modules alone
//
// The first three judge an all-platform install made in a temporary directory: the manifests,
// bun.lock and the in-repo sources they install from are copied there and installed with
// `bun install --frozen-lockfile --os='*' --cpu='*' --ignore-scripts`, so every os/cpu-restricted
// binary is judged on every machine and §2.2 renders the same on macOS and linux. An entry that
// no platform Bun runs on installs (bun.lock records its os or cpu as "none") is read from its
// lock-pinned registry tarball, integrity-checked, and what the judge reads of it is cached under
// that integrity in node_modules/.cache/sumdoor-licenses, so a warm run makes no request; a platform
// package still absent fails. No URL's credentials reach the output.
// `--local` is fast and offline but not authoritative: a platform package this machine did not
// install is listed as not judged.
//
// The core (lockfile, SPDX evaluation, judging, rendering, tar reading) is pure; `audit`, the
// installer and `main` read the disk and the network.
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import { gitEnv } from "./never-name";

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
// SSPL, BUSL and non-commercial or source-available terms, as SPDX ids or spelled out in words.
// Matched anywhere in an id, a WITH exception or a non-SPDX value; the short source-available
// ids keep word boundaries, so "CC0 1.0 Universal" is not read as RSAL.
const REFUSED: ReadonlyArray<readonly [RegExp, string]> = [
  [/gpl|general[\s-]*public[\s-]*licen[cs]e/i, "GPL family"],
  [/sspl|server[\s-]*side[\s-]*public/i, "SSPL"],
  [/busl|business[\s-]*source/i, "BUSL"],
  [/cc-by-nc|non[\s-]?commercial/i, "non-commercial"],
  [/elastic(?:-2\.0|[\s-]licen[cs]e)|\belv2\b/i, "Elastic-2.0"],
  [/commons[\s-]*clause/i, "Commons Clause"],
  [
    /source[\s-]*available|\brsal(?:v?\d|\b)|\bfsl-\d|functional[\s-]*source[\s-]*licen[cs]e|\bpolyform\b|sustainable[\s-]*use[\s-]*licen[cs]e/i,
    "source-available",
  ],
];

export type LicenceException = { package: string; licence: string; reason: string };
export type VendoredSource = { path: string; component: string; licence: string };
export type Policy = {
  fontPackages: readonly string[];
  exceptions: readonly LicenceException[];
  vendored: readonly VendoredSource[];
};

// OFL-1.1 is allowed only for these packages (ADR 0001 D4).
export const FONT_PACKAGES: readonly string[] = ["geist"];

// Anything neither allowed nor refused, each row's licence read by hand from the package's own
// files. A row a PR adds is approved by that PR's pr-review-hardening reviewer and named, with its
// reason, in the PR's `## Hardening <n>` comment (ADR 0024); `caniuse-lite` predates that record
// and was accepted in B01/S2's review. `package` is a name, or name@version to pin one.
export const EXCEPTIONS: readonly LicenceException[] = [
  {
    package: "caniuse-lite",
    licence: "CC-BY-4.0",
    reason:
      "browser-support data tables that `next` depends on; package.json declares CC-BY-4.0 and the package's LICENSE file is the Creative Commons Attribution 4.0 International text — a permissive attribution licence on data, credited by the package's row in NOTICE.md §2.2",
  },
  {
    package: "geist@1.7.2",
    licence: "OFL-1.1",
    reason:
      "the Geist and Geist Mono fonts that next/font loads in apps/dashboard (ADR 0007 D2); package.json declares `SIL OPEN FONT LICENSE`, which is not an SPDX id, and the package's LICENSE.txt is the SIL Open Font License 1.1 text under the copyright line `Copyright (c) 2023 Vercel, in collaboration with basement.studio`, which names no Reserved Font Name; OFL-1.1 passes for it through FONT_PACKAGES alone",
  },
  {
    package: "jackspeak@3.4.3",
    licence: "BlueOak-1.0.0",
    reason:
      "transitive devDependency of storybook@9.1.21 in packages/ui (never shipped in any app bundle); LICENSE.md is the Blue Oak Model License 1.0.0 text, a permissive copyright and patent licence with a notice obligation (https://blueoakcouncil.org/license/1.0.0)",
  },
  {
    package: "minipass@7.1.3",
    licence: "BlueOak-1.0.0",
    reason:
      "transitive devDependency of storybook@9.1.21 in packages/ui (never shipped in any app bundle); LICENSE.md is the Blue Oak Model License 1.0.0 text, a permissive copyright and patent licence with a notice obligation (https://blueoakcouncil.org/license/1.0.0)",
  },
  {
    package: "package-json-from-dist@1.0.1",
    licence: "BlueOak-1.0.0",
    reason:
      "transitive devDependency of storybook@9.1.21 in packages/ui (never shipped in any app bundle); LICENSE.md is the Blue Oak Model License 1.0.0 text, a permissive copyright and patent licence with a notice obligation (https://blueoakcouncil.org/license/1.0.0)",
  },
  {
    package: "path-scurry@1.11.1",
    licence: "BlueOak-1.0.0",
    reason:
      "transitive devDependency of storybook@9.1.21 in packages/ui (never shipped in any app bundle); LICENSE.md is the Blue Oak Model License 1.0.0 text, a permissive copyright and patent licence with a notice obligation (https://blueoakcouncil.org/license/1.0.0)",
  },
  {
    package: "@isaacs/nonrecursive-glob-match@1.1.0",
    licence: "BlueOak-1.0.0",
    reason:
      "transitive devDependency of react-doctor@0.9.23 at the root (never shipped in any app bundle); LICENSE.md is the Blue Oak Model License 1.0.0 text, a permissive copyright and patent licence with a notice obligation (https://blueoakcouncil.org/license/1.0.0)",
  },
  {
    package: "minimatch@11.0.10",
    licence: "BlueOak-1.0.0",
    reason:
      "transitive devDependency of react-doctor@0.9.23 at the root (never shipped in any app bundle); LICENSE is the Blue Oak Model License 1.0.0 text, a permissive copyright and patent licence with a notice obligation (https://blueoakcouncil.org/license/1.0.0)",
  },
  {
    package: "oxlint-plugin-react-doctor@0.9.23",
    licence: "Modified-MIT",
    reason:
      "transitive devDependency of react-doctor@0.9.23 at the root (dev-only pre-commit linter, never shipped in any app bundle); package.json declares `SEE LICENSE IN LICENSE` and LICENSE is Million Software, Inc. Modified MIT restricting ML training and paid SaaS resale of React Doctor itself, owner-approved on 2026-12-02",
  },
  {
    package: "react-doctor@0.9.23",
    licence: "Modified-MIT",
    reason:
      "root devDependency invoked by lefthook.yml pre-commit (dev-only linter, never shipped in any app bundle); package.json declares `SEE LICENSE IN LICENSE` and LICENSE is Million Software, Inc. Modified MIT restricting ML training and paid SaaS resale of React Doctor itself, owner-approved on 2026-12-02",
  },
];

// Tool-generated permissive source vendored into the tree (ADR 0001 D2); B06/S1 adds the base
// components. Each row is judged by the allowlist alone, as source edited in-repo (so never
// "MPL-2.0 unmodified"), and needs its NOTICE.md §2.1 row.
export const VENDORED: readonly VendoredSource[] = [
  { path: "packages/ui/src/components/", component: "shadcn/ui components", licence: "MIT" },
];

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

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

// `registry` is the tuple's registry field ("" for the default registry); `integrity` the
// tuple's sha-N digest, absent for workspace, file: and git entries; `resolution` the commit a
// git entry resolved to, or a GitHub entry's `owner-repo-sha` tag — what Bun writes to the
// installed package's `.bun-tag` — absent for every other entry.
export type LockEntry = {
  key: string;
  name: string;
  version: string;
  meta: Json;
  registry: string;
  integrity: string | null;
  resolution: string | null;
};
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
    const rest = tuple.slice(1);
    const isDigest = (v: unknown): v is string => typeof v === "string" && /^sha\d+-/.test(v);
    const metaAt = rest.findIndex(isRecord);
    const afterMeta = metaAt === -1 ? [] : rest.slice(metaAt + 1);
    entries.set(key, {
      key,
      ...parts,
      meta: rest.find(isRecord) ?? {},
      registry: typeof tuple[1] === "string" ? tuple[1] : "",
      integrity: rest.find(isDigest) ?? null,
      resolution: afterMeta.find((v): v is string => typeof v === "string" && !isDigest(v)) ?? null,
    });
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

// Bun installs a bundled package inside its parent. bun.lock pins the registry integrity of
// its name@version all the same (measured on Bun 1.4.2).
export const isBundled = (meta: Json): boolean => meta.bundled === true;

// A registry entry's version is a semver; a git, GitHub, URL, tarball or file: one's is its source.
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/;
export const isRegistryEntry = (entry: LockEntry): boolean => SEMVER.test(entry.version);

// The repository-relative directory of a file:/link: entry that stays inside the repository
// (`sharp@file:./tooling/stubs/sharp` → tooling/stubs/sharp), else null. Bun writes these paths
// relative to the repository root; a tarball is a package, not source.
export function inRepoSourcePath(entry: LockEntry): string | null {
  const path = /^(?:file|link):(.+)$/.exec(entry.version)?.[1]?.replaceAll("\\", "/");
  if (path === undefined || isAbsolute(path) || /\.(?:tgz|tar\.gz|tar)$/i.test(path)) return null;
  const normal = posix.normalize(path);
  const outside = normal === ".." || normal.startsWith("../");
  return outside || normal.split("/").includes("node_modules") ? null : normal;
}

// Sumdoor's own code is not a dependency (NOTICE.md §1; B01 open question 5): a workspace, or a
// `file:` source under tooling/stubs/ (the sharp stub), matched by its bun.lock resolution and
// never by name. It is walked through to its dependencies, never judged and never counted in
// §2.2. A registry `sharp`, and every other in-repo file:/link: source, is judged and counted
// like any dependency.
export const STUBS_DIR = "tooling/stubs/";
export const isOwnStub = (entry: LockEntry): boolean =>
  entry.version.startsWith("file:") && (inRepoSourcePath(entry)?.startsWith(STUBS_DIR) ?? false);

// The lock keys reachable from the `dependencies` (and optional ones) of apps/*, through
// production edges only: a registry package's required peers are followed, its `optionalPeers`
// are not (an optional peer that ships is reached through a dependency edge of its own). A
// Sumdoor package on the way — a workspace or a file: source under tooling/stubs/ — is walked
// through, never counted.
export function shippedKeys(
  lock: Lockfile,
  own: (entry: LockEntry) => boolean = isOwnStub,
): { keys: Set<string>; unresolved: string[] } {
  const keys = new Set<string>();
  const unresolved: string[] = [];
  const walked = new Set<string>();
  const walkedOwn = new Set<string>();
  const ownFields = ["dependencies", "optionalDependencies"];
  const none: ReadonlySet<string> = new Set();
  type Item = {
    from: string;
    scope: string[];
    manifest: Json;
    fields: string[];
    optionalPeers: ReadonlySet<string>;
  };
  const queue: Item[] = [];
  for (const [path, manifest] of lock.workspaces) {
    if (!/^apps\/[^/]+$/.test(path)) continue;
    walked.add(path);
    const scope = typeof manifest.name === "string" ? [manifest.name] : [];
    queue.push({ from: path, scope, manifest, fields: ownFields, optionalPeers: none });
  }
  for (let item = queue.pop(); item; item = queue.pop()) {
    for (const field of item.fields) {
      for (const name of names(item.manifest, field)) {
        if (field === "peerDependencies" && item.optionalPeers.has(name)) continue;
        const hit = resolveDependency(lock, item.scope, name);
        if (!hit) {
          if (field === "dependencies") unresolved.push(`${item.from} → ${name}`);
          continue;
        }
        const scope = keySegments(hit.key);
        if (isWorkspace(hit)) {
          const path = hit.version.slice(hit.version.indexOf(":") + 1);
          const manifest = lock.workspaces.get(path);
          if (manifest && !walked.has(path)) {
            walked.add(path);
            queue.push({
              from: path,
              scope: [hit.name],
              manifest,
              fields: ownFields,
              optionalPeers: none,
            });
          }
          continue;
        }
        if (own(hit)) {
          if (!walkedOwn.has(hit.key)) {
            walkedOwn.add(hit.key);
            queue.push({
              from: hit.key,
              scope,
              manifest: hit.meta,
              fields: ownFields,
              optionalPeers: none,
            });
          }
          continue;
        }
        if (keys.has(hit.key)) continue;
        keys.add(hit.key);
        const optional = Array.isArray(hit.meta.optionalPeers) ? hit.meta.optionalPeers : [];
        queue.push({
          from: hit.key,
          scope,
          manifest: hit.meta,
          fields: [...ownFields, "peerDependencies"],
          optionalPeers: new Set(optional.filter((peer) => typeof peer === "string")),
        });
      }
    }
  }
  return { keys, unresolved };
}

// Lock keys reachable only through uninstallable platform (`os`/`cpu: "none"`) or bundled entries
// that Bun skips installing even with `--os=* --cpu=* --libc=*`.
export function platformOnlyKeys(lock: Lockfile): Set<string> {
  const isSkippedByInstall = (meta: Json): boolean =>
    meta.os === "none" || meta.cpu === "none" || isBundled(meta);
  const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  const normal = new Set<string>();
  const normalQueue: Array<{ scope: string[]; manifest: Json }> = [];
  for (const [, manifest] of lock.workspaces) {
    const scope = typeof manifest.name === "string" ? [manifest.name] : [];
    normalQueue.push({ scope, manifest });
  }
  for (let item = normalQueue.pop(); item; item = normalQueue.pop()) {
    for (const field of fields) {
      for (const name of names(item.manifest, field)) {
        const hit = resolveDependency(lock, item.scope, name);
        if (!hit || isWorkspace(hit) || normal.has(hit.key)) continue;
        if (isSkippedByInstall(hit.meta)) continue;
        normal.add(hit.key);
        normalQueue.push({ scope: keySegments(hit.key), manifest: hit.meta });
      }
    }
  }
  const behind = new Set<string>();
  const behindQueue: LockEntry[] = [];
  for (const entry of lock.entries.values()) {
    if (!isWorkspace(entry) && isSkippedByInstall(entry.meta)) {
      behindQueue.push(entry);
    }
  }
  for (let entry = behindQueue.pop(); entry; entry = behindQueue.pop()) {
    const scope = keySegments(entry.key);
    for (const field of fields) {
      for (const name of names(entry.meta, field)) {
        const hit = resolveDependency(lock, scope, name);
        if (!hit || isWorkspace(hit) || normal.has(hit.key) || behind.has(hit.key)) continue;
        behind.add(hit.key);
        behindQueue.push(hit);
      }
    }
  }
  return behind;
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
// `vendored`: source in the tree (a VENDORED row or an in-repo file: package), edited in-repo.
type Subject = { name: string; patched: boolean; vendored?: boolean };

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
    if (subject.vendored) {
      return { state: "refused", notes: [`${shown} vendored into the tree, so edited in-repo`] };
    }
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
  vendored?: boolean;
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
  source: "installed" | "registry" | "absent"; // registry: read from its lock-pinned tarball
  verdict: Verdict | null; // null: not judged — `--local`, a platform package not installed here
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

function opensWithLicence(cell: string, licence: string): boolean {
  const lead = cell.trim().toLowerCase();
  const id = licence.toLowerCase();
  return lead.startsWith(id) && /^(?:$|[\s,(])/.test(lead.slice(id.length));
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
    // Vendored source is owned and edited in-repo (ADR 0001 D2), so it is never "unmodified".
    const subject = { name: row.component, patched: false, vendored: true };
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
        opensWithLicence(cells[1] ?? "", row.licence),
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

// Deterministic on every platform: rendered from the all-platform install, with each
// os/cpu-restricted binary counted once in a line of its own instead of under a licence, because
// a deployment installs only its own platform's.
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
    `_Rendered by \`bun tooling/licenses.ts --write\` from \`bun.lock\` and an all-platform install of it; never edited by hand. Counted: the ${plural(counted.length, "package")} reachable from the \`dependencies\` of \`apps/*\`, production dependencies only, transitively; Sumdoor's own packages — its workspaces and the \`file:\` sources under \`tooling/stubs/\` — are walked through and never counted._`,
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
      `Not counted: ${plural(platform.size, "platform-specific binary package")} (\`os\`/\`cpu\`-restricted in \`bun.lock\`); a deployment installs only its own platform's, and the check judges every one of them.`,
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

// --- npm tarballs ----------------------------------------------------------------------------

// The package.json at the top of an (ungzipped) npm tarball: `package/package.json` by
// convention, any single top directory accepted, as npm does. Plain ustar, read without a library.
export function tarManifest(tar: Uint8Array): Json | null {
  const decoder = new TextDecoder();
  const field = (from: number, length: number): string =>
    decoder.decode(tar.subarray(from, from + length)).replace(/\0[\s\S]*$/, "");
  for (let at = 0; at + 512 <= tar.length;) {
    const name = field(at, 100);
    if (name === "") return null;
    const size = Number.parseInt(field(at + 124, 12).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0) return null;
    const type = field(at + 156, 1);
    const prefix = field(at + 345, 155);
    const path = prefix ? `${prefix}/${name}` : name;
    const body = at + 512;
    if ((type === "" || type === "0") && /^[^/]+\/package\.json$/.test(path)) {
      try {
        const value: unknown = JSON.parse(decoder.decode(tar.subarray(body, body + size)));
        return isRecord(value) ? value : null;
      } catch {
        return null;
      }
    }
    at = body + Math.ceil(size / 512) * 512;
  }
  return null;
}

export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

const SECRET_PARAM = /auth|token|pass|secret|key|sig|credential/i;

// No credentials reach a message, the table or a CI log: a URL's userinfo becomes `***@`, the
// value of a query parameter named like a token, a password, a secret or a key becomes `***`, and
// so does an `_auth…=` / `_password=` value written outside a URL, as .npmrc spells them.
export function redactUrls(text: string): string {
  const urls = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]*[^\s"'<>`.,:;!?)\]]/gi, (url) => {
    const start = url.indexOf("://") + 3;
    const length = url.slice(start).search(/[/?#]/);
    const end = length === -1 ? url.length : start + length;
    const authority = url.slice(start, end);
    const host = authority.slice(authority.lastIndexOf("@") + 1);
    const tail = url
      .slice(end)
      .replace(/([?&;])([^=&#;]*)=([^&#;]*)/g, (pair, separator: string, key: string) =>
        SECRET_PARAM.test(key) ? `${separator}${key}=***` : pair,
      );
    return `${url.slice(0, start)}${host === authority ? "" : "***@"}${host}${tail}`;
  });
  return urls.replace(/\b(_auth\w*|_password)=(?!\*\*\*)[^\s&#;]+/gi, "$1=***");
}

// Where a registry entry's tarball lives: the lock's own URL when it records one, else the
// registry it names (or the configured default) by the npm layout `<name>/-/<base>-<version>.tgz`.
export function tarballUrl(entry: LockEntry, env: Record<string, string | undefined> = {}) {
  if (!isRegistryEntry(entry)) return null;
  if (/^https?:\/\/.+\.tgz$/i.test(entry.registry)) return entry.registry;
  const registry =
    entry.registry ||
    env.BUN_CONFIG_REGISTRY ||
    env.NPM_CONFIG_REGISTRY ||
    env.npm_config_registry ||
    DEFAULT_REGISTRY;
  const base = entry.name.slice(entry.name.lastIndexOf("/") + 1);
  return `${registry.replace(/\/*$/, "/")}${entry.name}/-/${base}-${entry.version}.tgz`;
}

export type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

// The package.json of an entry's lock-pinned tarball: fetched, checked against the integrity
// bun.lock pins, ungzipped and read. Throws with the reason on any mismatch, the URL named
// without its credentials.
export async function fetchManifest(
  entry: LockEntry,
  env: Record<string, string | undefined> = process.env,
  fetcher: Fetcher = fetch,
): Promise<Json> {
  const url = tarballUrl(entry, env);
  const integrity = /^(sha\d+)-(\S+)/.exec(entry.integrity ?? "");
  if (url === null || !integrity) {
    throw new Error("not a registry package with an integrity in bun.lock");
  }
  const shown = redactUrls(url);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new Error(`GET ${shown}: ${redactUrls(message(error))}`);
  }
  const [, algorithm = "", expected] = integrity;
  if (createHash(algorithm).update(bytes).digest("base64") !== expected) {
    throw new Error(`${shown} does not match the integrity bun.lock pins`);
  }
  const manifest = tarManifest(Bun.gunzipSync(bytes));
  if (manifest === null || manifest.name !== entry.name || manifest.version !== entry.version) {
    throw new Error(`${shown} holds no package.json for ${entry.name}@${entry.version}`);
  }
  return manifest;
}

// Where `installAllPlatforms` keeps what it read of lock-pinned tarballs: inside the checkout's
// node_modules, so a fresh install starts cold and nothing is committed.
export const tarballCacheDir = (root: string): string =>
  join(root, "node_modules", ".cache", "sumdoor-licenses");

const JUDGED_FIELDS = ["name", "version", "license", "licenses"];
const judgedFields = (manifest: Json): Json =>
  Object.fromEntries(
    JUDGED_FIELDS.filter((field) => field in manifest).map((field) => [field, manifest[field]]),
  );

export type TarballOptions = {
  cacheDir?: string | null; // null: no cache
  env?: Record<string, string | undefined>;
  fetcher?: Fetcher;
};

// What the judge reads of an entry's lock-pinned tarball (its package.json's name, version,
// license and licenses), cached in `<cacheDir>/<hex of the integrity digest>.json` beside the
// integrity string itself. A cache file is written only once the tarball matched the integrity
// bun.lock pins and its package.json was read, and trusted only for exactly that integrity,
// name and version; anything else is a cold cache, and a cold cache fetches.
export async function tarballManifest(
  entry: LockEntry,
  options: TarballOptions = {},
): Promise<Json> {
  const { cacheDir = null, env = process.env, fetcher = fetch } = options;
  const digest = /^sha\d+-(\S+)/.exec(entry.integrity ?? "")?.[1];
  const hex = digest === undefined ? "" : Buffer.from(digest, "base64").toString("hex");
  const file = cacheDir === null || hex === "" ? null : join(cacheDir, `${hex}.json`);
  const cached = file === null ? null : readJson(file);
  if (
    cached !== null &&
    cached.integrity === entry.integrity &&
    cached.name === entry.name &&
    cached.version === entry.version
  ) {
    return judgedFields(cached);
  }
  const manifest = judgedFields(await fetchManifest(entry, env, fetcher));
  if (file !== null) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const partial = `${file}.${process.pid}.tmp`;
      writeFileSync(partial, `${JSON.stringify({ integrity: entry.integrity, ...manifest })}\n`);
      renameSync(partial, file);
    } catch {
      // An unwritable cache only leaves the next run cold; this run's verdict is the fetched one.
    }
  }
  return manifest;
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

// Bun's store directory name (node_modules/.bun/<name>@<version>[+<peer hash>]): the ident with
// each character outside [A-Za-z0-9@._-] as `+`. A long version part — a git or URL source — is
// cut to its first 63 characters and followed by `+` and the wyhash of the whole part in hex
// (measured on Bun 1.4.2), so two commits of one repository share the cut name and differ only
// in that hash.
const storeName = (text: string): string => text.replace(/[^A-Za-z0-9@._-]/g, "+");

// How a store directory's name claims a source entry: `whole` when it carries the whole version
// part (a peer hash may follow), `hashed` when it is cut and ends in Bun's hash of that part,
// `cut` when only the cut prefix matches — another source's directory, or a Bun that hashes
// differently.
function storeClaim(dir: string, entry: LockEntry): "whole" | "hashed" | "cut" | null {
  const prefix = `${storeName(entry.name)}@`;
  if (!dir.startsWith(prefix)) return null;
  const rest = dir.slice(prefix.length);
  const version = storeName(entry.version);
  if (rest === version) return "whole";
  if (rest.startsWith(version) && /^\+[0-9a-f]+$/.test(rest.slice(version.length))) {
    return "whole";
  }
  let claim: "cut" | null = null;
  for (const shape of [/^(.+)\+([0-9a-f]{1,16})$/, /^(.+)\+([0-9a-f]{1,16})\+[0-9a-f]+$/]) {
    const [, head, hash] = shape.exec(rest) ?? [];
    if (head === undefined || hash === undefined || !version.startsWith(head)) continue;
    if (BigInt(`0x${hash}`) === Bun.hash.wyhash(version)) return "hashed";
    claim = "cut";
  }
  return claim;
}

// An entry's installed package.json, or the reason none can be trusted.
export type Located = { manifest: Json | null; problem: string | null };

const readTag = (dir: string): string | null => {
  try {
    return readFileSync(join(dir, ".bun-tag"), "utf8").trim() || null;
  } catch {
    return null;
  }
};

// Bun's isolated store first, then the hoisted layout along the lock key, then a file:/link:
// source. A registry package must match its ident. A git, GitHub, URL or tarball entry's version
// is its source, so its installed manifest is matched by name, and its store directory must be
// shown to be that source's: by the whole version part in its name, by Bun's hash of it after a
// cut name, or by a `.bun-tag` holding the commit bun.lock resolved; a `.bun-tag` naming another
// commit rules a directory out anywhere. Store directories that match by a cut name alone, or
// confirmed ones holding different package.json files, fail closed: the licence cannot be judged.
export function locateManifest(
  root: string,
  storeDirs: readonly string[],
  entry: LockEntry,
): Located {
  const local = /^(?:file|link):(.+)$/.exec(entry.version)?.[1];
  const registry = isRegistryEntry(entry);
  const inStore = (dir: string) =>
    join(root, "node_modules", ".bun", dir, "node_modules", entry.name);
  const read = (dir: string): Json | null => {
    const manifest = readJson(join(dir, "package.json"));
    if (!manifest) return null;
    if (!registry && entry.resolution !== null) {
      const tag = readTag(dir);
      if (tag !== null && tag !== entry.resolution) return null;
    }
    if (local !== undefined) return manifest;
    const named = manifest.name === entry.name;
    return named && (!registry || manifest.version === entry.version) ? manifest : null;
  };
  const first = (dirs: readonly string[]): Located => {
    for (const dir of dirs) {
      const manifest = read(dir);
      if (manifest) return { manifest, problem: null };
    }
    return { manifest: null, problem: null };
  };
  const fallbacks = [
    join(root, "node_modules", keySegments(entry.key).join("/node_modules/")),
    ...(local === undefined ? [] : [join(root, local)]),
  ];
  if (registry) {
    const store = storeName(`${entry.name}@${entry.version}`);
    const own = storeDirs.filter((dir) => dir === store || dir.startsWith(`${store}+`));
    return first([...own.sort(compare).map(inStore), ...fallbacks]);
  }
  const confirmed: string[] = [];
  const cutOnly: string[] = [];
  for (const dir of [...storeDirs].sort(compare)) {
    const claim = storeClaim(dir, entry);
    if (claim === null) continue;
    const path = inStore(dir);
    const tagged = entry.resolution !== null && readTag(path) === entry.resolution;
    (claim === "cut" && !tagged ? cutOnly : confirmed).push(path);
  }
  const pool = confirmed.length > 0 ? confirmed : cutOnly;
  const found = pool.map(read).filter((manifest): manifest is Json => manifest !== null);
  const n = found.length;
  if (confirmed.length === 0 && n > 0) {
    const dirs = `${plural(n, "store dir")} ${n === 1 ? "matches" : "match"}`;
    const problem = `ambiguous source install for ${entry.name}: ${dirs} by Bun's cut name alone, confirmed by neither its hash nor a .bun-tag; cannot judge`;
    return { manifest: null, problem };
  }
  if (new Set(found.map((manifest) => JSON.stringify(manifest))).size > 1) {
    const problem = `ambiguous source install for ${entry.name}: ${n} store dirs match; cannot judge`;
    return { manifest: null, problem };
  }
  return n > 0 ? { manifest: found[0] ?? null, problem: null } : first(fallbacks);
}

const storeDirsOf = (dir: string): string[] => {
  const store = join(dir, "node_modules", ".bun");
  return existsSync(store) ? readdirSync(store) : [];
};

// The tree whose node_modules is judged. `authoritative`: an all-platform install, where a
// platform package still absent fails; otherwise (`--local`) it is listed as not judged.
export type InstalledTree = {
  dir: string;
  authoritative: boolean;
  fetched: ReadonlyMap<string, Json>; // name@version → package.json from its lock-pinned tarball
  unfetched: ReadonlyMap<string, string>; // name@version → why its tarball could not be read
  dispose: () => void;
};
export type Installer = (root: string) => Promise<InstalledTree>;

export const localTree = (root: string): InstalledTree => ({
  dir: root,
  authoritative: false,
  fetched: new Map(),
  unfetched: new Map(),
  dispose: () => {},
});

// The local path a dependency spec installs from — file:, link:, a relative or absolute path, a
// tarball — else null (a registry range, workspace:, catalog:, npm:, git, GitHub or URL spec).
export function localSpecPath(spec: string): string | null {
  const prefixed = /^(?:file|link):(.+)$/.exec(spec)?.[1];
  if (prefixed !== undefined) return prefixed;
  if (/^(?:\.{1,2}\/|\/)/.test(spec)) return spec;
  return !/^[a-z][a-z0-9+.-]*:/i.test(spec) && /\.(?:tgz|tar\.gz|tar)$/i.test(spec) ? spec : null;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : isRecord(value)
      ? Object.values(value).flatMap(strings)
      : [];

// Copies what `bun install --frozen-lockfile` reads into `dest`: the root package.json, bun.lock,
// bunfig.toml and .npmrc when present, every workspace package.json the root `workspaces` globs
// match, the patches `patchedDependencies` names, and every in-repo file:/link:/path/tarball
// source a manifest, an override, a resolution or a catalog installs from (its node_modules left
// behind). A local source outside the repository cannot be staged and throws. Returns the
// staged repository-relative paths, sorted.
export function stageInstall(root: string, dest: string): string[] {
  const staged = new Set<string>();
  const copy = (rel: string, required = false) => {
    const from = join(root, rel);
    if (!existsSync(from)) {
      if (required) throw new Error(`${rel}: not found`);
      return;
    }
    mkdirSync(dirname(join(dest, rel)), { recursive: true });
    cpSync(from, join(dest, rel), {
      recursive: true,
      filter: (path) => !relative(from, path).split(sep).includes("node_modules"),
    });
    staged.add(rel.split(sep).join("/"));
  };
  const rootManifest = readJson(join(root, "package.json"));
  if (!rootManifest) throw new Error("package.json: not found or not a JSON object");
  for (const file of ["package.json", "bun.lock"]) copy(file, true);
  for (const file of ["bunfig.toml", ".npmrc"]) copy(file);

  const workspaces = rootManifest.workspaces;
  const globs = (
    Array.isArray(workspaces)
      ? workspaces
      : isRecord(workspaces) && Array.isArray(workspaces.packages)
        ? workspaces.packages
        : []
  ).filter((glob): glob is string => typeof glob === "string");
  const excluded = globs
    .filter((glob) => glob.startsWith("!"))
    .map((glob) => new Bun.Glob(glob.slice(1)));
  const dirs = new Set<string>();
  for (const glob of globs.filter((g) => !g.startsWith("!"))) {
    const pattern = new Bun.Glob(`${glob.replace(/\/+$/, "")}/package.json`);
    for (const file of pattern.scanSync({ cwd: root, onlyFiles: true })) {
      const dir = dirname(file).split(sep).join("/");
      if (dir.split("/").includes("node_modules") || excluded.some((g) => g.match(dir))) continue;
      dirs.add(dir);
    }
  }

  const sources: Array<{ from: string; spec: string }> = [];
  const rootSpecs = [
    ...DEPENDENCY_FIELDS.map((field) => rootManifest[field]),
    rootManifest.overrides,
    rootManifest.resolutions,
    rootManifest.catalog,
    rootManifest.catalogs,
    isRecord(workspaces) ? workspaces.catalog : undefined,
    isRecord(workspaces) ? workspaces.catalogs : undefined,
  ].flatMap(strings);
  for (const spec of rootSpecs) sources.push({ from: ".", spec });
  for (const dir of [...dirs].sort(compare)) {
    copy(join(dir, "package.json"));
    const manifest = readJson(join(root, dir, "package.json")) ?? {};
    for (const spec of DEPENDENCY_FIELDS.flatMap((field) => strings(manifest[field]))) {
      sources.push({ from: dir, spec });
    }
  }
  for (const { from, spec } of sources) {
    const path = localSpecPath(spec);
    if (path === null) continue;
    const rel = relative(root, resolve(root, from, path));
    if (rel === "") continue;
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(
        `${from === "." ? "package.json" : `${from}/package.json`}: ${spec} installs from outside the repository, which the all-platform install cannot stage`,
      );
    }
    copy(rel);
  }
  for (const patch of strings(rootManifest.patchedDependencies)) copy(patch);
  return [...staged].sort(compare);
}

// The authoritative tree: stage the install in a temporary directory, install every platform's
// optional binaries there, and read from its lock-pinned tarball (or root's cache of it) each
// platform entry Bun installs on no platform. The caller disposes of it.
export async function installAllPlatforms(
  root: string,
  options: { fetcher?: Fetcher } = {},
): Promise<InstalledTree> {
  const dir = mkdtempSync(join(tmpdir(), "sumdoor-licences-all-"));
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  try {
    stageInstall(root, dir);
    // NODE_ENV=production would make Bun skip devDependencies, which are judged too; a hook's
    // GIT_DIR or GIT_WORK_TREE would point the git Bun runs for a git source at another repository.
    const env = { ...gitEnv(), NODE_ENV: "development", NO_COLOR: "1" };
    const args = [
      "install",
      "--frozen-lockfile",
      "--os=*",
      "--cpu=*",
      "--libc=*",
      "--ignore-scripts",
    ];
    const proc = Bun.spawnSync([process.execPath, ...args], {
      cwd: dir,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      const output = `${proc.stdout.toString()}${proc.stderr.toString()}`.trim();
      throw new Error(
        `the all-platform install failed (\`bun ${args.join(" ")}\` exited ${proc.exitCode}): ${output.split("\n").slice(-6).join(" / ")}`,
      );
    }
    const lock = parseLockfile(readFileSync(join(dir, "bun.lock"), "utf8"));
    const behindPlatform = platformOnlyKeys(lock);
    const storeDirs = storeDirsOf(dir);
    const located = new Set<string>();
    const missing = new Map<string, LockEntry>();
    for (const entry of lock.entries.values()) {
      if (
        isWorkspace(entry) ||
        !(isPlatformSpecific(entry.meta) || isBundled(entry.meta) || behindPlatform.has(entry.key))
      ) {
        continue;
      }
      const id = `${entry.name}@${entry.version}`;
      if (locateManifest(dir, storeDirs, entry).manifest) located.add(id);
      else if (!missing.has(id)) missing.set(id, entry);
    }
    const fetched = new Map<string, Json>();
    const unfetched = new Map<string, string>();
    await Promise.all(
      [...missing].map(async ([id, entry]) => {
        if (located.has(id)) return;
        try {
          const cacheDir = tarballCacheDir(root);
          fetched.set(id, await tarballManifest(entry, { cacheDir, fetcher: options.fetcher }));
        } catch (error) {
          unfetched.set(id, message(error));
        }
      }),
    );
    return { dir, authoritative: true, fetched, unfetched, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export type Audit = {
  packages: PackageReport[];
  own: number; // Sumdoor's own packages skipped: workspaces and file: sources under tooling/stubs/
  authoritative: boolean;
  section: string;
  notice: string | null;
  problems: string[];
};

// Judges `tree`'s install of root's bun.lock; NOTICE.md, patches and VENDORED paths are root's.
export function audit(root: string, policy: Policy, tree: InstalledTree = localTree(root)): Audit {
  const lock = parseLockfile(readFileSync(join(root, "bun.lock"), "utf8"));
  const rootManifest = readJson(join(root, "package.json")) ?? {};
  const patchedKeys = [...lock.patched, ...names(rootManifest, "patchedDependencies")];
  const inRepo = (entry: LockEntry): boolean => {
    const path = inRepoSourcePath(entry);
    return path !== null && existsSync(join(root, path));
  };
  const isOwn = (entry: LockEntry): boolean => isOwnStub(entry) && inRepo(entry);
  const shipped = shippedKeys(lock, isOwn);
  const behindPlatform = platformOnlyKeys(lock);
  const problems = shipped.unresolved.map((edge) => `bun.lock: ${edge} does not resolve`);
  const storeDirs = storeDirsOf(tree.dir);

  let own = 0;
  const groups = new Map<string, LockEntry[]>();
  for (const entry of lock.entries.values()) {
    if (isWorkspace(entry) || isOwn(entry)) {
      own++;
      continue;
    }
    const id = `${entry.name}@${entry.version}`;
    groups.set(id, [...(groups.get(id) ?? []), entry]);
  }

  const packages: PackageReport[] = [];
  for (const [id, entries] of groups) {
    const { name, version } = entries[0] as LockEntry;
    const located = entries.map((e) => locateManifest(tree.dir, storeDirs, e));
    const ambiguous = located.find((l) => l.problem !== null)?.problem ?? null;
    const installed = located.find((l) => l.manifest !== null)?.manifest ?? null;
    const manifest = ambiguous === null ? (installed ?? tree.fetched.get(id) ?? null) : null;
    const base = {
      name,
      version,
      patched: isPatched(patchedKeys, name, version),
      vendored: entries.some(inRepo),
      shipped: entries.some((entry) => shipped.keys.has(entry.key)),
      platform: entries.some((entry) => isPlatformSpecific(entry.meta)),
    };
    const bundled = entries.some((entry) => isBundled(entry.meta));
    const platformDep = entries.some((entry) => behindPlatform.has(entry.key));
    if (manifest) {
      const declared = declaredLicence(manifest);
      const report: PackageReport = {
        ...base,
        declared,
        source: installed ? "installed" : "registry",
        verdict: judgeLicence({ ...base, declared }, policy),
      };
      packages.push(report);
      if (report.verdict && !report.verdict.ok) {
        problems.push(`${id}: ${report.verdict.licence} — ${report.verdict.reason}`);
      }
    } else if (ambiguous !== null) {
      const verdict: Verdict = {
        ok: false,
        licence: "unknown",
        basis: "unlisted",
        reason: ambiguous,
      };
      packages.push({ ...base, declared: null, source: "absent", verdict });
      problems.push(`${id}: ${ambiguous}`);
    } else if ((base.platform || bundled || platformDep) && !tree.authoritative) {
      packages.push({ ...base, declared: null, source: "absent", verdict: null });
    } else {
      const unread = tree.unfetched.get(id);
      const tarball = unread ? ` and its lock-pinned tarball could not be read (${unread})` : "";
      const reason = !tree.authoritative
        ? "not installed: run `bun install`"
        : base.platform || platformDep
          ? `platform package not installed by \`bun install --os='*' --cpu='*'\`${tarball}: its licence cannot be judged, so it fails`
          : bundled
            ? `bundled package not placed by \`bun install --os='*' --cpu='*'\`${tarball}: its licence cannot be judged, so it fails`
            : "not installed by the all-platform install: its licence cannot be judged, so it fails";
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
  return { packages, own, authoritative: tree.authoritative, section, notice, problems };
}

export function formatTable(result: Audit): string {
  const status = (p: PackageReport): string => {
    if (!p.verdict) return "not judged: not installed on this machine (--local)";
    const from = p.source === "registry" ? " (lock-pinned tarball)" : "";
    if (p.verdict.ok) return `${p.verdict.basis === "exception" ? "ok (EXCEPTIONS)" : "ok"}${from}`;
    return `FAIL ${p.verdict.basis}: ${p.verdict.reason}`;
  };
  const rows = [
    ["Package", "Version", "Licence", "Shipped", "Verdict"],
    ...result.packages.map((p) =>
      [p.name, p.version, p.verdict?.licence ?? "—", p.shipped ? "yes" : "", status(p)].map(
        redactUrls,
      ),
    ),
  ];
  const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((row) => (row[i] ?? "").length)));
  const lines = rows.map((row) =>
    row.map((text, i) => (i < widths.length ? text.padEnd(widths[i] ?? 0) : text)).join("  "),
  );
  const judged = result.packages.filter((p) => p.verdict).length;
  const failed = result.packages.filter((p) => p.verdict && !p.verdict.ok).length;
  const fromTarballs = result.packages.filter((p) => p.source === "registry").length;
  const unjudged = result.packages.length - judged;
  const scope = result.authoritative
    ? `on an all-platform install (${fromTarballs} from lock-pinned tarballs)`
    : `on this machine's node_modules (--local, not authoritative: ${unjudged} platform packages not installed here are not judged; run without --local)`;
  lines.push(
    "",
    `${judged} judged ${scope} · ${failed} failed · ${result.own} of Sumdoor's own packages skipped`,
  );
  return lines.join("\n");
}

export type RunOptions = {
  root?: string;
  policy?: Policy;
  print?: (line: string) => void;
  install?: Installer; // the all-platform install; tests plant one
};

export async function main(args: readonly string[], options: RunOptions = {}): Promise<number> {
  const root = options.root ?? REPO_ROOT;
  const out = options.print ?? ((line: string) => console.log(line));
  // A version, a reason or the installer's output may carry a URL with credentials.
  const print = (line: string) => out(redactUrls(line));
  const mode = args[0] ?? "table";
  if (args.length > 1 || !["table", "--write", "--check", "--local"].includes(mode)) {
    print("usage: bun tooling/licenses.ts [--write | --check | --local]");
    return 2;
  }
  let tree: InstalledTree | null = null;
  let result: Audit;
  try {
    tree =
      mode === "--local" ? localTree(root) : await (options.install ?? installAllPlatforms)(root);
    result = audit(root, options.policy ?? POLICY, tree);
  } catch (error) {
    print(`licenses: ${message(error)}`);
    return 1;
  } finally {
    tree?.dispose();
  }
  const problems = [...result.problems];
  if (mode === "table" || mode === "--local") {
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
    const fromTarballs = result.packages.filter((p) => p.source === "registry").length;
    print(
      `licenses: clean — ${judged} packages judged on an all-platform install (${fromTarballs} from lock-pinned tarballs), NOTICE.md §2.2 current`,
    );
  }
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
