// licenses gate tests (ADR 0001 D4): `--check` on the real tree, the pure core, and planted
// controls built at runtime in temporary trees — a fake bun.lock, Bun's isolated store or the
// hoisted layout, and a NOTICE.md with its §2.1 table and §2.2 markers.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BEGIN_MARKER,
  type Candidate,
  checkExceptions,
  declaredLicence,
  END_MARKER,
  EXCEPTIONS,
  judgeLicence,
  keySegments,
  main,
  type PackageReport,
  type Policy,
  parseJsonc,
  parseLockfile,
  parseSpdx,
  REPO_ROOT,
  readSection,
  refusedMarker,
  renderSection,
  shippedKeys,
} from "./licenses";

const trees: string[] = [];
afterAll(() => {
  for (const root of trees) rmSync(root, { recursive: true, force: true });
});

const policy = (over: Partial<Policy> = {}): Policy => ({
  fontPackages: [],
  exceptions: [],
  vendored: [],
  ...over,
});

type Pkg = {
  name: string;
  version?: string;
  license?: unknown; // the field is left out when undefined
  dev?: boolean; // a devDependency of apps/web: judged, never shipped
  os?: string; // an os-restricted binary, an optional dependency of apps/web
  lockLicense?: string; // a licence carried by the lockfile entry itself
  installed?: boolean;
  layout?: "store" | "hoisted";
};
type Tree = { packages: Pkg[]; patched?: string[]; noticeRows?: string[]; dirs?: string[] };

const versionOf = (pkg: Pkg) => pkg.version ?? "1.0.0";
const withTrailingCommas = (json: string) => json.replace(/([^,{[\s])(?=\n\s*[}\]])/g, "$1,");
const installedDir = (pkg: Pkg) =>
  pkg.layout === "hoisted"
    ? `node_modules/${pkg.name}`
    : `node_modules/.bun/${pkg.name.replace("/", "+")}@${versionOf(pkg)}/node_modules/${pkg.name}`;

