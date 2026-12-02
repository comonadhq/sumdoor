import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  BEGIN_MARKER,
  END_MARKER,
  type InstalledTree,
  type Installer,
  localTree,
  main,
  type Policy,
  readSection,
} from "./licenses";
import { gitEnv } from "./never-name";

type Json = Record<string, unknown>;

export type Pkg = {
  name: string;
  version?: string;
  license?: unknown;
  dep?: "prod" | "dev" | "none";
  os?: string;
  spec?: string;
  resolved?: string;
  manifestName?: string;
  meta?: Json;
  installed?: boolean;
  layout?: "store" | "hoisted";
  lockKey?: string;
};

export type Tree = {
  packages: Pkg[];
  patched?: string[];
  noticeRows?: string[];
  dirs?: string[];
};

export const base: Pkg[] = [
  { name: "fixture-mit", license: "MIT" },
  { name: "fixture-tool", license: "ISC", dep: "dev" },
];

export function createTreeTracker() {
  const trees: string[] = [];
  const tempDir = (prefix: string) => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    trees.push(root);
    return root;
  };
  const cleanup = () => {
    for (const root of trees) rmSync(root, { recursive: true, force: true });
  };
  const makeTree = (tree: Tree): string => {
    const root = tempDir("sumdoor-licences-");
    const put = putIn(root);
    const edges = (keep: (pkg: Pkg) => boolean) =>
      Object.fromEntries(
        tree.packages.filter(keep).map((pkg) => [pkg.name, pkg.spec ?? versionOf(pkg)]),
      );
    const lock = {
      lockfileVersion: 1,
      workspaces: {
        "": { name: "fixture-root" },
        "apps/web": {
          name: "@sumdoor/web",
          dependencies: edges((pkg) => (pkg.dep ?? "prod") === "prod" && !pkg.os),
          devDependencies: edges((pkg) => pkg.dep === "dev"),
          optionalDependencies: edges((pkg) => pkg.os !== undefined && pkg.dep !== "none"),
        },
      },
      packages: {
        "@sumdoor/web": ["@sumdoor/web@workspace:apps/web"],
        ...Object.fromEntries(
          tree.packages.map((pkg) => {
            const ident = `${pkg.name}@${pkg.spec ?? versionOf(pkg)}`;
            const meta = { ...(pkg.os ? { os: pkg.os, cpu: "arm64" } : {}), ...pkg.meta };
            const resolved = pkg.resolved === undefined ? [] : [pkg.resolved];
            return [
              pkg.lockKey ?? pkg.name,
              pkg.spec ? [ident, meta, ...resolved] : [ident, "", meta, "sha512-fixture"],
            ];
          }),
        ),
      },
    };
    put("bun.lock", `// fixture lockfile\n${withTrailingCommas(JSON.stringify(lock, null, 2))}\n`);
    const patched = Object.fromEntries((tree.patched ?? []).map((key) => [key, `patches/${key}`]));
    put(
      "package.json",
      JSON.stringify({ name: "fixture-root", private: true, patchedDependencies: patched }),
    );
    for (const pkg of tree.packages) {
      if (pkg.installed === false) continue;
      const licence = pkg.license === undefined ? {} : { license: pkg.license };
      put(
        `${installedDir(pkg)}/package.json`,
        JSON.stringify({ name: pkg.manifestName ?? pkg.name, version: versionOf(pkg), ...licence }),
      );
    }
    put(
      "NOTICE.md",
      [
        "# NOTICE.md",
        "",
        "### 2.1 Dependencies whose licence asks for a notice",
        "",
        "| Component | Licence | Used for | Notice to keep | Confirmed at |",
        "|---|---|---|---|---|",
        ...(tree.noticeRows ?? []),
        "",
        "### 2.2 Dependency licences (generated)",
        "",
        BEGIN_MARKER,
        END_MARKER,
        "",
        "### 2.3 Data sources and services",
        "",
      ].join("\n"),
    );
    for (const dir of tree.dirs ?? []) mkdirSync(join(root, dir), { recursive: true });
    return root;
  };
  const check = async (tree: Tree, with_: Policy = policy(), install: Installer = planted()) => {
    const root = makeTree(tree);
    await run(root, ["--write"], with_, install);
    return { root, ...(await run(root, ["--check"], with_, install)) };
  };
  return { tempDir, makeTree, check, cleanup };
}

export const putIn = (root: string) => (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

export const policy = (over: Partial<Policy> = {}): Policy => ({
  fontPackages: [],
  exceptions: [],
  vendored: [],
  ...over,
});

const versionOf = (pkg: Pkg) => pkg.version ?? "1.0.0";
const withTrailingCommas = (json: string) => json.replace(/([^,{[\s])(?=\n\s*[}\]])/g, "$1,");
export const installedDir = (pkg: Pkg) => {
  const local = pkg.spec?.startsWith("file:") ? pkg.spec.slice("file:".length) : undefined;
  if (local !== undefined) return local.replace(/^\.\//, "");
  return pkg.layout === "hoisted"
    ? `node_modules/${pkg.name}`
    : `node_modules/.bun/${pkg.name.replace("/", "+")}@${versionOf(pkg)}/node_modules/${pkg.name}`;
};

export const planted =
  (over: Partial<InstalledTree> = {}): Installer =>
  async (root) => ({ ...localTree(root), authoritative: true, ...over });

export async function run(
  root: string,
  args: string[],
  with_: Policy = policy(),
  install: Installer = planted(),
) {
  const lines: string[] = [];
  const code = await main(args, { root, policy: with_, install, print: (l) => lines.push(l) });
  return { code, output: lines.join("\n") };
}

export const sectionOf = (root: string) =>
  readSection(readFileSync(join(root, "NOTICE.md"), "utf8"));

export const bun = (cwd: string, args: string[]) => {
  const proc = Bun.spawnSync([process.execPath, ...args], {
    cwd,
    env: { ...gitEnv(), NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`bun ${args.join(" ")}: ${proc.stderr.toString()}${proc.stdout.toString()}`);
  }
};

export const git = (cwd: string, ...args: string[]): string => {
  const identity = ["user.name=fixture", "user.email=fixture@example.invalid"];
  const config = [...identity, "commit.gpgsign=false"].flatMap((pair) => ["-c", pair]);
  const proc = Bun.spawnSync(["git", ...config, ...args], {
    cwd,
    env: gitEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
  return proc.stdout.toString().trim();
};

export function gitSource(root: string, licences: readonly string[]) {
  const repo = join(
    root,
    "sources",
    "a-git-source-at-a-path-long-enough-for-bun-to-cut-its-store-name",
  );
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  const commits = licences.map((licence) => {
    const manifest = { name: "fixture-git", version: "1.0.0", license: licence };
    writeFileSync(join(repo, "package.json"), JSON.stringify(manifest));
    git(repo, "add", ".");
    git(repo, "commit", "-q", "--allow-empty", "-m", licence);
    return git(repo, "rev-parse", "HEAD");
  });
  return { repo, commits };
}
