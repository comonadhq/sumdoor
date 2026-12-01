// Package names (ADR 0004 D2): the root manifest is `sumdoor` and private; every other package.json
// Sumdoor owns is `@sumdoor/<kebab-case>` and private unless it is in PUBLISHED; every dependency on an
// @sumdoor/* package is spelled `workspace:*` — under its own name, never through an `npm:` alias or a
// `file:`/`link:` path into the repository, which install and run but drop out of the declared
// graph `turbo prune` walks (AGENTS.md §9). Root `overrides` are not dependencies and stay out of
// scope. Workspace manifests come from the root's `workspaces` globs; nested manifests
// (tooling/stubs/**) come from `git ls-files -co --exclude-standard`, so a manifest outside the
// globs is held to the same rules. Stays in `bun run test` after B03/S1.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");

// The only packages that may drop `"private": true`; B05/S5 adds `@sumdoor/cli`.
export const PUBLISHED: ReadonlySet<string> = new Set<string>(["@sumdoor/cli"]);

const ROOT_NAME = "sumdoor";
const PACKAGE_NAME = /^@sumdoor\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SCOPE = "@sumdoor/";
const WORKSPACE_SPEC = "workspace:*";
const SUMDOOR_ALIAS = /^npm:(@sumdoor\/[^@\s]+)/;
// `file:` and `link:` specs, and the bare local paths a package manager also reads as one.
const PATH_SPEC = /^(?:file:|link:|\.{1,2}\/|\/|~\/)/;
const PATH_PROTOCOL = /^(?:file:|link:)/;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
const SKIPPED_SEGMENTS = new Set(["node_modules", ".next", ".turbo", "dist"]);
// A hook or wrapper may export these; they would point `git -C <root>` at another repository.
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

type Manifest = Record<string, unknown>;
export type Manifests = { workspaces: string[]; nested: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

function skipped(path: string): boolean {
  return path.split("/").some((segment) => SKIPPED_SEGMENTS.has(segment));
}

function readManifest(root: string, path: string): Manifest | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(root, path), "utf8"));
  } catch {
    return `${path}: not readable as JSON`;
  }
  return isRecord(parsed) ? parsed : `${path}: not a JSON object`;
}

// `workspaces` is either an array of globs or `{ packages: [...], catalog: {...} }`.
function workspacePatterns(manifest: Manifest): string[] {
  const field = manifest.workspaces;
  const patterns = Array.isArray(field) ? field : isRecord(field) ? field.packages : undefined;
  if (!Array.isArray(patterns)) return [];
  return patterns
    .filter((pattern): pattern is string => typeof pattern === "string")
    .map((pattern) => pattern.replace(/^\.\//, "").replace(/\/+$/, ""));
}

export function listManifests(root: string): Manifests {
  const rootManifest = readManifest(root, "package.json");
  const patterns = typeof rootManifest === "string" ? [] : workspacePatterns(rootManifest);
  const excluded = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => new Bun.Glob(pattern.slice(1)));
  const workspaces = new Set<string>();
  for (const pattern of patterns.filter((p) => !p.startsWith("!"))) {
    for (const path of new Bun.Glob(`${pattern}/package.json`).scanSync({
      cwd: root,
      onlyFiles: true,
    })) {
      if (!skipped(path) && !excluded.some((glob) => glob.match(dirname(path)))) {
        workspaces.add(path);
      }
    }
  }
  const nested = git(root, ["ls-files", "-z", "-co", "--exclude-standard"])
    .split("\0")
    .filter((path) => path.endsWith("/package.json"))
    .filter((path) => !skipped(path) && !workspaces.has(path) && existsSync(join(root, path)));
  return { workspaces: [...workspaces].sort(), nested: [...new Set(nested)].sort() };
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel.split(sep)[0] !== "..");
}

// A path spec read as a package manager reads it, from the manifest's directory: `file:` or `link:`
// stripped (a `file://` URL as its absolute path), a bare `./`, `../` or `/` path as written, and
// `~/` from the home directory; null when it points outside the repository. An absolute spelling
// through a symlinked parent (macOS's /var) is compared by real path.
function pathIntoRepo(root: string, manifestPath: string, spec: string): string | null {
  const local = PATH_PROTOCOL.test(spec)
    ? spec.replace(PATH_PROTOCOL, "").replace(/^\/\/[^/]*/, "")
    : spec.startsWith("~/")
      ? join(homedir(), spec.slice(2))
      : spec;
  const target = resolve(root, dirname(manifestPath), local);
  const inside =
    within(root, target) ||
    (existsSync(target) && within(realpathSync(root), realpathSync(target)));
  return inside ? target : null;
}

