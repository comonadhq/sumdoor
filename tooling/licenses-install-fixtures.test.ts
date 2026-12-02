import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { BEGIN_MARKER, END_MARKER, installAllPlatforms, stageInstall } from "./licenses";
import {
  bun,
  createTreeTracker,
  gitSource,
  type Pkg,
  policy,
  putIn,
  run,
  sectionOf,
} from "./licenses.fixture";

const tracker = createTreeTracker();
const { tempDir, makeTree } = tracker;
afterAll(() => tracker.cleanup());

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
