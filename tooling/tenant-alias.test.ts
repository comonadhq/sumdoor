// Tenant alias (ADR 0004 D2): the tenant is the Space, so no identifier, string, comment, file or
// directory name under apps/, packages/ or tooling/ holds `team`, `teams`, `team_id`, `teamId` or
// `Team` as a whole word, in any case. Words are split on separators and on case boundaries, so
// `teamName`, `team_members`, `TeamSettings` and `spaceTeam` are caught and `steam` or `teammate`
// are not. A third-party name that holds the word is allow-listed by exact string with its reason.
// Files come from `git ls-files -co --exclude-standard`; a symlink is read through to its target, and
// one that cannot be read fails. A file whose listed path has a binary extension is skipped (a link
// is judged by its own name, as tsc and Bun read it, never its target's); a NUL byte never makes a
// file binary, so a source file holding one is still read, and a file is decoded as tsc decodes it
// (a UTF-16 byte-order mark selects UTF-16, never-build's decodeSource). This file and its fixtures
// are skipped.
// B03/S1 absorbs this into docs:check's forbidden-words leg.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  type Stats,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { decodeSource } from "./never-build";

const REPO_ROOT = resolve(import.meta.dir, "..");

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
const SELF = "tooling/tenant-alias.test.ts";
const FIXTURES = "tooling/__fixtures__/names/";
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
const WORD = /[A-Za-z0-9_$-]+/g;
const SEPARATORS = /[_$-]+/;
// Case boundaries: `HTTPTeamID` → HTTP, Team, ID; `teamName2` → team, Name, 2.
const CASE_PIECE = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;
const IDENTIFIER_CHAR = "[A-Za-z0-9_$]";
// A hook or wrapper may export these; they would point `git -C <root>` at another repository.
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

const ALLOW_PATTERNS = ALLOW.map(
  ({ text }) =>
    new RegExp(
      `(?<!${IDENTIFIER_CHAR})${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${IDENTIFIER_CHAR})`,
      "g",
    ),
);

export type Alias = { line: number; match: string };