// The @sumdoor/* name the target directory declares, or a placeholder when it declares none.
function packageNameAt(dir: string): string {
  const manifest = readManifest(dir, "package.json");
  const name = typeof manifest === "string" ? undefined : manifest.name;
  return typeof name === "string" && name.startsWith(SCOPE) ? name : `${SCOPE}<name>`;
}

function checkDependencies(root: string, path: string, manifest: Manifest): string[] {
  const problems: string[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const deps = manifest[field];
    if (deps === undefined) continue;
    if (!isRecord(deps)) {
      problems.push(`${path}: "${field}" is not an object`);
      continue;
    }
    for (const [dep, spec] of Object.entries(deps)) {
      const at = `${path}: ${field}["${dep}"]`;
      if (dep.startsWith(SCOPE)) {
        if (spec !== WORKSPACE_SPEC) {
          problems.push(`${at} is ${JSON.stringify(spec)}, expected "${WORKSPACE_SPEC}"`);
        }
        continue;
      }
      if (typeof spec !== "string") continue;
      if (spec.startsWith("workspace:")) {
        problems.push(`${at} takes the workspace protocol outside ${SCOPE}*`);
        continue;
      }
      const use = (name: string) => `depend on it as "${name}": "${WORKSPACE_SPEC}"`;
      const alias = SUMDOOR_ALIAS.exec(spec)?.[1];
      if (alias !== undefined) {
        problems.push(
          `${at} is ${JSON.stringify(spec)}, an alias of a Sumdoor package; ${use(alias)}`,
        );
        continue;
      }
      const target = PATH_SPEC.test(spec) ? pathIntoRepo(root, path, spec) : null;
      if (target !== null) {
        const name = packageNameAt(target);
        problems.push(`${at} is ${JSON.stringify(spec)}, a path into the repository; ${use(name)}`);
      }
    }
  }
  return problems;
}

function checkRoot(root: string, manifest: Manifest): string[] {
  const problems: string[] = [];
  if (manifest.name !== ROOT_NAME) {
    problems.push(
      `package.json: root name is ${JSON.stringify(manifest.name)}, expected "sumdoor"`,
    );
  }
  if (manifest.private !== true) problems.push(`package.json: root must be "private": true`);
  return [
    ...problems,
    ...checkCatalogs(root, manifest),
    ...checkDependencies(root, "package.json", manifest),
  ];
}

// A `catalog:` dependency takes its spec from the root catalogs, so an alias or a path hidden there
// reaches a Sumdoor package as surely as one written in the dependency itself.
function checkCatalogs(root: string, manifest: Manifest): string[] {
  const problems: string[] = [];
  const workspaces = isRecord(manifest.workspaces) ? manifest.workspaces : {};
  const named: Array<[string, unknown]> = [
    ["workspaces.catalog", workspaces.catalog],
    ["catalog", manifest.catalog],
  ];
  for (const source of [workspaces.catalogs, manifest.catalogs]) {
    if (!isRecord(source)) continue;
    for (const [name, entries] of Object.entries(source)) named.push([`catalogs.${name}`, entries]);
  }
  for (const [label, entries] of named) {
    if (!isRecord(entries)) continue;
    for (const [dep, spec] of Object.entries(entries)) {
      if (typeof spec !== "string") continue;
      const at = `package.json: ${label}["${dep}"]`;
      const alias = SUMDOOR_ALIAS.exec(spec)?.[1];
      if (alias !== undefined || dep.startsWith(SCOPE)) {
        problems.push(
          `${at} is ${JSON.stringify(spec)}; a catalog never holds a Sumdoor package — depend on it as "${alias ?? dep}": "${WORKSPACE_SPEC}"`,
        );
        continue;
      }
      if (PATH_SPEC.test(spec) && pathIntoRepo(root, "package.json", spec) !== null) {
        problems.push(
          `${at} is ${JSON.stringify(spec)}, a path into the repository; a catalog holds registry versions only`,
        );
      }
    }
  }
  return problems;
}

