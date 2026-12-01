// licenses gate tests (ADR 0001 D4): `--check` on the real tree's all-platform install, the pure
// core, and planted controls built at runtime in temporary trees — a fake bun.lock, Bun's
// isolated store or the hoisted layout, a NOTICE.md with its §2.1 table and §2.2 markers, real
// Bun installs of git (one source at two commits included), tarball and in-repo sources, and a
// local registry serving a tarball.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ALLOWED,
  BEGIN_MARKER,
  type Candidate,
  COUNTED_ONLY,
  checkExceptions,
  checkVendored,
  declaredLicence,
  END_MARKER,
  EXCEPTIONS,
  type Fetcher,
  fetchManifest,
  type InstalledTree,
  type Installer,
  inRepoSourcePath,
  installAllPlatforms,
  isBundled,
  isOwnStub,
  isPatched,
  isPlatformSpecific,
  isWorkspace,
  judgeLicence,
  keySegments,
  type LockEntry,
  localSpecPath,
  localTree,
  main,
  type PackageReport,
  POLICY,
  type Policy,
  parseJsonc,
  parseLockfile,
  parseSpdx,
  REPO_ROOT,
  readSection,
  redactUrls,
  refusedMarker,
  renderSection,
  shippedKeys,
  stageInstall,
  tarballCacheDir,
  tarballManifest,
  tarballUrl,
  tarManifest,
} from "./licenses";
import { gitEnv } from "./never-name";

const trees: string[] = [];
afterAll(() => {
  for (const root of trees) rmSync(root, { recursive: true, force: true });
});

const tempDir = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  trees.push(root);
  return root;
};