function makeTree(tree: Tree): string {
  const root = mkdtempSync(join(tmpdir(), "nech-licences-"));
  trees.push(root);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const edges = (keep: (pkg: Pkg) => boolean) =>
    Object.fromEntries(tree.packages.filter(keep).map((pkg) => [pkg.name, versionOf(pkg)]));
  const lock = {
    lockfileVersion: 1,
    workspaces: {
      "": { name: "fixture-root" },
      "apps/web": {
        name: "@nech/web",
        dependencies: edges((pkg) => !pkg.dev && !pkg.os),
        devDependencies: edges((pkg) => pkg.dev === true),
        optionalDependencies: edges((pkg) => pkg.os !== undefined),
      },
    },
    packages: {
      "@nech/web": ["@nech/web@workspace:apps/web"],
      ...Object.fromEntries(
        tree.packages.map((pkg) => [
          pkg.name,
          [
            `${pkg.name}@${versionOf(pkg)}`,
            "",
            {
              ...(pkg.os ? { os: pkg.os, cpu: "arm64" } : {}),
              ...(pkg.lockLicense ? { license: pkg.lockLicense } : {}),
            },
            "sha512-fixture",
          ],
        ]),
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
      JSON.stringify({ name: pkg.name, version: versionOf(pkg), ...licence }),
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

function run(root: string, args: string[], with_: Policy = policy()) {
  const lines: string[] = [];
  const code = main(args, { root, policy: with_, print: (line) => lines.push(line) });
  return { code, output: lines.join("\n") };
}

// Render §2.2 first, so a red `--check` names the planted package and not a stale section.
function check(tree: Tree, with_: Policy = policy()) {
  const root = makeTree(tree);
  run(root, ["--write"], with_);
  return { root, ...run(root, ["--check"], with_) };
}

const base: Pkg[] = [
  { name: "fixture-mit", license: "MIT" },
  { name: "fixture-tool", license: "ISC", dev: true },
];

describe("the real tree", () => {
  test("`bun tooling/licenses.ts --check` is clean", () => {
    const proc = Bun.spawnSync(
      [process.execPath, join(REPO_ROOT, "tooling/licenses.ts"), "--check"],
      {
        cwd: REPO_ROOT,
      },
    );
    const output = `${proc.stdout.toString()}${proc.stderr.toString()}`;
    expect(output).toContain("licenses: clean");
    expect(proc.exitCode).toBe(0);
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
    ["MIT", true, "allowlist"],
    ["mit", true, "allowlist"],
    ["(MIT OR Apache-2.0) AND BSD-3-Clause", true, "allowlist"],
    ["(MIT OR GPL-3.0-only)", true, "allowlist"],
    ["Apache-2.0 WITH LLVM-exception", true, "allowlist"],
    ["Apache-2.0+", true, "allowlist"],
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

  test("MPL-2.0 passes unmodified and fails once patched, unless the expression offers another way", () => {
    expect(judge("MPL-2.0").ok).toBe(true);
    expect(judge("MPL-2.0", { patched: true }).basis).toBe("refused");
    expect(judge("(MPL-2.0 OR MIT)", { patched: true }).ok).toBe(true);
  });

  test("an EXCEPTIONS row covers only the licence it names, never a refused one", () => {
    const row = (licence: string) =>
      policy({ exceptions: [{ package: "fixture", licence, reason: "planted for the test" }] });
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
});

describe("bun.lock", () => {
  test("comments and trailing commas are read; strings keep their slashes and commas", () => {
    const text = '{\n  // c\n  "a": "x // y",\n  "b": [1, 2, /* z */],\n  "c": ",}",\n}\n';
    expect(parseJsonc(text)).toEqual({ a: "x // y", b: [1, 2], c: ",}" });
  });

  test("a lock key splits into install-path segments, scoped names kept whole", () => {
    expect(keySegments("a/@s/b/c")).toEqual(["a", "@s/b", "c"]);
  });

  test("shipped keys follow production edges with nested resolution, through Nech packages", () => {
    const lock = parseLockfile(`{
      "lockfileVersion": 1,
      "workspaces": {
        "": { "name": "nech", "devDependencies": { "tool": "1" } },
        "apps/web": { "name": "@nech/web", "dependencies": { "@nech/ui": "workspace:*", "a": "1" }, "devDependencies": { "tool": "1" } },
        "packages/ui": { "name": "@nech/ui", "dependencies": { "b": "1" } },
      },
      "packages": {
        "@nech/ui": ["@nech/ui@workspace:packages/ui"],
        "@nech/web": ["@nech/web@workspace:apps/web"],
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
  });
});

describe("planted controls", () => {
  test("positive control: a clean tree renders §2.2 and checks clean", () => {
    const { root, code, output } = check({ packages: base });
    expect(output).toContain("licenses: clean");
    expect(code).toBe(0);
    const section = readSection(readFileSync(join(root, "NOTICE.md"), "utf8")) ?? "";
    expect(section).toContain("the 1 package reachable");
    expect(section).toContain("| MIT | 1 |");
    expect(section).not.toContain("| ISC |");
  });

  test("a package declaring GPL-3.0-only fails", () => {
    const { code, output } = check({
      packages: [...base, { name: "fixture-gpl", license: "GPL-3.0-only" }],
    });
    expect(output).toContain("FAIL fixture-gpl@1.0.0: GPL-3.0-only");
    expect(output).toContain("never excepted");
    expect(output).not.toContain("stale");
    expect(code).toBe(1);
  });

  test("a dev-only package declaring GPL-3.0-only fails too: every resolved package is judged", () => {
    const { code, output } = check({
      packages: [...base, { name: "fixture-gpl-tool", license: "GPL-3.0-only", dev: true }],
    });
    expect(output).toContain("FAIL fixture-gpl-tool@1.0.0");
    expect(code).toBe(1);
  });

  test("(MIT AND GPL-3.0-only) fails", () => {
    const { code, output } = check({
      packages: [...base, { name: "fixture-and", license: "(MIT AND GPL-3.0-only)" }],
    });
    expect(output).toContain("FAIL fixture-and@1.0.0");
    expect(code).toBe(1);
  });

  test("(MIT OR GPL-3.0-only) passes", () => {
    const { code, output } = check({
      packages: [...base, { name: "fixture-or", license: "(MIT OR GPL-3.0-only)" }],
    });
    expect(output).toContain("licenses: clean");
    expect(code).toBe(0);
  });

  test("a missing license fails without an EXCEPTIONS row and passes with one", () => {
    const tree = { packages: [...base, { name: "fixture-bare" }] };
    const bare = check(tree);
    expect(bare.output).toContain(
      "FAIL fixture-bare@1.0.0: none declared — no licence: needs an EXCEPTIONS row",
    );
    expect(bare.code).toBe(1);
    const rows = [{ package: "fixture-bare", licence: "MIT", reason: "LICENSE file read by hand" }];
    expect(check(tree, policy({ exceptions: rows })).code).toBe(0);
  });

  test("OFL-1.1 on a non-font package fails; the same package in FONT_PACKAGES passes", () => {
    const tree = { packages: [...base, { name: "fixture-ofl", license: "OFL-1.1" }] };
    const plain = check(tree);
    expect(plain.output).toContain("OFL-1.1 outside FONT_PACKAGES");
    expect(plain.code).toBe(1);
    expect(check(tree, policy({ fontPackages: ["fixture-ofl"] })).code).toBe(0);
  });

  test("a patched MPL-2.0 package fails; unpatched it passes", () => {
    const packages = [...base, { name: "fixture-mpl", license: "MPL-2.0" }];
    const patched = check({ packages, patched: ["fixture-mpl@1.0.0"] });
    expect(patched.output).toContain("MPL-2.0 patched through patchedDependencies");
    expect(patched.code).toBe(1);
    expect(check({ packages }).code).toBe(0);
  });

  test("a VENDORED row without its NOTICE.md §2.1 row fails; with the row it passes", () => {
    const vendored = policy({
      vendored: [
        { path: "packages/ui/src/fixture/", component: "fixture components", licence: "MIT" },
      ],
    });
    const dirs = ["packages/ui/src/fixture"];
    const missing = check({ packages: base, dirs }, vendored);
    expect(missing.output).toContain("no NOTICE.md §2.1 row names fixture components");
    expect(missing.code).toBe(1);
    const row =
      "| fixture components (vendored into `packages/ui/src/fixture/`) | MIT | planted | the notice | B06/S1 |";
    expect(check({ packages: base, dirs, noticeRows: [row] }, vendored).code).toBe(0);
    const gpl = policy({
      vendored: [
        {
          path: "packages/ui/src/fixture/",
          component: "fixture components",
          licence: "GPL-3.0-only",
        },
      ],
    });
    expect(check({ packages: base, dirs, noticeRows: [row] }, gpl).code).toBe(1);
  });

  test("a stale §2.2 fails once the dependency set changes, and passes again after --write", () => {
    const pkg = { name: "fixture-mit", license: "MIT" };
    const root = makeTree({ packages: [pkg] });
    expect(run(root, ["--write"]).code).toBe(0);
    expect(run(root, ["--check"]).code).toBe(0);
    writeFileSync(
      join(root, installedDir(pkg), "package.json"),
      JSON.stringify({ name: pkg.name, version: "1.0.0", license: "Apache-2.0" }),
    );
    const stale = run(root, ["--check"]);
    expect(stale.output).toContain("NOTICE.md §2.2 is stale");
    expect(stale.code).toBe(1);
    run(root, ["--write"]);
    expect(run(root, ["--check"]).code).toBe(0);
  });

  test("a NOTICE.md without the §2.2 markers fails", () => {
    const root = makeTree({ packages: base });
    writeFileSync(join(root, "NOTICE.md"), "# NOTICE.md\n");
    const result = run(root, ["--check"]);
    expect(result.output).toContain("§2.2 needs");
    expect(result.code).toBe(1);
  });

  test("an EXCEPTIONS row cannot rescue an LGPL licence", () => {
    const rows = [{ package: "fixture-lgpl", licence: "LGPL-3.0-or-later", reason: "planted" }];
    const { code, output } = check(
      { packages: [...base, { name: "fixture-lgpl", license: "LGPL-3.0-or-later" }] },
      policy({ exceptions: rows }),
    );
    expect(output).toContain("FAIL fixture-lgpl@1.0.0: LGPL-3.0-or-later");
    expect(output).toContain("an exception never covers it");
    expect(code).toBe(1);
  });

  test("platform binaries: macOS and linux trees render the same §2.2 and both check clean", () => {
    const binaries = (installed: "darwin" | "linux"): Pkg[] => [
      {
        name: "fixture-bin-darwin",
        license: "MIT",
        os: "darwin",
        installed: installed === "darwin",
      },
      { name: "fixture-bin-linux", license: "MIT", os: "linux", installed: installed === "linux" },
    ];
    const mac = check({ packages: [...base, ...binaries("darwin")] });
    const linux = check({ packages: [...base, ...binaries("linux")] });
    expect(mac.code).toBe(0);
    expect(linux.code).toBe(0);
    const section = (root: string) => readSection(readFileSync(join(root, "NOTICE.md"), "utf8"));
    expect(section(mac.root)).toBe(section(linux.root));
    expect(section(mac.root)).toContain("Not counted: 2 platform-specific binary packages");
    const table = run(mac.root, []).output;
    expect(table).toContain("skipped: not installed on this platform");
    expect(table).toContain("1 not installed on this platform");
  });

  test("an uninstalled platform binary is judged from the lockfile when it carries the licence", () => {
    const { code, output } = check({
      packages: [
        ...base,
        { name: "fixture-bin-other", os: "aix", installed: false, lockLicense: "GPL-3.0-only" },
      ],
    });
    expect(output).toContain("FAIL fixture-bin-other@1.0.0");
    expect(code).toBe(1);
  });

  test("an uninstalled package that is not platform-specific fails", () => {
    const { code, output } = check({
      packages: [...base, { name: "fixture-missing", license: "MIT", installed: false }],
    });
    expect(output).toContain("FAIL fixture-missing@1.0.0: not installed");
    expect(code).toBe(1);
  });

  test("the hoisted layout is read as well as Bun's isolated store", () => {
    const hoisted = check({
      packages: [{ name: "@fixture/hoisted", license: "BSD-2-Clause", layout: "hoisted" }],
    });
    expect(hoisted.code).toBe(0);
    expect(run(hoisted.root, []).output).toMatch(/@fixture\/hoisted\s+1\.0\.0\s+BSD-2-Clause/);
    const refused = check({
      packages: [{ name: "fixture-hoisted-gpl", license: "AGPL-3.0-only", layout: "hoisted" }],
    });
    expect(refused.code).toBe(1);
  });

  test("an unknown flag prints the usage and exits 2", () => {
    const root = makeTree({ packages: base });
    expect(run(root, ["--fix"])).toEqual({
      code: 2,
      output: "usage: bun tooling/licenses.ts [--write | --check]",
    });
  });
});