function checkPackage(
  root: string,
  path: string,
  manifest: Manifest,
  published: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  const name = manifest.name;
  if (typeof name !== "string") {
    problems.push(`${path}: "name" is missing`);
  } else if (!PACKAGE_NAME.test(name)) {
    problems.push(`${path}: name "${name}" is not @sumdoor/<kebab-case>`);
  }
  if (manifest.private !== true && !(typeof name === "string" && published.has(name))) {
    problems.push(`${path}: "private": true is required for a package outside PUBLISHED`);
  }
  return [...problems, ...checkDependencies(root, path, manifest)];
}

export function checkPackageNames(
  root: string = REPO_ROOT,
  published: ReadonlySet<string> = PUBLISHED,
): string[] {
  const rootManifest = readManifest(root, "package.json");
  const problems =
    typeof rootManifest === "string" ? [rootManifest] : checkRoot(root, rootManifest);
  const { workspaces, nested } = listManifests(root);
  for (const path of [...workspaces, ...nested].sort()) {
    const manifest = readManifest(root, path);
    problems.push(
      ...(typeof manifest === "string"
        ? [manifest]
        : checkPackage(root, path, manifest, published)),
    );
  }
  return problems;
}

// Planted controls: a minimal clean tree in a temporary git repository, with one manifest
// overridden (or removed, with null) per control.
type Tree = Record<string, Manifest | string | null>;

const CLEAN_TREE: Record<string, Manifest> = {
  "package.json": {
    name: "sumdoor",
    private: true,
    workspaces: { packages: ["apps/*", "packages/*", "tooling"], catalog: { hono: "4.13.13" } },
    overrides: { sharp: "file:./tooling/stubs/sharp" },
  },
  "apps/api/package.json": {
    name: "@sumdoor/api",
    private: true,
    dependencies: { "@sumdoor/db": "workspace:*", hono: "catalog:" },
    devDependencies: { "@sumdoor/tsconfig": "workspace:*" },
  },
  "packages/db/package.json": { name: "@sumdoor/db", private: true },
  "packages/tsconfig/package.json": { name: "@sumdoor/tsconfig", private: true },
  "tooling/package.json": {
    name: "@sumdoor/tooling",
    private: true,
    devDependencies: { "@sumdoor/tsconfig": "workspace:*" },
  },
  "tooling/stubs/sharp/package.json": { name: "@sumdoor/sharp-stub", private: true },
};