const putIn = (root: string) => (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const policy = (over: Partial<Policy> = {}): Policy => ({
  fontPackages: [],
  exceptions: [],
  vendored: [],
  ...over,
});

type Json = Record<string, unknown>;
type Pkg = {
  name: string;
  version?: string;
  license?: unknown; // the field is left out when undefined
  dep?: "prod" | "dev" | "none"; // how apps/web reaches it; "none": only through another package
  os?: string; // an os-restricted binary, an optional dependency of apps/web
  spec?: string; // the lock's version when it is a source, e.g. file:./tooling/stubs/x
  resolved?: string; // a git source's commit, the lock tuple's field after its metadata
  manifestName?: string; // the installed package.json's name, when it differs
  meta?: Json; // more lock metadata (dependencies, peerDependencies, optionalPeers)
  installed?: boolean;
  layout?: "store" | "hoisted";
  lockKey?: string;
};
type Tree = { packages: Pkg[]; patched?: string[]; noticeRows?: string[]; dirs?: string[] };

const versionOf = (pkg: Pkg) => pkg.version ?? "1.0.0";
const withTrailingCommas = (json: string) => json.replace(/([^,{[\s])(?=\n\s*[}\]])/g, "$1,");
const installedDir = (pkg: Pkg) => {
  const local = pkg.spec?.startsWith("file:") ? pkg.spec.slice("file:".length) : undefined;
  if (local !== undefined) return local.replace(/^\.\//, "");
  return pkg.layout === "hoisted"
    ? `node_modules/${pkg.name}`
    : `node_modules/.bun/${pkg.name.replace("/", "+")}@${versionOf(pkg)}/node_modules/${pkg.name}`;
};

function makeTree(tree: Tree): string {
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
}

// The fixture tree stands in for the all-platform install: authoritative, so a platform binary
// it lacks fails; `fetched` / `unfetched` plant what reading a lock-pinned tarball returned.
const planted =
  (over: Partial<InstalledTree> = {}): Installer =>
  async (root) => ({ ...localTree(root), authoritative: true, ...over });

async function run(
  root: string,
  args: string[],
  with_: Policy = policy(),
  install: Installer = planted(),
) {
  const lines: string[] = [];
  const code = await main(args, { root, policy: with_, install, print: (l) => lines.push(l) });
  return { code, output: lines.join("\n") };
}

// Render §2.2 first, so a red `--check` names the planted package and not a stale section.
async function check(tree: Tree, with_: Policy = policy(), install: Installer = planted()) {
  const root = makeTree(tree);
  await run(root, ["--write"], with_, install);
  return { root, ...(await run(root, ["--check"], with_, install)) };
}

const sectionOf = (root: string) => readSection(readFileSync(join(root, "NOTICE.md"), "utf8"));

const base: Pkg[] = [
  { name: "fixture-mit", license: "MIT" },
  { name: "fixture-tool", license: "ISC", dep: "dev" },
];

// The fixtures' git, and the git `bun install` runs for a git source, never act on the caller's
// repository: a hook's GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE or GIT_COMMON_DIR is dropped.
const bun = (cwd: string, args: string[]) => {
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

const git = (cwd: string, ...args: string[]): string => {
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

// A git repository at a path long enough for Bun to cut its store name: one commit of
// `fixture-git@1.0.0` per licence, oldest first; returns the repository and each commit.
function gitSource(root: string, licences: readonly string[]) {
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

describe("the real tree", () => {
  const lock = parseLockfile(readFileSync(join(REPO_ROOT, "bun.lock"), "utf8"));
  const entries = [...lock.entries.values()];

  // Cold, the all-platform install downloads every platform's binaries once; warm it takes
  // well under a second, plus the few lock-pinned tarballs no Bun platform installs.
  test("`bun tooling/licenses.ts --check` is clean, judging every bun.lock entry on an all-platform install", () => {
    expect(entries.some((entry) => isPlatformSpecific(entry.meta))).toBe(true);
    // Sumdoor's own packages (workspaces, the sharp stub under tooling/stubs/) are not judged.
    expect(entries.some(isOwnStub)).toBe(true);
    const ids = new Set(
      entries
        .filter((entry) => !isWorkspace(entry) && !isOwnStub(entry))
        .map((e) => `${e.name}@${e.version}`),
    );
    const id = (entry: LockEntry) => `${entry.name}@${entry.version}`;
    const installsOnNoPlatform = (entry: LockEntry) =>
      entry.meta.os === "none" || entry.meta.cpu === "none";
    const unbundled = new Set(entries.filter((entry) => !isBundled(entry.meta)).map(id));
    const fromTarballs = new Set(
      entries
        .filter(
          (entry) =>
            installsOnNoPlatform(entry) || (isBundled(entry.meta) && !unbundled.has(id(entry))),
        )
        .map(id),
    );
    expect(fromTarballs.size).toBeGreaterThan(0);
    const proc = Bun.spawnSync(
      [process.execPath, join(REPO_ROOT, "tooling/licenses.ts"), "--check"],
      { cwd: REPO_ROOT },
    );
    const output = `${proc.stdout.toString()}${proc.stderr.toString()}`;
    expect(output).toContain(
      `licenses: clean — ${ids.size} packages judged on an all-platform install (${fromTarballs.size} from lock-pinned tarballs)`,
    );
    expect(proc.exitCode).toBe(0);
  }, 300_000);

  // The lock-pinned tarballs no Bun platform installs are read once, then from
  // node_modules/.cache/sumdoor-licenses: the second install below makes no request at all.
  test("a second all-platform install, its tarball cache warm, makes no request", async () => {
    let requests = 0;
    const fetcher: Fetcher = (url, init) => {
      requests++;
      return fetch(url, init);
    };
    const first = await installAllPlatforms(REPO_ROOT, { fetcher });
    first.dispose();
    expect(first.unfetched).toEqual(new Map());
    expect(first.fetched.size).toBeGreaterThan(0);
    requests = 0;
    const second = await installAllPlatforms(REPO_ROOT, { fetcher });
    second.dispose();
    expect(requests).toBe(0);
    expect(second.fetched).toEqual(first.fetched);
    const cacheDir = tarballCacheDir(REPO_ROOT);
    for (const file of readdirSync(cacheDir)) {
      const cached = JSON.parse(readFileSync(join(cacheDir, file), "utf8"));
      for (const key of Object.keys(cached)) {
        expect(["integrity", "name", "version", "license", "licenses"]).toContain(key);
      }
    }
  }, 300_000);

  test("the all-platform install stages bun.lock, every workspace manifest and the in-repo sources", () => {
    const staged = stageInstall(REPO_ROOT, tempDir("sumdoor-licences-stage-"));
    expect(staged).toContain("bun.lock");
    expect(staged).toContain("package.json");
    for (const path of lock.workspaces.keys()) {
      if (path !== "") expect(staged).toContain(`${path}/package.json`);
    }
    for (const entry of entries) {
      const source = inRepoSourcePath(entry);
      if (source !== null) expect(staged).toContain(source);
    }
  });

  test("the geist row covers only the version in bun.lock, so another version with a free-text licence needs a new row", () => {
    const geist = entries.find((entry) => entry.name === "geist");
    const declared = "SIL OPEN FONT LICENSE";
    const judge = (version: string, text: string) =>
      judgeLicence({ name: "geist", version, declared: text, patched: false }, POLICY);
    expect(judge(geist?.version ?? "", declared)).toMatchObject({
      ok: true,
      licence: "OFL-1.1",
      basis: "exception",
    });
    expect(judge("99.0.0", "Proprietary. All rights reserved.")).toMatchObject({
      ok: false,
      basis: "unlisted",
      reason: "not an SPDX expression: needs an EXCEPTIONS row",
    });
  });

  test("every EXCEPTIONS row carries a licence and a reason, and none names a refused licence", () => {
    for (const row of EXCEPTIONS) {
      expect(row.package.trim()).not.toBe("");
      expect(row.licence.trim()).not.toBe("");
      expect(row.reason.trim().length).toBeGreaterThan(20);
      expect(refusedMarker(row.licence)).toBeNull();
    }
  });
});

describe("SPDX expressions", () => {
  test("WITH binds tightest, then AND, then OR", () => {
    expect(parseSpdx("MIT OR ISC AND Apache-2.0 WITH LLVM-exception")).toEqual({
      kind: "or",
      left: { kind: "licence", id: "MIT", exception: null },
      right: {
        kind: "and",
        left: { kind: "licence", id: "ISC", exception: null },
        right: { kind: "licence", id: "Apache-2.0", exception: "LLVM-exception" },
      },
    });
    expect(parseSpdx("(MIT OR ISC) AND 0BSD")?.kind).toBe("and");
  });

  test.each([
    "",
    "SEE LICENSE IN LICENSE.md",
    "MIT/Apache-2.0",
    "(MIT",
    "MIT)",
    "MIT OR",
    "AND MIT",
    "MIT WITH (X)",
  ])("%p is not an SPDX expression", (text) => {
    expect(parseSpdx(text)).toBeNull();
  });

  const judge = (declared: string | null, over: Partial<Candidate> = {}, with_ = policy()) =>
    judgeLicence({ name: "fixture", version: "1.0.0", declared, patched: false, ...over }, with_);

  test.each([
    ["mit", true, "allowlist"],
    ["(MIT OR Apache-2.0) AND BSD-3-Clause", true, "allowlist"],
    ["(MIT OR GPL-3.0-only)", true, "allowlist"],
    ["Apache-2.0 WITH LLVM-exception", true, "allowlist"],
    ["Apache-2.0+", true, "allowlist"],
    ["Apache-2.0-or-later", true, "allowlist"],
    ["Zlib", false, "unlisted"],
    ["GPL-3.0-only", false, "refused"],
    ["(MIT AND GPL-3.0-only)", false, "refused"],
    ["GPL-2.0-only WITH Classpath-exception-2.0", false, "refused"],
    ["LGPL-2.1-or-later", false, "refused"],
    ["AGPL-3.0-only", false, "refused"],
    ["SSPL-1.0", false, "refused"],
    ["BUSL-1.1", false, "refused"],
    ["CC-BY-NC-4.0", false, "refused"],
    ["Elastic-2.0", false, "refused"],
    ["MIT WITH Commons-Clause", false, "refused"],
    ["Apache-2.0 with Commons Clause", false, "refused"],
    ["CC-BY-4.0", false, "unlisted"],
    ["UNLICENSED", false, "unlisted"],
    ["SEE LICENSE IN LICENSE.md", false, "unlisted"],
    [null, false, "unlisted"],
  ] as const)("%p → ok %p (%p)", (declared, ok, basis) => {
    const verdict = judge(declared);
    expect(verdict.ok).toBe(ok);
    expect(verdict.basis).toBe(basis);
  });

  // ADR 0001 D4: the GPL family, SSPL and source-available terms are refused however they are
  // written — spelled out in words, or as SPDX ids that name no GPL — and an EXCEPTIONS row
  // naming one never rescues it.
  const row = (licence: string) =>
    policy({ exceptions: [{ package: "fixture", licence, reason: "planted for the test" }] });
  const spelled = [
    "GNU General Public License v3.0",
    "GNU Lesser General Public License v2.1",
    "GNU Affero General Public License v3",
    "Server Side Public License",
    "Business Source License 1.1",
    "Elastic License 2.0",
    "Redis Source Available License 2.0",
    "RSALv2",
    "RSAL-2.0",
    "FSL-1.1-MIT",
    "FSL-1.1-ALv2",
    "Functional Source License",
    "PolyForm-Small-Business-1.0.0",
    "PolyForm-Shield-1.0.0",
    "ELv2",
    "Sustainable Use License",
    "Non Commercial use only",
  ];
  test.each(spelled)("%p is refused, and an EXCEPTIONS row naming it never covers it", (text) => {
    expect(refusedMarker(text)).not.toBeNull();
    expect(judge(text, {}, row(text))).toMatchObject({ ok: false, basis: "refused" });
    expect(judge(null, {}, row(text))).toMatchObject({ ok: false, basis: "refused" });
    expect(judge("SEE LICENSE IN LICENSE", {}, row(text)).basis).toBe("refused");
    const problems = checkExceptions(row(text), [
      {
        name: "fixture",
        version: "1.0.0",
        declared: text,
        patched: false,
        shipped: false,
        platform: false,
        source: "installed",
        verdict: null,
      },
    ]);
    expect(problems.join("\n")).toContain("an exception never covers it");
  });

  test.each([
    "CC0 1.0 Universal",
    "Universal Permissive License v1.0",
    "UPL-1.0",
    "Mozilla Public License 2.0",
    "Eclipse Public License 2.0",
    "Python Software Foundation License",
    "BlueOak-1.0.0",
    ...["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "CC0-1.0", "Unlicense"],
  ])("negative control: %p is not refused", (text) => {
    expect(refusedMarker(text)).toBeNull();
  });

  test("OFL-1.1 passes for a FONT_PACKAGES name only, and no exception rescues it elsewhere", () => {
    expect(judge("OFL-1.1", { name: "fixture-font" }).basis).toBe("refused");
    expect(
      judge("OFL-1.1", { name: "fixture-font" }, policy({ fontPackages: ["fixture-font"] })).ok,
    ).toBe(true);
    const excepted = policy({
      exceptions: [{ package: "fixture-font", licence: "OFL-1.1", reason: "planted" }],
    });
    expect(judge("OFL-1.1", { name: "fixture-font" }, excepted).ok).toBe(false);
  });

  test("OFL-1.1's RFN and no-RFN forms follow OFL-1.1: a FONT_PACKAGES name only", () => {
    for (const id of ["OFL-1.1-RFN", "OFL-1.1-no-RFN"]) {
      expect(judge(id, { name: "fixture-font" }).basis).toBe("refused");
      const font = policy({ fontPackages: ["fixture-font"] });
      expect(judge(id, { name: "fixture-font" }, font).ok).toBe(true);
    }
  });

  // ADR 0001 D4's allowlist, spelled here rather than read from the tool, so removing or adding
  // an id there reds.
  const ADR_ALLOWED = [
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "0BSD",
    "CC0-1.0",
    "Unlicense",
  ];

  test("the allowlist is exactly ADR 0001 D4's eight ids", () => {
    expect([...ALLOWED]).toEqual(ADR_ALLOWED);
  });

  test.each(ADR_ALLOWED)("%p passes on the allowlist alone", (id) => {
    expect(judge(id)).toMatchObject({ ok: true, basis: "allowlist" });
  });

  test("MPL-2.0 passes unmodified and fails once patched or vendored, unless the expression offers another way", () => {
    expect(judge("MPL-2.0").ok).toBe(true);
    expect(judge("MPL-2.0", { patched: true }).basis).toBe("refused");
    expect(judge("MPL-2.0", { vendored: true }).basis).toBe("refused");
    expect(judge("(MPL-2.0 OR MIT)", { patched: true }).ok).toBe(true);
  });

  test("an EXCEPTIONS row covers only the licence it names, never a refused one", () => {
    expect(judge("CC-BY-4.0", {}, row("CC-BY-4.0"))).toMatchObject({
      ok: true,
      basis: "exception",
    });
    expect(judge(null, {}, row("MIT"))).toMatchObject({ ok: true, basis: "exception" });
    expect(judge("SEE LICENSE IN LICENSE", {}, row("BlueOak-1.0.0")).ok).toBe(true);
    expect(judge("CC-BY-SA-4.0", {}, row("CC-BY-4.0")).ok).toBe(false);
    expect(judge("LGPL-3.0-or-later", {}, row("LGPL-3.0-or-later")).basis).toBe("refused");
    expect(judge(null, {}, row("LGPL-3.0-only")).basis).toBe("refused");
    const pinned = policy({
      exceptions: [{ package: "fixture@2.0.0", licence: "CC-BY-4.0", reason: "pinned" }],
    });
    expect(judge("CC-BY-4.0", {}, pinned).ok).toBe(false);
    expect(judge("CC-BY-4.0", { version: "2.0.0" }, pinned).ok).toBe(true);
  });

  test("package.json `license`, the old { type } object and the legacy `licenses` array", () => {
    expect(declaredLicence({ license: " MIT " })).toBe("MIT");
    expect(declaredLicence({ license: { type: "ISC" } })).toBe("ISC");
    expect(declaredLicence({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] })).toBe(
      "(MIT OR Apache-2.0)",
    );
    expect(declaredLicence({ licenses: [{ type: "BSD-3-Clause" }] })).toBe("BSD-3-Clause");
    expect(declaredLicence({ licenses: { type: "MIT" } })).toBe("MIT");
    expect(declaredLicence({ license: "" })).toBeNull();
    expect(declaredLicence({})).toBeNull();
  });
});

describe("EXCEPTIONS rows", () => {
  const report = (name: string, declared: string | null): PackageReport => ({
    name,
    version: "1.0.0",
    declared,
    patched: false,
    shipped: false,
    platform: false,
    source: "installed",
    verdict: null,
  });
  const packages = [report("fixture-data", "CC-BY-4.0"), report("fixture-mit", "MIT")];

  test("a needed row with a reason is accepted", () => {
    const rows = [{ package: "fixture-data", licence: "CC-BY-4.0", reason: "planted data" }];
    expect(checkExceptions(policy({ exceptions: rows }), packages)).toEqual([]);
  });

  test("a refused licence, a missing reason, an unknown package and an unneeded row each fail", () => {
    const problems = checkExceptions(
      policy({
        exceptions: [
          { package: "fixture-data", licence: "LGPL-3.0-only", reason: "planted" },
          { package: "fixture-mit", licence: "MIT", reason: "" },
          { package: "fixture-gone", licence: "MIT", reason: "planted" },
        ],
      }),
      packages,
    );
    expect(problems.join("\n")).toContain("an exception never covers it");
    expect(problems.join("\n")).toContain("package, licence and reason are all required");
    expect(problems.join("\n")).toContain("matches no package in bun.lock");
    expect(problems.join("\n")).toContain("not needed");
  });

  test("a row missing its package or its licence, and a package listed twice, each fail", () => {
    const problems = checkExceptions(
      policy({
        exceptions: [
          { package: "", licence: "CC-BY-4.0", reason: "planted" },
          { package: "fixture-data", licence: "", reason: "planted" },
          { package: "fixture-data", licence: "CC-BY-4.0", reason: "planted" },
        ],
      }),
      packages,
    );
    expect(problems).toContain(
      "EXCEPTIONS (no package): package, licence and reason are all required",
    );
    expect(problems).toContain(
      "EXCEPTIONS fixture-data: package, licence and reason are all required",
    );
    expect(problems).toContain("EXCEPTIONS fixture-data: listed twice");
  });
});

describe("VENDORED rows (NOTICE.md §2.1)", () => {
  const notice = (row: string) =>
    [
      "### 2.1 Dependencies whose licence asks for a notice",
      "",
      "| Component | Licence | Used for | Notice to keep | Confirmed at |",
      "|---|---|---|---|---|",
      row,
      "",
      "### 2.2 Dependency licences (generated)",
    ].join("\n");
  const good =
    "| fixture components (vendored into `packages/ui/src/fixture/`) | MIT | planted | the notice | B06/S1 |";
  const vendored = (over: Partial<Policy["vendored"][number]> = {}) =>
    policy({
      vendored: [
        {
          path: "packages/ui/src/fixture/",
          component: "fixture components",
          licence: "MIT",
          ...over,
        },
      ],
    });
  const exists = () => true;
  const unlisted =
    "VENDORED packages/ui/src/fixture/: no NOTICE.md §2.1 row names fixture components, its path and MIT";

  test("a §2.1 row naming the component, its path and its licence passes, also with a note after the licence", () => {
    expect(checkVendored(vendored(), notice(good), exists)).toEqual([]);
    const noted = good.replace("| MIT |", "| MIT (confirmed from the registry) |");
    expect(checkVendored(vendored(), notice(noted), exists)).toEqual([]);
  });

  test.each([
    ["another path", good.replace("src/fixture/", "src/other/")],
    ["another licence", good.replace("| MIT |", "| ISC |")],
    [
      "a refused licence that holds the letters mit",
      good.replace("| MIT |", "| Apache-2.0, permitted |"),
    ],
    ["MIT only after another licence", good.replace("| MIT |", "| GPL-3.0 (not MIT) |")],
    ["another component", good.replace("fixture components", "other parts")],
  ])("a §2.1 row naming %s fails", (_, row) => {
    expect(checkVendored(vendored(), notice(row), exists)).toEqual([unlisted]);
  });

  test("a vendored path that does not exist fails", () => {
    expect(checkVendored(vendored(), notice(good), () => false)).toEqual([
      "VENDORED packages/ui/src/fixture/: the path does not exist",
    ]);
  });

  test.each([["path"], ["component"], ["licence"]])("a row without its %s fails", (field) => {
    const problems = checkVendored(vendored({ [field]: "" }), notice(good), exists);
    expect(problems.some((p) => p.endsWith("path, component and licence are all required"))).toBe(
      true,
    );
  });
});

describe("bun.lock", () => {
  test("comments and trailing commas are read; strings keep their slashes and commas", () => {
    const text = '{\n  // c\n  "a": "x // y",\n  "b": [1, 2, /* z */],\n  "c": ",}",\n}\n';
    expect(parseJsonc(text)).toEqual({ a: "x // y", b: [1, 2], c: ",}" });
  });

  test("a lock key splits into install-path segments, scoped names kept whole", () => {
    expect(keySegments("a/@s/b/c")).toEqual(["a", "@s/b", "c"]);
  });

  test("shipped keys follow production edges with nested resolution, through Sumdoor packages", () => {
    const lock = parseLockfile(`{
      "lockfileVersion": 1,
      "workspaces": {
        "": { "name": "sumdoor", "devDependencies": { "tool": "1" } },
        "apps/web": { "name": "@sumdoor/web", "dependencies": { "@sumdoor/ui": "workspace:*", "a": "1" }, "devDependencies": { "tool": "1" } },
        "packages/ui": { "name": "@sumdoor/ui", "dependencies": { "b": "1" } },
      },
      "packages": {
        "@sumdoor/ui": ["@sumdoor/ui@workspace:packages/ui"],
        "@sumdoor/web": ["@sumdoor/web@workspace:apps/web"],
        "a": ["a@1.0.0", "", { "dependencies": { "c": "2" }, "optionalDependencies": { "bin": "1" } }, "sha"],
        "a/c": ["c@2.0.0", "", {}, "sha"],
        "b": ["b@1.0.0", "", { "peerDependencies": { "absent": "1" } }, "sha"],
        "bin": ["bin@1.0.0", "", { "os": "darwin" }, "sha"],
        "c": ["c@1.0.0", "", {}, "sha"],
        "tool": ["tool@1.0.0", "", { "dependencies": { "c": "1" } }, "sha"],
      },
    }`);
    const shipped = shippedKeys(lock);
    expect([...shipped.keys].sort()).toEqual(["a", "a/c", "b", "bin"]);
    expect(shipped.unresolved).toEqual([]);
  });

  test("only apps/* workspaces root the walk, and a production edge that resolves to nothing is reported", () => {
    const lock = parseLockfile(`{
      "workspaces": {
        "": { "name": "sumdoor", "dependencies": { "root-dep": "1" } },
        "apps/web": { "name": "@sumdoor/web", "dependencies": { "a": "1", "missing": "1" } },
        "packages/x": { "name": "@sumdoor/x", "dependencies": { "p": "1" } },
        "tooling": { "name": "@sumdoor/tooling", "dependencies": { "t": "1" } },
      },
      "packages": {
        "@sumdoor/tooling": ["@sumdoor/tooling@workspace:tooling"],
        "@sumdoor/web": ["@sumdoor/web@workspace:apps/web"],
        "@sumdoor/x": ["@sumdoor/x@workspace:packages/x"],
        "a": ["a@1.0.0", "", {}, "sha"],
        "p": ["p@1.0.0", "", {}, "sha"],
        "root-dep": ["root-dep@1.0.0", "", {}, "sha"],
        "t": ["t@1.0.0", "", {}, "sha"],
      },
    }`);
    const shipped = shippedKeys(lock);
    expect([...shipped.keys]).toEqual(["a"]);
    expect(shipped.unresolved).toEqual(["apps/web → missing"]);
  });

  // ADR 0001 D3: §2.2 counts shipped packages under these seven and names every other one.
  test("§2.2 counts MIT, ISC, BSD-2/3, 0BSD, CC0 and Unlicense and names every other licence", () => {
    const counted = ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "CC0-1.0", "Unlicense"];
    expect([...COUNTED_ONLY]).toEqual(counted);
    const rows = [...counted, "Apache-2.0"].map((licence, i) => ({
      name: `pkg-${i}`,
      version: "1",
      licence,
      platform: false,
    }));
    const section = renderSection(rows);
    for (const licence of counted) expect(section).toContain(`| ${licence} | 1 |`);
    expect(section.match(/^\| `[^`]+` \|/gm)).toEqual(["| `pkg-7` |"]);
  });

  test("a lock tuple's registry, integrity and resolution are read where it carries them", () => {
    const lock = parseLockfile(`{
      "workspaces": { "": {} },
      "packages": {
        "a": ["a@1.0.0", "", { "os": "none" }, "sha512-AAAA"],
        "g": ["g@git+file:///x#0123", {}, "0123"],
        "h": ["h@github:o/r#0123", {}, "o-r-0123", "sha512-BBBB"],
        "s": ["s@file:./tooling/stubs/s", {}],
      },
    }`);
    expect(lock.entries.get("a")).toMatchObject({
      registry: "",
      integrity: "sha512-AAAA",
      resolution: null,
    });
    expect(lock.entries.get("g")).toMatchObject({
      registry: "",
      integrity: null,
      resolution: "0123",
    });
    expect(lock.entries.get("h")).toMatchObject({
      integrity: "sha512-BBBB",
      resolution: "o-r-0123",
    });
    expect(lock.entries.get("s")).toMatchObject({ integrity: null, resolution: null });
  });

  test("an in-repo file:/link: entry is source in the tree; a tarball or a path outside is not", () => {
    const entry = (version: string): LockEntry => ({
      key: "x",
      name: "x",
      version,
      meta: {},
      registry: "",
      integrity: null,
      resolution: null,
    });
    expect(inRepoSourcePath(entry("file:./tooling/stubs/sharp"))).toBe("tooling/stubs/sharp");
    expect(inRepoSourcePath(entry("link:packages/x"))).toBe("packages/x");
    expect(inRepoSourcePath(entry("file:../outside"))).toBeNull();
    expect(inRepoSourcePath(entry("file:/abs/x"))).toBeNull();
    expect(inRepoSourcePath(entry("file:vendor/x-1.0.0.tgz"))).toBeNull();
    expect(inRepoSourcePath(entry("file:node_modules/x"))).toBeNull();
    expect(inRepoSourcePath(entry("1.0.0"))).toBeNull();
  });

  // B01 open question 5: matched by resolution, never by name.
  test("Sumdoor's own stub is a file: source under tooling/stubs/, whatever its name", () => {
    const entry = (name: string, version: string): LockEntry => ({
      key: name,
      name,
      version,
      meta: {},
      registry: "",
      integrity: null,
      resolution: null,
    });
    expect(isOwnStub(entry("sharp", "file:./tooling/stubs/sharp"))).toBe(true);
    expect(isOwnStub(entry("x", "file:tooling/stubs/x"))).toBe(true);
    expect(isOwnStub(entry("sharp", "0.34.4"))).toBe(false);
    expect(isOwnStub(entry("sharp", "file:./vendor/sharp"))).toBe(false);
    expect(isOwnStub(entry("x", "file:./tooling/stubs"))).toBe(false);
    expect(isOwnStub(entry("x", "file:./tooling/stubsx/x"))).toBe(false);
    expect(isOwnStub(entry("x", "file:./tooling/stubs/../../vendor/x"))).toBe(false);
    expect(isOwnStub(entry("x", "file:./tooling/stubs/x-1.0.0.tgz"))).toBe(false);
    expect(isOwnStub(entry("x", "link:tooling/stubs/x"))).toBe(false);
    expect(isOwnStub(entry("x", "workspace:tooling/stubs/x"))).toBe(false);
  });

  test("a dependency spec's local source: file:, link:, a path or a tarball, never a registry or git spec", () => {
    expect(localSpecPath("file:../../vendor/x")).toBe("../../vendor/x");
    expect(localSpecPath("link:x")).toBe("x");
    expect(localSpecPath("./x")).toBe("./x");
    expect(localSpecPath("../x-1.0.0.tgz")).toBe("../x-1.0.0.tgz");
    expect(localSpecPath("x-1.0.0.tgz")).toBe("x-1.0.0.tgz");
    for (const spec of ["^1.2.3", "workspace:*", "catalog:", "npm:x@1", "github:o/r", "o/r"]) {
      expect(localSpecPath(spec)).toBeNull();
    }
    expect(localSpecPath("git+file:///x")).toBeNull();
    expect(localSpecPath("https://example.invalid/x-1.0.0.tgz")).toBeNull();
  });

  test("§2.2 is sorted, deterministic and counts a platform binary in a line of its own", () => {
    const rows = [
      { name: "z", version: "1", licence: "MIT", platform: false },
      { name: "y", version: "1", licence: "CC-BY-4.0", platform: false },
      { name: "x", version: "1", licence: "Apache-2.0", platform: false },
      { name: "w", version: "1", licence: "MIT", platform: false },
      { name: "bin-a", version: "1", licence: "unknown", platform: true },
    ];
    const once = renderSection(rows);
    expect(renderSection([...rows].reverse())).toBe(once);
    expect(once).toContain("| MIT | 2 |\n| Apache-2.0 | 1 |\n| CC-BY-4.0 | 1 |");
    expect(once).toContain("| `x` | Apache-2.0 |\n| `y` | CC-BY-4.0 |");
    expect(once).not.toContain("`z`");
    expect(once).toContain("Not counted: 1 platform-specific binary package ");
    expect(once).toContain("the check judges every one of them");
  });
});

describe("planted controls", () => {
  test("positive control: a clean tree renders §2.2 and checks clean", async () => {
    const { root, code, output } = await check({ packages: base });
    expect(output).toContain("licenses: clean");
    expect(code).toBe(0);
    const section = sectionOf(root) ?? "";
    expect(section).toContain("the 1 package reachable");
    expect(section).toContain("| MIT | 1 |");
    expect(section).not.toContain("| ISC |");
  });

  test.each(["GPL-3.0-only", "GPL-3.0"])("a package declaring %s fails", async (license) => {
    const { code, output } = await check({
      packages: [...base, { name: "fixture-gpl", license }],
    });
    expect(output).toContain(
      `FAIL fixture-gpl@1.0.0: ${license} — ${license} (GPL family): never excepted`,
    );
    expect(output).not.toContain("stale");
    expect(code).toBe(1);
  });

  test("a dev-only package declaring GPL-3.0-only fails too: every resolved package is judged", async () => {
    const { code, output } = await check({
      packages: [...base, { name: "fixture-gpl-tool", license: "GPL-3.0-only", dep: "dev" }],
    });
    expect(output).toContain("FAIL fixture-gpl-tool@1.0.0");
    expect(code).toBe(1);
  });

  test("a package declaring a GPL licence spelled out in words fails", async () => {
    const { code, output } = await check({
      packages: [...base, { name: "fixture-words", license: "GNU General Public License v3.0" }],
    });
    expect(output).toContain("FAIL fixture-words@1.0.0");
    expect(output).toContain("GPL family");
    expect(code).toBe(1);
  });

  test("(MIT AND GPL-3.0-only) fails", async () => {
    const { code, output } = await check({
      packages: [...base, { name: "fixture-and", license: "(MIT AND GPL-3.0-only)" }],
    });
    expect(output).toContain("FAIL fixture-and@1.0.0");
    expect(code).toBe(1);
  });

  test("(MIT OR GPL-3.0-only) passes", async () => {
    const { code, output } = await check({
      packages: [...base, { name: "fixture-or", license: "(MIT OR GPL-3.0-only)" }],
    });
    expect(output).toContain("licenses: clean");
    expect(code).toBe(0);
  });

  test("a missing license fails without an EXCEPTIONS row and passes with one", async () => {
    const tree = { packages: [...base, { name: "fixture-bare" }] };
    const bare = await check(tree);
    expect(bare.output).toContain(
      "FAIL fixture-bare@1.0.0: none declared — no licence: needs an EXCEPTIONS row",
    );
    expect(bare.code).toBe(1);
    const rows = [{ package: "fixture-bare", licence: "MIT", reason: "LICENSE file read by hand" }];
    expect((await check(tree, policy({ exceptions: rows }))).code).toBe(0);
  });

  test("OFL-1.1 on a non-font package fails; the same package in FONT_PACKAGES passes", async () => {
    const tree = { packages: [...base, { name: "fixture-ofl", license: "OFL-1.1" }] };
    const plain = await check(tree);
    expect(plain.output).toContain("OFL-1.1 outside FONT_PACKAGES");
    expect(plain.code).toBe(1);
    expect((await check(tree, policy({ fontPackages: ["fixture-ofl"] }))).code).toBe(0);
  });

  test("a patched MPL-2.0 package fails; unpatched it passes", async () => {
    const packages = [...base, { name: "fixture-mpl", license: "MPL-2.0" }];
    const patched = await check({ packages, patched: ["fixture-mpl@1.0.0"] });
    expect(patched.output).toContain("MPL-2.0 patched through patchedDependencies");
    expect(patched.code).toBe(1);
    expect((await check({ packages })).code).toBe(0);
  });

  test("a patch bun.lock alone records, or one keyed by the bare name, counts as patched", async () => {
    const root = makeTree({ packages: [...base, { name: "fixture-mpl", license: "MPL-2.0" }] });
    const lockPath = join(root, "bun.lock");
    const lock = parseJsonc(readFileSync(lockPath, "utf8"));
    if (typeof lock !== "object" || lock === null) throw new Error("bun.lock: not an object");
    const patchedDependencies = { "fixture-mpl@1.0.0": "patches/fixture-mpl@1.0.0.patch" };
    writeFileSync(lockPath, JSON.stringify({ ...lock, patchedDependencies }));
    await run(root, ["--write"]);
    const result = await run(root, ["--check"]);
    expect(result.output).toContain("MPL-2.0 patched through patchedDependencies");
    expect(result.code).toBe(1);
    expect(isPatched(["fixture-mpl"], "fixture-mpl", "1.0.0")).toBe(true);
    expect(isPatched(["fixture-mpl@2.0.0"], "fixture-mpl", "1.0.0")).toBe(false);
  });

  test("a VENDORED row without its NOTICE.md §2.1 row fails; with the row it passes", async () => {
    const vendored = (licence: string) =>
      policy({
        vendored: [{ path: "packages/ui/src/fixture/", component: "fixture components", licence }],
      });
    const dirs = ["packages/ui/src/fixture"];
    const missing = await check({ packages: base, dirs }, vendored("MIT"));
    expect(missing.output).toContain("no NOTICE.md §2.1 row names fixture components");
    expect(missing.code).toBe(1);
    const noticeRow = (licence: string) =>
      `| fixture components (vendored into \`packages/ui/src/fixture/\`) | ${licence} | planted | the notice | B06/S1 |`;
    const listed = (licence: string) => ({
      packages: base,
      dirs,
      noticeRows: [noticeRow(licence)],
    });
    expect((await check(listed("MIT"), vendored("MIT"))).code).toBe(0);
    expect((await check(listed("GPL-3.0-only"), vendored("GPL-3.0-only"))).code).toBe(1);
    // Vendored source is edited in-repo by definition, so it is never "MPL-2.0 unmodified".
    const mpl = await check(listed("MPL-2.0"), vendored("MPL-2.0"));
    expect(mpl.output).toContain("FAIL VENDORED packages/ui/src/fixture/: MPL-2.0");
    expect(mpl.output).toContain("vendored into the tree, so edited in-repo");
    expect(mpl.code).toBe(1);
  });

  test("a stale §2.2 fails once the dependency set changes, and passes again after --write", async () => {
    const pkg = { name: "fixture-mit", license: "MIT" };
    const root = makeTree({ packages: [pkg] });
    expect((await run(root, ["--write"])).code).toBe(0);
    expect((await run(root, ["--check"])).code).toBe(0);
    writeFileSync(
      join(root, installedDir(pkg), "package.json"),
      JSON.stringify({ name: pkg.name, version: "1.0.0", license: "Apache-2.0" }),
    );
    const stale = await run(root, ["--check"]);
    expect(stale.output).toContain("NOTICE.md §2.2 is stale");
    expect(stale.code).toBe(1);
    await run(root, ["--write"]);
    expect((await run(root, ["--check"])).code).toBe(0);
  });

  test("a NOTICE.md without the §2.2 markers fails", async () => {
    const root = makeTree({ packages: base });
    writeFileSync(join(root, "NOTICE.md"), "# NOTICE.md\n");
    const result = await run(root, ["--check"]);
    expect(result.output).toContain("§2.2 needs");
    expect(result.code).toBe(1);
  });

  test("an EXCEPTIONS row cannot rescue an LGPL licence", async () => {
    const rows = [{ package: "fixture-lgpl", licence: "LGPL-3.0-or-later", reason: "planted" }];
    const { code, output } = await check(
      { packages: [...base, { name: "fixture-lgpl", license: "LGPL-3.0-or-later" }] },
      policy({ exceptions: rows }),
    );
    expect(output).toContain("FAIL fixture-lgpl@1.0.0: LGPL-3.0-or-later");
    expect(output).toContain("an exception never covers it");
    expect(code).toBe(1);
  });

  test("an uninstalled package that is not platform-specific fails", async () => {
    const { code, output } = await check({
      packages: [...base, { name: "fixture-missing", license: "MIT", installed: false }],
    });
    expect(output).toContain("FAIL fixture-missing@1.0.0: not installed");
    expect(code).toBe(1);
  });

  test("the hoisted layout is read as well as Bun's isolated store", async () => {
    const hoisted = await check({
      packages: [{ name: "@fixture/hoisted", license: "BSD-2-Clause", layout: "hoisted" }],
    });
    expect(hoisted.code).toBe(0);
    expect((await run(hoisted.root, [])).output).toMatch(
      /@fixture\/hoisted\s+1\.0\.0\s+BSD-2-Clause/,
    );
    const refused = await check({
      packages: [{ name: "fixture-hoisted-gpl", license: "AGPL-3.0-only", layout: "hoisted" }],
    });
    expect(refused.code).toBe(1);
  });

  test("a source URL's credentials reach neither a FAIL line nor the table", async () => {
    const spec =
      "https://sumdoor-user:s3cret@example.invalid/fixture-url-1.0.0.tgz?_authToken=s3cret";
    const url: Pkg = { name: "fixture-url", spec, installed: false };
    const { root, code, output } = await check({ packages: [...base, url] });
    expect(output).toContain(
      "FAIL fixture-url@https://***@example.invalid/fixture-url-1.0.0.tgz?_authToken=***: not installed",
    );
    expect(code).toBe(1);
    const table = (await run(root, [])).output;
    expect(table).toMatch(/fixture-url\s+https:\/\/\*\*\*@example\.invalid\/\S+\s+unknown/);
    for (const text of [output, table]) {
      expect(text).not.toContain("s3cret");
      expect(text).not.toContain("sumdoor-user");
    }
  });

  test("an unknown flag prints the usage and exits 2", async () => {
    const root = makeTree({ packages: base });
    expect(await run(root, ["--fix"])).toEqual({
      code: 2,
      output: "usage: bun tooling/licenses.ts [--write | --check | --local]",
    });
  });
});

describe("platform packages: judged on every platform, failing closed", () => {
  const binaries = (installed: "darwin" | "linux" | "all"): Pkg[] => [
    { name: "fixture-bin-darwin", license: "MIT", os: "darwin", installed: installed !== "linux" },
    { name: "fixture-bin-linux", license: "MIT", os: "linux", installed: installed !== "darwin" },
  ];

  test("an os:win32 binary the all-platform install did not place fails, naming the package", async () => {
    const win32: Pkg = { name: "fixture-bin-win32", license: "MIT", os: "win32", installed: false };
    const { code, output } = await check({ packages: [...base, win32] });
    expect(output).toContain(
      "FAIL fixture-bin-win32@1.0.0: platform package not installed by `bun install --os='*' --cpu='*'`",
    );
    expect(output).toContain("its licence cannot be judged, so it fails");
    expect(code).toBe(1);
  });

  test("a platform binary whose lock-pinned tarball could not be read fails with the reason", async () => {
    const netbsd: Pkg = { name: "fixture-bin-netbsd", os: "none", installed: false };
    const unfetched = new Map([["fixture-bin-netbsd@1.0.0", "GET planted: HTTP 404"]]);
    const { code, output } = await check(
      { packages: [...base, netbsd] },
      policy(),
      planted({ unfetched }),
    );
    expect(output).toContain("its lock-pinned tarball could not be read (GET planted: HTTP 404)");
    expect(code).toBe(1);
  });

  test("a platform binary read from its lock-pinned tarball is judged like an installed one", async () => {
    const netbsd: Pkg = { name: "fixture-bin-netbsd", os: "none", installed: false };
    const read = (license: string) =>
      planted({
        fetched: new Map([
          ["fixture-bin-netbsd@1.0.0", { name: netbsd.name, version: "1.0.0", license }],
        ]),
      });
    const gpl = await check({ packages: [...base, netbsd] }, policy(), read("GPL-3.0-only"));
    expect(gpl.output).toContain("FAIL fixture-bin-netbsd@1.0.0: GPL-3.0-only");
    expect(gpl.code).toBe(1);
    const mit = await check({ packages: [...base, netbsd] }, policy(), read("MIT"));
    expect(mit.code).toBe(0);
    const table = (await run(mit.root, [], policy(), read("MIT"))).output;
    expect(table).toMatch(/fixture-bin-netbsd\s+1\.0\.0\s+MIT\s+yes\s+ok \(lock-pinned tarball\)/);
  });

  test("macOS and linux checkouts render the same §2.2 from the all-platform install, and both check clean", async () => {
    const all = makeTree({ packages: [...base, ...binaries("all")] });
    const install = planted({ dir: all });
    const mac = await check({ packages: [...base, ...binaries("darwin")] }, policy(), install);
    const linux = await check({ packages: [...base, ...binaries("linux")] }, policy(), install);
    expect(mac.code).toBe(0);
    expect(linux.code).toBe(0);
    expect(sectionOf(mac.root)).toBe(sectionOf(linux.root));
    expect(sectionOf(mac.root)).toContain("Not counted: 2 platform-specific binary packages");
    const table = (await run(mac.root, [], policy(), install)).output;
    expect(table).toContain("4 judged on an all-platform install (0 from lock-pinned tarballs)");
    expect(table).not.toContain("not judged");
  });

  test("--local judges this checkout's node_modules alone and says it is not authoritative", async () => {
    const root = makeTree({ packages: [...base, ...binaries("darwin")] });
    const never: Installer = async () => {
      throw new Error("--local must not run the all-platform install");
    };
    const local = await run(root, ["--local"], policy(), never);
    expect(local.output).toMatch(/fixture-bin-linux\s+1\.0\.0\s+—\s+yes\s+not judged/);
    expect(local.output).toContain(
      "--local, not authoritative: 1 platform packages not installed here",
    );
    expect(local.code).toBe(0);
    const failing = await run(root, ["--check"], policy(), never);
    expect(failing.output).toContain("licenses: --local must not run the all-platform install");
    expect(failing.code).toBe(1);
  });
});

describe("bundled packages: installed inside their parent, judged from their lock-pinned tarball", () => {
  const bundled: Pkg = {
    name: "fixture-bundled",
    lockKey: "fixture-wasm/fixture-bundled",
    dep: "none",
    meta: { bundled: true },
    installed: false,
  };
  const read = (license: string) =>
    planted({
      fetched: new Map([
        ["fixture-bundled@1.0.0", { name: bundled.name, version: "1.0.0", license }],
      ]),
    });

  test("a bundled package read from its lock-pinned tarball is judged: GPL fails, MIT passes", async () => {
    const gpl = await check({ packages: [...base, bundled] }, policy(), read("GPL-3.0-only"));
    expect(gpl.output).toContain("FAIL fixture-bundled@1.0.0: GPL-3.0-only");
    expect(gpl.code).toBe(1);
    const mit = await check({ packages: [...base, bundled] }, policy(), read("MIT"));
    expect(mit.code).toBe(0);
    const table = (await run(mit.root, [], policy(), read("MIT"))).output;
    expect(table).toMatch(/fixture-bundled\s+1\.0\.0\s+MIT\s+ok \(lock-pinned tarball\)/);
  });

  test("a bundled package whose lock-pinned tarball could not be read fails with the reason", async () => {
    const unfetched = new Map([["fixture-bundled@1.0.0", "GET planted: HTTP 404"]]);
    const { code, output } = await check(
      { packages: [...base, bundled] },
      policy(),
      planted({ unfetched }),
    );
    expect(output).toContain(
      "FAIL fixture-bundled@1.0.0: bundled package not placed by `bun install --os='*' --cpu='*'` and its lock-pinned tarball could not be read (GET planted: HTTP 404): its licence cannot be judged, so it fails",
    );
    expect(code).toBe(1);
  });

  test("--local lists a bundled package that its parent keeps as not judged", async () => {
    const local = await run(makeTree({ packages: [...base, bundled] }), ["--local"]);
    expect(local.output).toMatch(/fixture-bundled\s+1\.0\.0\s+—\s+not judged/);
    expect(local.code).toBe(0);
  });
});

describe("the shipped walk (NOTICE.md §2.2)", () => {
  // A framework whose optional peer an app installs only as a devDependency, the way an e2e
  // runner sits beside a web framework: the peer is not shipped, its required peer still is.
  const framework = (e2e: "dev" | "prod"): Pkg[] => [
    {
      name: "fixture-framework",
      license: "MIT",
      meta: {
        peerDependencies: { "fixture-e2e": "1", "fixture-peer": "1" },
        optionalPeers: ["fixture-e2e"],
      },
    },
    { name: "fixture-e2e", license: "Apache-2.0", dep: e2e },
    { name: "fixture-peer", license: "BSD-2-Clause", dep: "none" },
  ];

  test("a registry package's optional peers are not followed; its required peers are", async () => {
    const dev = await check({ packages: framework("dev") });
    expect(dev.code).toBe(0);
    const section = sectionOf(dev.root) ?? "";
    expect(section).toContain("the 2 packages reachable");
    expect(section).toContain("| BSD-2-Clause | 1 |");
    expect(section).not.toContain("fixture-e2e");
    expect(section).not.toContain("Apache-2.0");
    const shipped = await check({ packages: framework("prod") });
    expect(sectionOf(shipped.root)).toContain("| `fixture-e2e` | Apache-2.0 |");
  });

  // An override such as `"sharp": "file:./tooling/stubs/sharp"`, the stub declaring UNLICENSED
  // (B01 open question 5): the same package at another resolution is judged like any other.
  const stub = (spec: string, license: string): Pkg[] => [
    { name: "fixture-mit", license: "MIT" },
    {
      name: "fixture-image",
      spec,
      manifestName: "@sumdoor/fixture-image-stub",
      license,
      meta: { dependencies: { "fixture-stub-dep": "1.0.0" } },
    },
    { name: "fixture-stub-dep", license: "ISC", dep: "none" },
  ];
  const STUB = "file:./tooling/stubs/fixture-image";
  const VENDOR = "file:./vendor/fixture-image";

  test("a file: source under tooling/stubs/ is Sumdoor's own: walked through, never judged or counted", async () => {
    const own = await check({ packages: stub(STUB, "UNLICENSED") });
    expect(own.output).toContain("licenses: clean — 2 packages judged");
    expect(own.code).toBe(0);
    const section = sectionOf(own.root) ?? "";
    expect(section).toContain("the 2 packages reachable");
    expect(section).toContain("| ISC | 1 |");
    expect(section).toContain("| MIT | 1 |");
    expect(section).not.toContain("UNLICENSED");
    const table = (await run(own.root, [])).output;
    expect(table).not.toContain("fixture-image");
    expect(table).toContain("2 of Sumdoor's own packages skipped");
  });

  test("a file: source outside tooling/stubs/ is judged and counted like any dependency", async () => {
    const unlicensed = await check({ packages: stub(VENDOR, "UNLICENSED") });
    expect(unlicensed.output).toContain(
      "FAIL fixture-image@file:./vendor/fixture-image: UNLICENSED — UNLICENSED is not on the allowlist",
    );
    expect(unlicensed.code).toBe(1);
    const mit = await check({ packages: stub(VENDOR, "MIT") });
    expect(mit.code).toBe(0);
    expect(sectionOf(mit.root)).toContain("the 3 packages reachable");
    expect(sectionOf(mit.root)).toContain("| MIT | 2 |");
    const table = (await run(mit.root, [])).output;
    expect(table).toMatch(/fixture-image\s+file:\.\/vendor\/fixture-image\s+MIT\s+yes\s+ok/);
    const gpl = await check({ packages: stub(VENDOR, "GPL-3.0-only") });
    expect(gpl.output).toContain("FAIL fixture-image@file:./vendor/fixture-image: GPL-3.0-only");
    expect(gpl.code).toBe(1);
    const mpl = await check({ packages: stub(VENDOR, "MPL-2.0") });
    expect(mpl.output).toContain("vendored into the tree, so edited in-repo");
    expect(mpl.code).toBe(1);
  });

  test("a registry package named like the stub is judged: the name never makes it Sumdoor's", async () => {
    const registry = await check({
      packages: [{ name: "sharp", license: "UNLICENSED" }, ...base],
    });
    expect(registry.output).toContain("FAIL sharp@1.0.0: UNLICENSED");
    expect(registry.code).toBe(1);
    const lgpl = await check({ packages: [{ name: "sharp", license: "LGPL-3.0-only" }] });
    expect(lgpl.output).toContain("FAIL sharp@1.0.0: LGPL-3.0-only");
    expect(lgpl.code).toBe(1);
  });
});

describe("git, tarball and in-repo sources (real Bun installs, offline)", () => {
  // apps/web installs one package from a git repository at a path long enough for Bun to cut its
  // store directory name, one from a tarball inside the repository and one from an in-repo
  // directory; each declares `licence`.
  function sources(licence: string, linker: "isolated" | "hoisted"): string {
    const root = tempDir("sumdoor-licences-src-");
    const put = putIn(root);
    const manifest = (name: string, version: string) =>
      JSON.stringify({ name, version, license: licence });
    const { repo } = gitSource(root, [licence]);
    put("pack/package.json", manifest("fixture-tarball", "1.2.3"));
    bun(join(root, "pack"), [
      "pm",
      "pack",
      "--destination",
      join(root, "vendor"),
      "--ignore-scripts",
      "--quiet",
    ]);
    rmSync(join(root, "pack"), { recursive: true });
    put("vendor/fixture-local/package.json", manifest("fixture-local", "0.1.0"));
    put(
      "package.json",
      JSON.stringify({ name: "fixture-root", private: true, workspaces: ["apps/*"] }),
    );
    put(
      "apps/web/package.json",
      JSON.stringify({
        name: "@sumdoor/web",
        dependencies: {
          "fixture-git": `git+file://${repo}`,
          "fixture-tarball": "../../vendor/fixture-tarball-1.2.3.tgz",
          "fixture-local": "file:../../vendor/fixture-local",
        },
      }),
    );
    put("NOTICE.md", `### 2.2 Dependency licences (generated)\n\n${BEGIN_MARKER}\n${END_MARKER}\n`);
    bun(root, ["install", `--linker=${linker}`, "--ignore-scripts"]);
    return root;
  }

  for (const linker of ["isolated", "hoisted"] as const) {
    test(`each is located and judged by its installed package.json (${linker} layout)`, async () => {
      const mit = sources("MIT", linker);
      const lock = readFileSync(join(mit, "bun.lock"), "utf8");
      expect(lock).toContain("fixture-git@git+file://");
      expect(lock).toContain("fixture-tarball@../../vendor/fixture-tarball-1.2.3.tgz");
      const table = await run(mit, ["--local"]);
      expect(table.output).toMatch(/fixture-git\s+git\+file:\S+\s+MIT\s+yes\s+ok/);
      expect(table.output).toMatch(/fixture-tarball\s+\.\.\/\.\.\/vendor\/\S+\s+MIT\s+yes\s+ok/);
      expect(table.output).toMatch(/fixture-local\s+file:vendor\/fixture-local\s+MIT\s+yes\s+ok/);
      expect(table.output).not.toContain("FAIL");
      expect(table.code).toBe(0);
      const gpl = await run(sources("GPL-3.0-only", linker), ["--local"]);
      expect(gpl.output).toContain("FAIL fixture-git@git+file://");
      expect(gpl.output).toContain(
        "FAIL fixture-tarball@../../vendor/fixture-tarball-1.2.3.tgz: GPL-3.0-only",
      );
      expect(gpl.output).toContain("FAIL fixture-local@file:vendor/fixture-local: GPL-3.0-only");
      expect(gpl.code).toBe(1);
    }, 60_000);
  }

  test("the all-platform install stages the in-repo sources and judges every entry", async () => {
    const root = sources("MIT", "isolated");
    expect(stageInstall(root, tempDir("sumdoor-licences-stage-"))).toEqual([
      "apps/web/package.json",
      "bun.lock",
      "package.json",
      "vendor/fixture-local",
      "vendor/fixture-tarball-1.2.3.tgz",
    ]);
    expect((await run(root, ["--write"], policy(), installAllPlatforms)).code).toBe(0);
    const result = await run(root, ["--check"], policy(), installAllPlatforms);
    expect(result.output).toContain(
      "licenses: clean — 3 packages judged on an all-platform install",
    );
    expect(result.code).toBe(0);
    // fixture-local, an in-repo source outside tooling/stubs/, is counted like any dependency.
    expect(sectionOf(root)).toContain("the 3 packages reachable");
  }, 60_000);
});

describe("the all-platform install's flags (real Bun installs, offline)", () => {
  // One in-repo source, installed once so bun.lock exists; each test then changes what the
  // all-platform install stages from it.
  function fixture() {
    const root = tempDir("sumdoor-licences-flags-");
    const put = putIn(root);
    const manifest = (name: string) => JSON.stringify({ name, version: "0.1.0", license: "MIT" });
    put("vendor/fixture-local/package.json", manifest("fixture-local"));
    put("vendor/fixture-extra/package.json", manifest("fixture-extra"));
    put(
      "package.json",
      JSON.stringify({ name: "fixture-root", private: true, workspaces: ["apps/*"] }),
    );
    const web = (deps: Record<string, string>) =>
      put("apps/web/package.json", JSON.stringify({ name: "@sumdoor/web", dependencies: deps }));
    web({ "fixture-local": "file:../../vendor/fixture-local" });
    put("NOTICE.md", `### 2.2 Dependency licences (generated)\n\n${BEGIN_MARKER}\n${END_MARKER}\n`);
    bun(root, ["install", "--ignore-scripts"]);
    return { root, put, web };
  }

  test("--ignore-scripts: a lifecycle script in the staged manifests never runs", async () => {
    const { root, put } = fixture();
    const marker = join(tempDir("sumdoor-licences-marker-"), "ran");
    const scripts = { postinstall: `touch ${marker}` };
    put(
      "package.json",
      JSON.stringify({ name: "fixture-root", private: true, workspaces: ["apps/*"], scripts }),
    );
    expect((await run(root, ["--write"], policy(), installAllPlatforms)).code).toBe(0);
    expect(existsSync(marker)).toBe(false);
    // The control is live: the same frozen install without --ignore-scripts runs the script.
    bun(root, ["install", "--frozen-lockfile"]);
    expect(existsSync(marker)).toBe(true);
  }, 60_000);

  test("--frozen-lockfile: a bun.lock behind its manifests fails the check, never re-resolved", async () => {
    const { root, web } = fixture();
    expect((await run(root, ["--write"], policy(), installAllPlatforms)).code).toBe(0);
    web({
      "fixture-local": "file:../../vendor/fixture-local",
      "fixture-extra": "file:../../vendor/fixture-extra",
    });
    const result = await run(root, ["--check"], policy(), installAllPlatforms);
    expect(result.output).toContain(
      "licenses: the all-platform install failed (`bun install --frozen-lockfile",
    );
    expect(result.code).toBe(1);
  }, 60_000);
});

describe("a git source's store directory (planted)", () => {
  // bun.lock pins fixture-git at one commit of a repository whose path Bun cuts to 63
  // characters; each case plants Bun store directories under that cut name.
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const other = "fedcba9876543210fedcba9876543210fedcba98";
  const spec = `git+file:///${"a-long-path/".repeat(8)}fixture-git#${commit}`;
  const whole = spec.replace(/[^A-Za-z0-9@._-]/g, "+");
  const bunHash = Bun.hash.wyhash(whole).toString(16).padStart(16, "0");
  const dir = (hash: string) => `fixture-git@${whole.slice(0, 63)}+${hash}`;
  const pkg: Pkg = { name: "fixture-git", spec, resolved: commit, installed: false };

  async function judge(dirs: Record<string, { license: string; tag?: string }>) {
    const root = makeTree({ packages: [pkg] });
    const put = putIn(root);
    for (const [name, { license, tag }] of Object.entries(dirs)) {
      const at = `node_modules/.bun/${name}/node_modules/fixture-git`;
      put(`${at}/package.json`, JSON.stringify({ name: "fixture-git", version: "1.0.0", license }));
      if (tag !== undefined) put(`${at}/.bun-tag`, tag);
    }
    await run(root, ["--write"]);
    return run(root, ["--check"]);
  }

  test("Bun's hash of the whole version part picks the directory, not the first cut name", async () => {
    const gpl = await judge({
      [dir("0000000000000000")]: { license: "MIT" },
      [dir(bunHash)]: { license: "GPL-3.0-only" },
    });
    expect(gpl.output).toContain(`FAIL fixture-git@${spec}: GPL-3.0-only`);
    expect(gpl.code).toBe(1);
    const mit = await judge({
      [dir("0000000000000000")]: { license: "GPL-3.0-only" },
      [dir(bunHash)]: { license: "MIT" },
    });
    expect(mit.output).not.toContain("FAIL");
    expect(mit.code).toBe(0);
  });

  // Even a directory Bun's hash confirms is another commit's install when its .bun-tag says so:
  // with nothing else to read, the licence cannot be judged and the entry fails.
  test("a .bun-tag naming another commit rules out a directory Bun's hash confirms", async () => {
    const { code, output } = await judge({ [dir(bunHash)]: { license: "MIT", tag: other } });
    expect(output).toContain(
      `FAIL fixture-git@${spec}: not installed by the all-platform install: its licence cannot be judged, so it fails`,
    );
    expect(code).toBe(1);
  });

  test("a .bun-tag holding the resolved commit picks the directory; one naming another commit rules it out", async () => {
    const { code, output } = await judge({
      [dir("0000000000000000")]: { license: "MIT", tag: other },
      [dir("1111111111111111")]: { license: "GPL-3.0-only", tag: commit },
    });
    expect(output).toContain(`FAIL fixture-git@${spec}: GPL-3.0-only`);
    expect(code).toBe(1);
  });

  test("directories matching by the cut name alone, or confirmed ones that disagree, fail closed", async () => {
    const cut = await judge({
      [dir("0000000000000000")]: { license: "MIT" },
      [dir("1111111111111111")]: { license: "GPL-3.0-only" },
    });
    expect(cut.output).toContain(
      `FAIL fixture-git@${spec}: ambiguous source install for fixture-git: 2 store dirs match by Bun's cut name alone`,
    );
    expect(cut.output).toContain("cannot judge");
    expect(cut.code).toBe(1);
    const peers = (license: string) =>
      judge({
        [dir(bunHash)]: { license: "MIT" },
        [dir(`${bunHash}+0123456789abcdef`)]: { license },
      });
    const disagree = await peers("GPL-3.0-only");
    expect(disagree.output).toContain(
      `FAIL fixture-git@${spec}: ambiguous source install for fixture-git: 2 store dirs match; cannot judge`,
    );
    expect(disagree.code).toBe(1);
    const agree = await peers("MIT");
    expect(agree.output).not.toContain("FAIL");
    expect(agree.code).toBe(0);
  });
});

describe("one git source at two commits (real Bun installs, offline)", () => {
  // apps/web installs the repository at its first commit and apps/api at its second; Bun cuts
  // both store names to the same prefix, so only its hash of the whole version part, or the
  // `.bun-tag` it writes, tells the two directories apart.
  function twoCommits(licences: [string, string], linker: "isolated" | "hoisted") {
    const root = tempDir("sumdoor-licences-commits-");
    const put = putIn(root);
    const { repo, commits } = gitSource(root, licences);
    const [first = "", second = ""] = commits;
    put(
      "package.json",
      JSON.stringify({ name: "fixture-root", private: true, workspaces: ["apps/*"] }),
    );
    for (const [app, at] of [
      ["web", first],
      ["api", second],
    ]) {
      const dependencies = { "fixture-git": `git+file://${repo}#${at}` };
      put(`apps/${app}/package.json`, JSON.stringify({ name: `@sumdoor/${app}`, dependencies }));
    }
    put("NOTICE.md", `### 2.2 Dependency licences (generated)\n\n${BEGIN_MARKER}\n${END_MARKER}\n`);
    bun(root, ["install", `--linker=${linker}`, "--ignore-scripts"]);
    return { root, first, second };
  }

  for (const linker of ["isolated", "hoisted"] as const) {
    test(`each commit is judged by its own package.json (${linker} layout)`, async () => {
      const { root, first, second } = twoCommits(["MIT", "GPL-3.0-only"], linker);
      if (linker === "isolated") {
        const store = readdirSync(join(root, "node_modules", ".bun"));
        const dirs = store.filter((name) => name.startsWith("fixture-git@"));
        expect(dirs).toHaveLength(2);
        expect(new Set(dirs.map((name) => name.replace(/\+[0-9a-f]{16}$/, ""))).size).toBe(1);
      }
      const local = await run(root, ["--local"]);
      expect(local.output).toMatch(
        new RegExp(`fixture-git\\s+git\\+file:\\S+#${first}\\s+MIT\\s+yes\\s+ok`),
      );
      expect(local.output).toContain(`#${second}: GPL-3.0-only`);
      expect(local.code).toBe(1);
      const all = await run(root, ["--check"], policy(), installAllPlatforms);
      expect(all.output).toContain(`#${second}: GPL-3.0-only`);
      expect(all.output).not.toContain(`#${first}: `);
      expect(all.code).toBe(1);
      const clean = twoCommits(["MIT", "Apache-2.0"], linker);
      const both = await run(clean.root, ["--local"]);
      expect(both.output).not.toContain("FAIL");
      expect(both.code).toBe(0);
    }, 60_000);
  }

  test("a hook's GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE reach neither the fixtures' git nor the all-platform install", async () => {
    const decoy = tempDir("sumdoor-licences-decoy-");
    const hook: Record<string, string> = {
      GIT_DIR: join(decoy, "repo.git"),
      GIT_WORK_TREE: join(decoy, "tree"),
      GIT_INDEX_FILE: join(decoy, "index"),
    };
    const touched = [...Object.keys(hook), "BUN_INSTALL_CACHE_DIR"];
    const saved = touched.map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, hook);
    try {
      const { root, second } = twoCommits(["MIT", "GPL-3.0-only"], "isolated");
      // A cold Bun cache, so the all-platform install clones the source with git itself.
      process.env.BUN_INSTALL_CACHE_DIR = tempDir("sumdoor-licences-bun-cache-");
      const all = await run(root, ["--check"], policy(), installAllPlatforms);
      expect(all.output).toContain(`#${second}: GPL-3.0-only`);
      expect(readdirSync(decoy)).toEqual([]);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }, 60_000);
});

describe("staging the all-platform install", () => {
  test("only what bun install reads is copied; a source outside the repository throws", () => {
    const root = tempDir("sumdoor-licences-stage-src-");
    const put = putIn(root);
    put(
      "package.json",
      JSON.stringify({
        name: "fixture-root",
        workspaces: {
          packages: ["apps/*", "!apps/skipped"],
          catalog: { y: "file:./tooling/stubs/y" },
        },
        overrides: { x: "file:./tooling/stubs/x" },
        patchedDependencies: { "z@1.0.0": "patches/z@1.0.0.patch" },
      }),
    );
    put("bun.lock", "{}");
    put("bunfig.toml", "[install]\n");
    put("apps/web/package.json", JSON.stringify({ dependencies: { v: "file:../../vendor/v" } }));
    put("apps/web/src/index.ts", "export {};\n");
    put("apps/skipped/package.json", "{}");
    put("tooling/stubs/x/package.json", "{}");
    put("tooling/stubs/x/node_modules/junk/package.json", "{}");
    put("tooling/stubs/y/package.json", "{}");
    put("vendor/v/package.json", "{}");
    put("patches/z@1.0.0.patch", "");
    put("README.md", "not staged\n");
    const dest = tempDir("sumdoor-licences-stage-dest-");
    expect(stageInstall(root, dest)).toEqual([
      "apps/web/package.json",
      "bun.lock",
      "bunfig.toml",
      "package.json",
      "patches/z@1.0.0.patch",
      "tooling/stubs/x",
      "tooling/stubs/y",
      "vendor/v",
    ]);
    expect(readFileSync(join(dest, "tooling/stubs/x/package.json"), "utf8")).toBe("{}");
    expect(() =>
      readFileSync(join(dest, "tooling/stubs/x/node_modules/junk/package.json")),
    ).toThrow();
    expect(() => readFileSync(join(dest, "apps/web/src/index.ts"))).toThrow();
    put("apps/web/package.json", JSON.stringify({ dependencies: { v: "file:../../../outside" } }));
    expect(() => stageInstall(root, tempDir("sumdoor-licences-stage-dest-"))).toThrow(
      "installs from outside the repository",
    );
  });
});

describe("lock-pinned tarballs", () => {
  // A minimal ustar archive, assembled here so no fixture tarball is committed.
  function tar(files: Record<string, string>): Uint8Array<ArrayBuffer> {
    const encoder = new TextEncoder();
    const blocks: Uint8Array[] = [];
    for (const [path, text] of Object.entries(files)) {
      const body = encoder.encode(text);
      const header = new Uint8Array(512);
      const field = (at: number, value: string) => header.set(encoder.encode(value), at);
      field(0, path);
      field(100, "0000644\0");
      field(124, `${body.length.toString(8).padStart(11, "0")}\0`);
      field(136, "00000000000\0");
      field(156, "0");
      field(257, "ustar\0");
      field(263, "00");
      header.fill(0x20, 148, 156);
      const sum = header.reduce((total, byte) => total + byte, 0);
      field(148, `${sum.toString(8).padStart(6, "0")}\0 `);
      blocks.push(header, body, new Uint8Array((512 - (body.length % 512)) % 512));
    }
    blocks.push(new Uint8Array(1024));
    return Uint8Array.from(Buffer.concat(blocks));
  }
  const pkg = (name: string, version: string) =>
    JSON.stringify({ name, version, license: "Apache-2.0" });

  test("the top-level package.json is read; a nested one is not", () => {
    const archive = tar({
      "package/LICENSE": "x".repeat(700),
      "package/lib/package.json": pkg("fixture-nested", "9.9.9"),
      "package/package.json": pkg("fixture-bin", "1.0.0"),
    });
    expect(tarManifest(archive)).toMatchObject({ name: "fixture-bin", license: "Apache-2.0" });
    expect(tarManifest(tar({ "package/README.md": "no manifest" }))).toBeNull();
  });

  test("the tarball URL: the lock's own URL, else the registry's npm layout", () => {
    const entry = (name: string, version: string, registry = ""): LockEntry => ({
      key: name,
      name,
      version,
      meta: {},
      registry,
      integrity: "sha512-x",
      resolution: null,
    });
    expect(tarballUrl(entry("@scope/bin-netbsd-x64", "7.0.2"))).toBe(
      "https://registry.npmjs.org/@scope/bin-netbsd-x64/-/bin-netbsd-x64-7.0.2.tgz",
    );
    expect(
      tarballUrl(entry("bin", "1.0.0"), { NPM_CONFIG_REGISTRY: "http://mirror.invalid/npm" }),
    ).toBe("http://mirror.invalid/npm/bin/-/bin-1.0.0.tgz");
    expect(tarballUrl(entry("bin", "1.0.0", "https://r.invalid/bin/-/bin-1.0.0.tgz"))).toBe(
      "https://r.invalid/bin/-/bin-1.0.0.tgz",
    );
    expect(tarballUrl(entry("bin", "file:./x"))).toBeNull();
  });

  test("a tarball is read only when it matches the integrity bun.lock pins", async () => {
    const gz = Bun.gzipSync(tar({ "package/package.json": pkg("fixture-bin", "1.0.0") }));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/fixture-bin/-/fixture-bin-1.0.0.tgz"
          ? new Response(gz)
          : new Response("not found", { status: 404 }),
    });
    try {
      const env = { NPM_CONFIG_REGISTRY: server.url.href };
      const pinned = `sha512-${createHash("sha512").update(gz).digest("base64")}`;
      const entry = (version: string, integrity: string): LockEntry => ({
        key: "fixture-bin",
        name: "fixture-bin",
        version,
        meta: { os: "none" },
        registry: "",
        integrity,
        resolution: null,
      });
      expect(await fetchManifest(entry("1.0.0", pinned), env)).toMatchObject({
        name: "fixture-bin",
        license: "Apache-2.0",
      });
      const tampered = `sha512-${createHash("sha512").update("other").digest("base64")}`;
      await expect(fetchManifest(entry("1.0.0", tampered), env)).rejects.toThrow(
        "does not match the integrity bun.lock pins",
      );
      await expect(fetchManifest(entry("2.0.0", pinned), env)).rejects.toThrow("HTTP 404");
    } finally {
      server.stop(true);
    }
  });

  test("a warm cache answers with no request, and only for the integrity it was written under", async () => {
    const gz = Bun.gzipSync(
      tar({
        "package/package.json": JSON.stringify({
          name: "fixture-bin",
          version: "1.0.0",
          license: "Apache-2.0",
          scripts: { postinstall: "node install.js" },
        }),
      }),
    );
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        requests++;
        return new Response(gz);
      },
    });
    try {
      const cacheDir = tarballCacheDir(tempDir("sumdoor-licences-cache-"));
      const integrity = `sha512-${createHash("sha512").update(gz).digest("base64")}`;
      const cacheFile = `${createHash("sha512").update(gz).digest("hex")}.json`;
      const entry: LockEntry = {
        key: "fixture-bin",
        name: "fixture-bin",
        version: "1.0.0",
        meta: { os: "none" },
        registry: "",
        integrity,
        resolution: null,
      };
      const options = { cacheDir, env: { NPM_CONFIG_REGISTRY: server.url.href } };
      const judged = { name: "fixture-bin", version: "1.0.0", license: "Apache-2.0" };
      expect(await tarballManifest(entry, options)).toEqual(judged);
      expect(requests).toBe(1);
      const written = JSON.parse(readFileSync(join(cacheDir, cacheFile), "utf8"));
      expect(written).toEqual({ integrity, ...judged });
      expect(await tarballManifest(entry, options)).toEqual(judged);
      expect(requests).toBe(1);
      const forged = { integrity: `${integrity}x`, name: "fixture-bin", version: "1.0.0" };
      writeFileSync(join(cacheDir, cacheFile), JSON.stringify({ ...forged, license: "MIT" }));
      expect(await tarballManifest(entry, options)).toEqual(judged);
      expect(requests).toBe(2);
      const tampered = `sha512-${createHash("sha512").update("other").digest("base64")}`;
      await expect(tarballManifest({ ...entry, integrity: tampered }, options)).rejects.toThrow(
        "does not match the integrity bun.lock pins",
      );
      expect(readdirSync(cacheDir)).toEqual([cacheFile]);
    } finally {
      server.stop(true);
    }
  });

  test("no failure names a registry URL's credentials", async () => {
    const gz = Bun.gzipSync(tar({ "package/package.json": pkg("fixture-other", "1.0.0") }));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/fixture-bin/-/fixture-bin-1.0.0.tgz"
          ? new Response(gz)
          : new Response("unauthorised", { status: 401 }),
    });
    const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    gone.stop(true);
    const withSecret = (url: URL) => url.href.replace("://", "://sumdoor-user:s3cret-token@");
    try {
      const env = { NPM_CONFIG_REGISTRY: withSecret(server.url) };
      const refused = { NPM_CONFIG_REGISTRY: withSecret(gone.url) };
      const pinned = `sha512-${createHash("sha512").update(gz).digest("base64")}`;
      const entry = (version: string, integrity = pinned): LockEntry => ({
        key: "fixture-bin",
        name: "fixture-bin",
        version,
        meta: { os: "none" },
        registry: "",
        integrity,
        resolution: null,
      });
      const failures: Array<[() => Promise<unknown>, string]> = [
        [() => fetchManifest(entry("2.0.0"), env), "HTTP 401"],
        [() => fetchManifest(entry("1.0.0", `sha512-${"A".repeat(86)}==`), env), "integrity"],
        [() => fetchManifest(entry("1.0.0"), env), "holds no package.json for fixture-bin@1.0.0"],
        [() => fetchManifest(entry("1.0.0"), refused), `GET http://***@127.0.0.1:${gone.port}/`],
      ];
      for (const [attempt, reason] of failures) {
        const failure = await attempt().then(
          () => "resolved",
          (error: unknown) => String(error),
        );
        expect(failure).toContain(reason);
        expect(failure).toContain("://***@127.0.0.1:");
        expect(failure).not.toContain("s3cret");
        expect(failure).not.toContain("sumdoor-user");
      }
    } finally {
      server.stop(true);
    }
  });

  test("credentials are redacted from every URL form a message can carry; nothing else changes", () => {
    expect(redactUrls("GET https://sumdoor-user:s3cret@r.invalid/x/-/x-1.0.0.tgz: HTTP 401")).toBe(
      "GET https://***@r.invalid/x/-/x-1.0.0.tgz: HTTP 401",
    );
    expect(redactUrls("x@git+https://s3cret@github.com/o/r.git#0123")).toBe(
      "x@git+https://***@github.com/o/r.git#0123",
    );
    expect(redactUrls("https://r.invalid/x.tgz?_authToken=s3cret&v=1&sig=s3cret")).toBe(
      "https://r.invalid/x.tgz?_authToken=***&v=1&sig=***",
    );
    expect(redactUrls("//r.invalid/:_authToken=s3cret and _password=s3cret")).toBe(
      "//r.invalid/:_authToken=*** and _password=***",
    );
    const plain = "x@git+file:///tmp/x#0123 from https://registry.npmjs.org/x/-/x-1.0.0.tgz";
    expect(redactUrls(plain)).toBe(plain);
    expect(redactUrls(redactUrls("https://u:p@r.invalid/?token=t"))).toBe(
      "https://***@r.invalid/?token=***",
    );
    expect(redactUrls("(GET https://u:p@r.invalid/x.tgz?token=t: HTTP 401).")).toBe(
      "(GET https://***@r.invalid/x.tgz?token=***: HTTP 401).",
    );
  });
});
