// licenses gate tests (ADR 0001 D4): `--check` on the real tree's all-platform install, the pure
// core, and planted controls built at runtime in temporary trees — a fake bun.lock, Bun's
// isolated store or the hoisted layout, a NOTICE.md with its §2.1 table and §2.2 markers, real
// Bun installs of git (one source at two commits included), tarball and in-repo sources, and a
// local registry serving a tarball.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  ALLOWED,
  type Candidate,
  checkExceptions,
  checkVendored,
  COUNTED_ONLY,
  declaredLicence,
  EXCEPTIONS,
  inRepoSourcePath,
  type Installer,
  isBundled,
  isOwnStub,
  isPatched,
  isPlatformSpecific,
  isWorkspace,
  judgeLicence,
  keySegments,
  localSpecPath,
  type LockEntry,
  type PackageReport,
  parseJsonc,
  parseLockfile,
  parseSpdx,
  platformOnlyKeys,
  POLICY,
  type Policy,
  refusedMarker,
  renderSection,
  REPO_ROOT,
  shippedKeys,
  stageInstall,
} from "./licenses";
import {
  base,
  createTreeTracker,
  installedDir,
  type Pkg,
  planted,
  policy,
  run,
  sectionOf,
} from "./licenses.fixture";

const tracker = createTreeTracker();
const { tempDir, makeTree, check } = tracker;
afterAll(() => tracker.cleanup());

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
    const behindPlatform = platformOnlyKeys(lock);
    const notInstalled = (entry: LockEntry) =>
      entry.meta.os === "none" ||
      entry.meta.cpu === "none" ||
      isBundled(entry.meta) ||
      behindPlatform.has(entry.key);
    const installedOnDisk = new Set(entries.filter((entry) => !notInstalled(entry)).map(id));
    const fromTarballs = new Set(
      entries.filter((entry) => notInstalled(entry) && !installedOnDisk.has(id(entry))).map(id),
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

  test("the logo notice lists the WebP codec and its feature detector at the locked versions", () => {
    const notice = readFileSync(join(REPO_ROOT, "NOTICE.md"), "utf8");
    const section = notice.slice(notice.indexOf("### 2.1 "), notice.indexOf("### 2.2 "));
    const row = section.split("\n").find((line) => line.includes("`@jsquash/webp`"));
    expect(row).toContain("Apache-2.0");
    for (const name of ["@jsquash/webp", "wasm-feature-detect"]) {
      const dependency = lock.entries.get(name);
      if (!dependency) throw new Error(`Missing logo dependency: ${name}`);
      expect(row).toContain(`\`${name}\` ${dependency.version}`);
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
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "0BSD",
    "CC0-1.0",
    "Unlicense",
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

  test("platformOnlyKeys identifies dependencies reachable only behind cpu:none entries and leaves normal dependencies out", () => {
    const sample = parseLockfile(
      JSON.stringify({
        lockfileVersion: 1,
        workspaces: {
          "": {
            name: "fixture-root",
            devDependencies: { "shared-dep": "1.0.0", "wasm-binding": "1.0.0" },
          },
        },
        packages: {
          "shared-dep": ["shared-dep@1.0.0", "", {}, "sha512-aaa"],
          "wasm-binding": [
            "wasm-binding@1.0.0",
            "",
            { cpu: "none", dependencies: { "wasm-only": "1.0.0", "shared-dep": "1.0.0" } },
            "sha512-bbb",
          ],
          "wasm-only": [
            "wasm-only@1.0.0",
            "",
            { dependencies: { "wasm-deep": "1.0.0" } },
            "sha512-ccc",
          ],
          "wasm-deep": ["wasm-deep@1.0.0", "", {}, "sha512-ddd"],
        },
      }),
    );
    expect([...platformOnlyKeys(sample)].sort()).toEqual(["wasm-deep", "wasm-only"]);
  });
});