function plant(overrides: Tree): string {
  const dir = mkdtempSync(join(tmpdir(), "sumdoor-package-names-"));
  for (const [path, content] of Object.entries({ ...CLEAN_TREE, ...overrides })) {
    if (content === null) continue;
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
  git(dir, ["init", "-q"]);
  // Only the tree's own .gitignore counts, never the machine's global excludes file, so an
  // installed or built manifest reaches the scan here as it does on CI.
  git(dir, ["config", "core.excludesFile", "/dev/null"]);
  return dir;
}

function checkPlanted(overrides: Tree = {}, published?: ReadonlySet<string>): string[] {
  const dir = plant(overrides);
  try {
    return checkPackageNames(dir, published);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withPlanted<T>(overrides: Tree, read: (dir: string) => T): T {
  const dir = plant(overrides);
  try {
    return read(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("package names on the real tree", () => {
  test("the root is sumdoor, every other manifest is a private @sumdoor/* package", () => {
    expect(checkPackageNames(REPO_ROOT)).toEqual([]);
  });

  test("the workspace globs resolve to the packages, and nested manifests are read", () => {
    const { workspaces, nested } = listManifests(REPO_ROOT);

    expect(workspaces).toContain("apps/api/package.json");
    expect(workspaces).toContain("tooling/package.json");
    expect(workspaces.some((path) => path.startsWith("packages/"))).toBe(true);
    expect(nested).toContain("tooling/stubs/sharp/package.json");
    expect([...workspaces, ...nested].filter(skipped)).toEqual([]);
  });

  test("PUBLISHED holds only @sumdoor/<kebab-case> names", () => {
    expect([...PUBLISHED].filter((name) => !PACKAGE_NAME.test(name))).toEqual([]);
  });

  // ADR 0006 D8: @sumdoor/cli is the only package Sumdoor ever publishes (B05/S5 adds it).
  test("PUBLISHED holds nothing but @sumdoor/cli", () => {
    expect([...PUBLISHED].filter((name) => name !== "@sumdoor/cli")).toEqual([]);
  });
});

// B01 contract, `tooling` as a package: `bun test` runs every gate test, turbo never replays a
// cached pass of a gate that reads the whole repository (DS-68), and every planted control is
// built at runtime, so nothing is committed under tooling/__fixtures__/ (DS-64).
describe("tooling as a package", () => {
  const read = (path: string) => JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8"));

  test("tooling/package.json is @sumdoor/tooling, private, testing with bun test but for the ledger leg", () => {
    expect(read("tooling/package.json")).toMatchObject({
      name: "@sumdoor/tooling",
      private: true,
      scripts: { test: "bun test --path-ignore-patterns='ledger.test.ts'" },
    });
  });

  test("tooling/turbo.json turns caching off for test", () => {
    expect(read("tooling/turbo.json").tasks?.test?.cache).toBe(false);
  });

  test("tooling/__fixtures__/ holds no file", () => {
    expect(
      git(REPO_ROOT, ["ls-files", "-co", "--exclude-standard", "--", "tooling/__fixtures__"]),
    ).toBe("");
  });
});

describe("package names, planted controls", () => {
  test("the clean planted tree passes, so each control reds for its own reason", () => {
    expect(checkPlanted()).toEqual([]);
  });

  test('"name": "sumdoor-api" fails', () => {
    expect(
      checkPlanted({ "apps/api/package.json": { name: "sumdoor-api", private: true } }),
    ).toEqual(['apps/api/package.json: name "sumdoor-api" is not @sumdoor/<kebab-case>']);
  });

  // Kebab case is lower-case words joined by single hyphens, the whole name and nothing around it.
  test.each([
    ["@sumdoor/Api"],
    ["@sumdoor/financeMath"],
    ["@sumdoor/api-V2"],
    ["@sumdoor/api_v2"],
    ["@sumdoor/api-v_2"],
    ["@sumdoor/api.v2"],
    ["@sumdoor/ui/icons"],
    ["@sumdoor/-api"],
    ["@sumdoor/api-"],
    ["@sumdoor/api--v2"],
    ["x@sumdoor/api"],
    ["@other/api"],
    ["api"],
  ])("name %p fails", (name) => {
    expect(checkPlanted({ "packages/db/package.json": { name, private: true } })).toEqual([
      `packages/db/package.json: name "${name}" is not @sumdoor/<kebab-case>`,
    ]);
  });

  test.each([["@sumdoor/finance-math"], ["@sumdoor/s3"], ["@sumdoor/api-v2"]])(
    "name %p passes",
    (name) => {
      expect(checkPlanted({ "packages/db/package.json": { name, private: true } })).toEqual([]);
    },
  );

  test('an @sumdoor dependency spelled "^0.0.0" fails', () => {
    expect(
      checkPlanted({
        "apps/api/package.json": {
          name: "@sumdoor/api",
          private: true,
          dependencies: { "@sumdoor/db": "^0.0.0" },
        },
      }),
    ).toEqual([
      'apps/api/package.json: dependencies["@sumdoor/db"] is "^0.0.0", expected "workspace:*"',
    ]);
  });

  // Spelled here, not taken from DEPENDENCY_FIELDS, so a field dropped there reds.
  test.each([
    ["dependencies"],
    ["devDependencies"],
    ["peerDependencies"],
    ["optionalDependencies"],
  ])("every dependency field is read: %s", (field) => {
    expect(
      checkPlanted({
        "tooling/package.json": {
          name: "@sumdoor/tooling",
          private: true,
          [field]: { "@sumdoor/tsconfig": "workspace:^" },
        },
      }),
    ).toEqual([
      `tooling/package.json: ${field}["@sumdoor/tsconfig"] is "workspace:^", expected "workspace:*"`,
    ]);
  });

  test("the workspace protocol under a name outside @sumdoor/* fails", () => {
    expect(
      checkPlanted({
        "apps/api/package.json": {
          name: "@sumdoor/api",
          private: true,
          dependencies: { db: "workspace:*" },
        },
      }),
    ).toEqual([
      'apps/api/package.json: dependencies["db"] takes the workspace protocol outside @sumdoor/*',
    ]);
  });

  test("an @sumdoor/* package reached through an npm: alias fails", () => {
    expect(
      checkPlanted({
        "apps/api/package.json": {
          name: "@sumdoor/api",
          private: true,
          dependencies: { db: "npm:@sumdoor/db@*" },
        },
      }),
    ).toEqual([
      'apps/api/package.json: dependencies["db"] is "npm:@sumdoor/db@*", an alias of a Sumdoor package; depend on it as "@sumdoor/db": "workspace:*"',
    ]);
  });

  test.each([
    ["file:../../packages/db", "@sumdoor/db"],
    ["link:../../packages/db", "@sumdoor/db"],
    ["file:./vendor/db.tgz", "@sumdoor/<name>"],
  ])("a dependency spelled %p, a path into the repository, fails", (spec, name) => {
    expect(
      checkPlanted({
        "apps/api/package.json": {
          name: "@sumdoor/api",
          private: true,
          dependencies: { db: spec },
        },
      }),
    ).toEqual([
      `apps/api/package.json: dependencies["db"] is "${spec}", a path into the repository; depend on it as "${name}": "workspace:*"`,
    ]);
  });

  test("an absolute path into the repository fails, as a file:// URL or through a symlink", () => {
    const { problems, url, real } = withPlanted({}, (dir) => {
      const url = `file://${dir}/packages/db`;
      const real = `file:${realpathSync(dir)}/packages/tsconfig`;
      writeFileSync(
        join(dir, "apps/api/package.json"),
        JSON.stringify({
          name: "@sumdoor/api",
          private: true,
          dependencies: { db: url, ts: real },
        }),
      );
      return { problems: checkPackageNames(dir), url, real };
    });

    expect(problems).toEqual([
      `apps/api/package.json: dependencies["db"] is "${url}", a path into the repository; depend on it as "@sumdoor/db": "workspace:*"`,
      `apps/api/package.json: dependencies["ts"] is "${real}", a path into the repository; depend on it as "@sumdoor/tsconfig": "workspace:*"`,
    ]);
  });

  test("an alias of another package and a path outside the repository are not this gate's", () => {
    expect(
      checkPlanted({
        "apps/api/package.json": {
          name: "@sumdoor/api",
          private: true,
          dependencies: {
            pad: "npm:left-pad@1.3.0",
            db: "file:../../../elsewhere/db",
            ext: "../../../elsewhere/ext",
            abs: "/opt/vendor/abs",
            home: "~/elsewhere/home",
          },
        },
      }),
    ).toEqual([]);
  });

  test("a root override is not a dependency; the same spec as a dependency fails", () => {
    const root = CLEAN_TREE["package.json"];

    expect(root?.overrides).toEqual({ sharp: "file:./tooling/stubs/sharp" });
    expect(checkPlanted()).toEqual([]);
    expect(
      checkPlanted({
        "package.json": { ...root, devDependencies: { sharp: "file:./tooling/stubs/sharp" } },
      }),
    ).toEqual([
      'package.json: devDependencies["sharp"] is "file:./tooling/stubs/sharp", a path into the repository; depend on it as "@sumdoor/sharp-stub": "workspace:*"',
    ]);
  });

  test("a non-private package fails, whether private is false or missing", () => {
    expect(
      checkPlanted({
        "apps/api/package.json": { name: "@sumdoor/api", private: false },
        "packages/db/package.json": { name: "@sumdoor/db" },
      }),
    ).toEqual([
      'apps/api/package.json: "private": true is required for a package outside PUBLISHED',
      'packages/db/package.json: "private": true is required for a package outside PUBLISHED',
    ]);
  });

  test("a package in PUBLISHED may be public", () => {
    const tree = { "packages/cli/package.json": { name: "@sumdoor/cli", version: "0.1.0" } };

    expect(checkPlanted(tree, new Set())).toEqual([
      'packages/cli/package.json: "private": true is required for a package outside PUBLISHED',
    ]);
    expect(checkPlanted(tree, new Set(["@sumdoor/cli"]))).toEqual([]);
  });

  test("the root must be named sumdoor and be private", () => {
    expect(
      checkPlanted({ "package.json": { ...CLEAN_TREE["package.json"], name: "sumdoor-monorepo" } }),
    ).toEqual(['package.json: root name is "sumdoor-monorepo", expected "sumdoor"']);
    expect(
      checkPlanted({ "package.json": { ...CLEAN_TREE["package.json"], private: false } }),
    ).toEqual(['package.json: root must be "private": true']);
  });

  test("a nested manifest outside the workspace globs is held to the same rules", () => {
    expect(
      checkPlanted({
        "tooling/stubs/sharp/package.json": { name: "sharp", version: "0.0.0" },
        "scripts/probe/package.json": { name: "@sumdoor/probe", private: true },
      }),
    ).toEqual([
      'tooling/stubs/sharp/package.json: name "sharp" is not @sumdoor/<kebab-case>',
      'tooling/stubs/sharp/package.json: "private": true is required for a package outside PUBLISHED',
    ]);
  });

  test("a manifest that is not JSON fails", () => {
    expect(checkPlanted({ "packages/db/package.json": "{ name: @sumdoor/db" })).toEqual([
      "packages/db/package.json: not readable as JSON",
    ]);
  });

  test("installed, built and ignored manifests are not Sumdoor's", () => {
    const tree: Tree = {
      ".gitignore": "*.local/\n",
      "apps/api/node_modules/left-pad/package.json": { name: "left-pad" },
      "apps/dashboard/.next/package.json": { type: "commonjs" },
      "packages/db/dist/package.json": { name: "db-dist" },
      "apps/api/scratch.local/package.json": { name: "scratch" },
    };

    expect(checkPlanted(tree)).toEqual([]);
  });

  // DS-64: every planted control is built at runtime, so tooling/__fixtures__/ is never exempt.
  test("a committed manifest under tooling/__fixtures__/ is judged like any other", () => {
    expect(
      checkPlanted({ "tooling/__fixtures__/licenses/gpl/package.json": { name: "gpl-fixture" } }),
    ).toEqual([
      'tooling/__fixtures__/licenses/gpl/package.json: name "gpl-fixture" is not @sumdoor/<kebab-case>',
      'tooling/__fixtures__/licenses/gpl/package.json: "private": true is required for a package outside PUBLISHED',
    ]);
  });

  test("workspace packages come from the root's globs, not a recursive search", () => {
    const resolved = withPlanted(
      {
        "package.json": { name: "sumdoor", private: true, workspaces: ["apps/*", "!apps/legacy"] },
        "apps/legacy/package.json": { name: "@sumdoor/legacy", private: true },
      },
      (dir) => listManifests(dir),
    );

    expect(resolved.workspaces).toEqual(["apps/api/package.json"]);
    expect(resolved.nested).toEqual([
      "apps/legacy/package.json",
      "packages/db/package.json",
      "packages/tsconfig/package.json",
      "tooling/package.json",
      "tooling/stubs/sharp/package.json",
    ]);
  });
});

describe("bare paths and catalogs", () => {
  test("a bare relative or absolute path into the repository fails, resolved as written", () => {
    const { problems, abs } = withPlanted({}, (dir) => {
      const abs = `${dir}/packages/tsconfig`;
      writeFileSync(
        join(dir, "apps/api/package.json"),
        JSON.stringify({
          name: "@sumdoor/api",
          private: true,
          dependencies: { db: "../../packages/db", ts: abs },
        }),
      );
      return { problems: checkPackageNames(dir), abs };
    });
    expect(problems).toEqual([
      `apps/api/package.json: dependencies["db"] is "../../packages/db", a path into the repository; depend on it as "@sumdoor/db": "workspace:*"`,
      `apps/api/package.json: dependencies["ts"] is "${abs}", a path into the repository; depend on it as "@sumdoor/tsconfig": "workspace:*"`,
    ]);
  });

  test("a catalog entry aliasing a Sumdoor package or a path into the repository fails", () => {
    const problems = checkPlanted({
      "package.json": {
        name: "sumdoor",
        private: true,
        workspaces: {
          packages: ["apps/*", "packages/*", "tooling"],
          catalog: { db: "npm:@sumdoor/db@*", local: "file:./packages/db", hono: "4.13.13" },
        },
      },
    });
    expect(problems.filter((p) => p.startsWith("package.json: workspaces.catalog"))).toHaveLength(
      2,
    );
  });

  // A `catalog:` spec resolves through any of Bun's four catalog locations.
  test.each([
    ["workspaces.catalog", { workspaces: { packages: ["apps/*"], catalog: { db: "x" } } }],
    ["catalog", { workspaces: ["apps/*"], catalog: { db: "x" } }],
    ["catalogs.web", { workspaces: { packages: ["apps/*"], catalogs: { web: { db: "x" } } } }],
    ["catalogs.web", { workspaces: ["apps/*"], catalogs: { web: { db: "x" } } }],
  ])("an alias of a Sumdoor package in %s fails", (label, shape) => {
    const spec = "npm:@sumdoor/db@*";
    const root = JSON.parse(JSON.stringify(shape).replace('"x"', JSON.stringify(spec)));
    expect(checkPlanted({ "package.json": { name: "sumdoor", private: true, ...root } })).toEqual([
      `package.json: ${label}["db"] is "${spec}"; a catalog never holds a Sumdoor package — depend on it as "@sumdoor/db": "workspace:*"`,
    ]);
  });
});