function git(root: string, args: string[]): string {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function isAlias(word: string): boolean {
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

function skipped(file: string): boolean {
  return (
    file === SELF ||
    file.startsWith(FIXTURES) ||
    SKIPPED_NAMES.has(basename(file)) ||
    file.split("/").some((segment) => SKIPPED_SEGMENTS.has(segment))
  );
}

export function listScannedFiles(root: string = REPO_ROOT): string[] {
  const out = git(root, ["ls-files", "-z", "-co", "--exclude-standard", "--", ...SCOPES]);
  return [...new Set(out.split("\0"))].filter((file) => file !== "" && !skipped(file)).sort();
}

// "": nothing to scan (the listed path has a binary extension, or it is not a regular file). The
// extension is the listed path's, never a link target's: tsc and Bun compile `src/shared.ts` linked to
// `lib/blob.bin` as TypeScript. A NUL byte does not skip a file, and a UTF-16 file is read as UTF-16.
function regularText(listed: string, readPath: string, stat: Stats): string {
  if (!stat.isFile() || BINARY_EXTENSIONS.has(extname(listed).toLowerCase())) return "";
  return decodeSource(readFileSync(readPath));
}

// What a listed file gives the scan: its text, and for a symlink the target path git stores too.
// A symlink is read through to its target, so a link under apps/ to a file outside the scopes is
// scanned as the app's code; one that dangles, or whose target is not a regular file inside the
// repository, cannot be read and is reported. null: listed but not on disk (deleted, not staged).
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

// Reports `<file>:<line>: <match>` for content, `<file>: <match> (file name)` and
// `<dir>/: <match> (directory name)` for paths, `<file>: <match> (link target)` for the target path
// of a symlink, and a symlink it cannot read through.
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

// Planted controls: a temporary git repository holding a clean tree plus the planted files.
const CLEAN_TREE: Record<string, string> = {
  "apps/api/src/spaces.ts":
    "export function spaceIds(spaceId: string): string[] {\n  return [spaceId];\n}\n",
  "packages/db/src/index.ts": 'export const tenantColumn = "space_id";\n',
  "tooling/check.ts": 'export const scopes = ["apps", "packages", "tooling"];\n',
};

// `links` maps a symlink's path to its target, written as the link stores it.
// A source file encoded as UTF-16 with its byte-order mark, in either byte order: tsc reads both.
function utf16(text: string, order: "le" | "be"): Uint8Array {
  const bytes = Buffer.from(`\uFEFF${text}`, "utf16le");
  return order === "le" ? bytes : bytes.swap16();
}

function scanPlanted(
  files: Record<string, string | Uint8Array> = {},
  links: Record<string, string> = {},
): string[] {
  const dir = mkdtempSync(join(tmpdir(), "nech-tenant-alias-"));
  try {
    for (const [path, content] of Object.entries({ ...CLEAN_TREE, ...files })) {
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    for (const [path, target] of Object.entries(links)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      symlinkSync(target, join(dir, path));
    }
    git(dir, ["init", "-q"]);
    // Only the tree's own .gitignore counts, never the machine's global excludes file (which may
    // hide node_modules/ or *.log), so each skip control is exercised here as it is on CI.
    git(dir, ["config", "core.excludesFile", "/dev/null"]);
    return scanTenantAlias(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("tenant alias on the real tree", () => {
  test("apps/, packages/ and tooling/ hold no tenant alias", () => {
    expect(scanTenantAlias(REPO_ROOT)).toEqual([]);
  });

  test("the scan reads the tree, not an empty listing", () => {
    const files = listScannedFiles(REPO_ROOT);

    expect(files).toContain("apps/api/package.json");
    expect(files).toContain("tooling/package.json");
    expect(files.some((file) => file.startsWith("packages/"))).toBe(true);
    expect(files).not.toContain(SELF);
    expect(files.filter(skipped)).toEqual([]);
  });

  test("every allow-list entry is distinct, holds the word and carries a reason", () => {
    expect(new Set(ALLOW.map(({ text }) => text)).size).toBe(ALLOW.length);
    for (const { text, reason } of ALLOW) {
      expect((text.match(WORD) ?? []).some(isAlias)).toBe(true);
      expect(reason.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("tenant alias, words", () => {
  test.each([
    ["const teamId = spaceId;", "teamId"],
    ["select team_id from spaces", "team_id"],
    ["const teams = [];", "teams"],
    ["<h1>Team</h1>", "Team"],
    ["const TEAMS = 2;", "TEAMS"],
    ["const TEAMID = 1;", "TEAMID"],
    ["const TEAMIDS = [];", "TEAMIDS"],
    // Case pieces miss an odd casing; the whole word, lower-cased, still holds the alias.
    ["const TEAMiD = 1;", "TEAMiD"],
    ["const x_TEAMiD = 1;", "x_TEAMiD"],
    ["type T = { teamName: string };", "teamName"],
    ["create table team_members ();", "team_members"],
    ["export function TeamSettings() {}", "TeamSettings"],
    ["const spaceTeam = 1;", "spaceTeam"],
    ["const HTTPTeamIDs = [];", "HTTPTeamIDs"],
    ['<div className="team-card" />', "team-card"],
    ['href="/settings/team"', "team"],
    ['toast("Your team is ready")', "team"],
    ['const s = "first line\\nteam";', "nteam"],
    ["// see the team page", "team"],
    ["process.env.MY_TURBO_TEAM_X", "MY_TURBO_TEAM_X"],
    ["process.env.TURBO_TEAMS", "TURBO_TEAMS"],
    ["Apple Team IDs", "Team"],
  ])("%p holds an alias", (line, match) => {
    expect(findAliases(line)).toEqual([{ line: 1, match }]);
  });

  test.each([
    ["const steam = 1;"],
    ["a teammate is a person"],
    ["Steamboat"],
    ["teamwork"],
    ["esteem"],
    ["process.env.TURBO_TEAM"],
    ['title: "Apple Team ID"'],
    ["export const spaceId = 1;"],
  ])("%p holds none", (line) => {
    expect(findAliases(line)).toEqual([]);
  });

  test("an allow-listed name on a line does not hide an alias beside it", () => {
    expect(findAliases("const a = process.env.TURBO_TEAM ?? teamId;")).toEqual([
      { line: 1, match: "teamId" },
    ]);
  });

  test("line numbers are 1-based", () => {
    expect(findAliases("export {};\n\nconst teams = [];\n")).toEqual([{ line: 3, match: "teams" }]);
  });
});

describe("tenant alias, planted controls", () => {
  test("a symlink under apps/ is scanned through to its target, under the link's path", () => {
    expect(
      scanPlanted(
        { "shared.ts": "export const team_id = 1;\n" },
        { "apps/api/src/shared.ts": "../../../shared.ts" },
      ),
    ).toEqual(["apps/api/src/shared.ts:1: team_id"]);
  });

  // A link is skipped or read by its own extension, as tsc and Bun treat it: a `.ts` link to a file
  // named `.bin` is code, and a `.png` link to a `.ts` file outside the scopes is an image.
  test("a symlink is skipped or read by its own extension, never its target's", () => {
    expect(
      scanPlanted(
        {
          "lib/blob.bin": "export const teamId = 1;\n",
          "lib/logo.ts": "export const teamId = 2;\n",
        },
        {
          "apps/api/src/shared.ts": "../../../lib/blob.bin",
          "apps/dashboard/public/logo.png": "../../../lib/logo.ts",
        },
      ),
    ).toEqual(["apps/api/src/shared.ts:1: teamId"]);
  });

  test("a symlink whose target path holds an alias reports it", () => {
    expect(
      scanPlanted(
        { "lib/team/clean.ts": "export {};\n" },
        { "apps/api/src/clean.ts": "../../../lib/team/clean.ts" },
      ),
    ).toEqual(["apps/api/src/clean.ts: team (link target)"]);
  });

  test("a symlink that dangles, leaves the repository or names a directory fails, naming it", () => {
    const outside = mkdtempSync(join(tmpdir(), "nech-tenant-alias-outside-"));
    try {
      writeFileSync(join(outside, "shared.ts"), "export {};\n");
      for (const target of [join(outside, "shared.ts"), "../missing.ts", "../../../lib"]) {
        expect(
          scanPlanted({ "lib/clean.ts": "export {};\n" }, { "apps/api/src/linked.ts": target }),
        ).toEqual([
          `apps/api/src/linked.ts: a symlink to ${target}, not a regular file inside the repository, so it cannot be scanned`,
        ]);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("the clean planted tree passes, so each control reds for its own reason", () => {
    expect(scanPlanted()).toEqual([]);
  });

  test("`teamId` in a file under apps/ fails", () => {
    expect(
      scanPlanted({
        "apps/api/src/spaces.ts": "export const spaceId = 1;\nexport const teamId = spaceId;\n",
      }),
    ).toEqual(["apps/api/src/spaces.ts:2: teamId"]);
  });

  test("`TURBO_TEAM` and Apple's `Team ID` pass", () => {
    expect(
      scanPlanted({
        "apps/api/src/env.ts": "export const cache = process.env.TURBO_TEAM;\n",
        "packages/auth/README.md": "Find the Team ID in the Apple developer account.\n",
      }),
    ).toEqual([]);
  });

  test("a directory named team/ fails once, however many files it holds", () => {
    expect(
      scanPlanted({
        "apps/dashboard/src/app/team/page.tsx": "export default function Page() {}\n",
        "apps/dashboard/src/app/team/layout.tsx": "export default function Layout() {}\n",
      }),
    ).toEqual(["apps/dashboard/src/app/team/: team (directory name)"]);
  });

  test("a file named after the alias fails", () => {
    expect(scanPlanted({ "packages/ui/src/TeamCard.tsx": "export function Card() {}\n" })).toEqual([
      "packages/ui/src/TeamCard.tsx: TeamCard (file name)",
    ]);
  });

  test("packages/ and tooling/ are scanned as well as apps/", () => {
    expect(
      scanPlanted({
        "packages/db/src/index.ts": 'export const column = "team_id";\n',
        "tooling/check.ts": "// TeamSettings\n",
      }),
    ).toEqual(["packages/db/src/index.ts:1: team_id", "tooling/check.ts:1: TeamSettings"]);
  });

  test("files outside apps/, packages/ and tooling/ are left to the docs prose scan", () => {
    expect(scanPlanted({ "docs/notes.md": "team\n", "turbo.json": '{ "team": true }\n' })).toEqual(
      [],
    );
  });

  test("installed, built, ignored, lockfile and binary files are skipped", () => {
    const team = new TextEncoder().encode("team");
    expect(
      scanPlanted({
        ".gitignore": "*.local\n",
        "apps/api/node_modules/team/index.js": "module.exports = team;\n",
        "apps/dashboard/.next/server/team.js": "team\n",
        "apps/api/.turbo/turbo-build.log": "team\n",
        "packages/db/dist/team.js": "team\n",
        "apps/api/notes.local": "team\n",
        "apps/api/bun.lock": "team\n",
        "apps/dashboard/public/logo.png": new Uint8Array([0x89, 0x50, 0x00, ...team]),
        "apps/dashboard/public/blob.bin": new Uint8Array([0x00, ...team]),
      }),
    ).toEqual([]);
  });

  test("a NUL byte does not make a source file binary: `teamId` after one fails", () => {
    expect(
      scanPlanted({ "apps/api/src/nul.ts": "// a stray\u0000 byte\nexport const teamId = 1;\n" }),
    ).toEqual(["apps/api/src/nul.ts:2: teamId"]);
  });

  test("a file is decoded as tsc decodes it: `teamId` in UTF-16 (either byte order) or after a UTF-8 BOM fails", () => {
    const text = "// UTF-16\nexport const teamId = 1;\n";
    expect(
      scanPlanted({
        "apps/api/src/utf16le.ts": utf16(text, "le"),
        "apps/api/src/utf16be.ts": utf16(text, "be"),
        "apps/api/src/utf8bom.ts": "\uFEFFexport const teamId = 1;\n",
      }),
    ).toEqual([
      "apps/api/src/utf16be.ts:2: teamId",
      "apps/api/src/utf16le.ts:2: teamId",
      "apps/api/src/utf8bom.ts:1: teamId",
    ]);
  });

  test("this file and its fixtures are skipped", () => {
    expect(
      scanPlanted({
        [SELF]: "const teamId = 1;\n",
        [`${FIXTURES}planted.ts`]: "const teamId = 1;\n",
      }),
    ).toEqual([]);
  });
});
