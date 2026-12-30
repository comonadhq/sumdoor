import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  buildLocalRunCommands,
  buildReverseImportGraph,
  buildTestPlan,
  DEFAULT_FULL_RUN_INPUTS_PATH,
  discoverTrackedFiles,
  discoverWorkspacePackages,
  extractImportSpecifiers,
  isSourceFile,
  parseFullRunInputs,
  parseNameStatusZ,
  parsePorcelainStatusZ,
  REPO_INVARIANT_TESTS,
  runLocalAffectedTests,
  selectAffectedTests,
} from "./select-affected";
import { classifyPool, discoverRunnableTestFiles, ROOT } from "./shard-tests";

const WORKSPACES = [
  { name: "@sumdoor/cache", dir: "packages/cache" },
  { name: "@sumdoor/api", dir: "apps/api" },
  { name: "@sumdoor/health", dir: "packages/health" },
  { name: "@sumdoor/tooling", dir: "tooling" },
] as const;

const FILES: Record<string, string> = {
  "packages/cache/src/lru.ts": "export const lru = () => 1;\n",
  "packages/cache/src/index.ts": 'export * from "./lru";\n',
  "packages/cache/src/lru.test.ts": 'import { lru } from "./lru";\n',
  "packages/health/src/probes.ts": "export const probe = () => true;\n",
  "packages/health/src/index.ts": 'export * from "./probes";\n',
  "packages/health/src/probes.test.ts": 'import { probe } from "./probes";\n',
  "packages/health/src/untested.ts": "export const orphan = () => 42;\n",
  "apps/api/src/routes/health.ts": 'import { probe } from "@sumdoor/health";\n',
  "apps/api/src/routes/health.test.ts": 'import "./health";\n',
  "tooling/after-mutation-gate.test.ts": "export {};\n",
  "tooling/boundaries.test.ts": "export {};\n",
  "tooling/lint/copy-literals.test.ts": "export {};\n",
  "tooling/docs-check.test.ts": "export {};\n",
  "tooling/never-name.test.ts": "export {};\n",
  "tooling/never-build.test.ts": "export {};\n",
  "tooling/conflict-markers.test.ts": "export {};\n",
};

const FIXTURE_INVARIANTS = [
  "tooling/after-mutation-gate.test.ts",
  "tooling/boundaries.test.ts",
  "tooling/conflict-markers.test.ts",
  "tooling/docs-check.test.ts",
  "tooling/lint/copy-literals.test.ts",
  "tooling/never-build.test.ts",
  "tooling/never-name.test.ts",
];

const ALL_TESTS = Object.keys(FILES).filter((f) => f.endsWith(".test.ts"));
const FULL_GLOBS = parseFullRunInputs(
  readFileSync(resolve(ROOT, DEFAULT_FULL_RUN_INPUTS_PATH), "utf8"),
).globs;

const GRAPH = buildReverseImportGraph(Object.keys(FILES), (file) => FILES[file] ?? "", WORKSPACES);

describe("import specifier extraction", () => {
  test.each([
    ["one side-effect import", 'import "./a";\n', ["./a"]],
    [
      "a side-effect import before a named import",
      'import "./a";\nimport { b } from "./b";\n',
      ["./a", "./b"],
    ],
    [
      "consecutive side-effect imports before a named import",
      'import "./a";\nimport "./b";\nimport { c } from "./c";\n',
      ["./a", "./b", "./c"],
    ],
    [
      "a side-effect import between comments, after another statement",
      'export {};\n/* one */\nimport "./a";\n/* two */\nimport { b } from "./b";\n',
      ["./a", "./b"],
    ],
    [
      "side-effect imports with no semicolons",
      "import './a'\nimport './b'\nimport c from './c'\n",
      ["./a", "./b", "./c"],
    ],
  ])("reads %s", (_name, source, expected) => {
    expect(extractImportSpecifiers(source).sort()).toEqual(expected);
  });

  test.each([
    ["default and named", 'import a, { b as c } from "./a";', ["./a"]],
    ["comment before from", 'import a /* c */ from "./a"', ["./a"]],
    ["dollar identifier", 'import $ from "./a"', ["./a"]],
    ["Unicode identifier", 'import café from "./a"', ["./a"]],
    ["namespace", 'import * as a from "./a";', ["./a"]],
    ["type-only", 'import type { A } from "./a";\nexport type { B } from "./b";', ["./a", "./b"]],
    ["re-export", 'export * from "./a";\nexport { b } from "./b";', ["./a", "./b"]],
    ["string export name", 'export { a as "a-b" } from "./a";', ["./a"]],
    ["string namespace re-export", 'export * as "a-b" from "./a"', ["./a"]],
    [
      "single-quoted and commented string namespace re-export",
      "export * /* c */ as /* d */ 'a-b' from './a';",
      ["./a"],
    ],
    ["escaped string namespace re-export", 'export * as "a\\"b" from "./a";', ["./a"]],
    [
      "multi-line with quotes and semicolons in comments",
      'import {\n  a, // don\'t inline; see "b"\n  /* it\'s kept; */ c,\n} from "./a";',
      ["./a"],
    ],
    [
      "dynamic and require",
      'const a = await import("./a");\nconst b = require("./b");',
      ["./a", "./b"],
    ],
  ])("reads the %s form", (_name, source, expected) => {
    expect(extractImportSpecifiers(source).sort()).toEqual(expected);
  });

  test.each([
    ["a later string", "export const a = 1;\nconst text = 'moved from \"./ghost\"';\n"],
    ["a trailing comment", 'export {}; // moved from "./ghost"\n'],
    ["a default call before a line comment", 'export default foo()\n// moved from "./ghost"\n'],
    ["a string namespace re-export with no from", 'export * as "a-b"\n// moved from "./ghost"\n'],
    ["a default string export", 'export default "a-b"\n// moved from "./ghost"\n'],
    ["repeated unclosed star string aliases", `export ${'* as "a" '.repeat(200)}// no from\n`],
  ])("does not join an export to a from clause in %s", (_name, source) => {
    expect(extractImportSpecifiers(source)).toEqual([]);
  });
});

describe("affected test selection", () => {
  test("[control:CI-AFFECTED-FULL] merge_group, push to main, and full-run-inputs always select the full suite", () => {
    for (const event of ["merge_group", "push"]) {
      const verdict = selectAffectedTests({
        event,
        changedFiles: ["packages/cache/src/lru.ts"],
        allTestFiles: ALL_TESTS,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph: GRAPH,
        workspacePackages: WORKSPACES,
      });
      expect(verdict.mode).toBe("full");
      if (verdict.mode === "full") {
        expect(verdict.runDbIntegrity).toBe(true);
        expect(verdict.unitFiles.length + verdict.dbFiles.length).toBe(ALL_TESTS.length);
        expect(buildTestPlan(verdict)).toMatchObject({ unitShardCount: 4, dbShardCount: 8 });
      }
    }

    for (const fullFile of [
      "bun.lock",
      "package.json",
      "packages/supabase/supabase/migrations/20261201_x.sql",
      "packages/db/src/schema/accounts.ts",
      ".github/workflows/check.yml",
      "tooling/ci/select-affected.ts",
    ]) {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [fullFile],
        allTestFiles: ALL_TESTS,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph: GRAPH,
        workspacePackages: WORKSPACES,
      });
      expect(verdict.mode).toBe("full");
    }
  });

  const graphControl = "[control:CI-AFFECTED-GRAPH]";

  test(`${graphControl} selects direct and transitive workspace importers on pull_request and skips DB when unaffected`, () => {
    const unitOnly = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["packages/cache/src/lru.ts"],
      allTestFiles: ALL_TESTS,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: GRAPH,
      workspacePackages: WORKSPACES,
    });
    expect(unitOnly).toEqual({
      mode: "affected",
      reason: expect.any(String),
      unitFiles: ["packages/cache/src/lru.test.ts", ...FIXTURE_INVARIANTS].sort(),
      dbFiles: [],
      runDbIntegrity: false,
    });
    if (unitOnly.mode === "affected") {
      const plan = buildTestPlan(unitOnly);
      expect(plan.unitShardCount).toBe(4);
      expect(plan.dbShardCount).toBe(0);
    }

    const crossPkg = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["packages/health/src/probes.ts"],
      allTestFiles: ALL_TESTS,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: GRAPH,
      workspacePackages: WORKSPACES,
    });
    expect(crossPkg).toEqual({
      mode: "affected",
      reason: expect.any(String),
      unitFiles: ["packages/health/src/probes.test.ts", ...FIXTURE_INVARIANTS].sort(),
      dbFiles: ["apps/api/src/routes/health.test.ts"],
      runDbIntegrity: true,
    });

    const realTests = new Set(discoverRunnableTestFiles(ROOT));
    for (const inv of REPO_INVARIANT_TESTS) {
      expect(realTests.has(inv), `${inv} exists in repo test inventory`).toBe(true);
      expect(classifyPool(inv), `${inv} runs in unit pool`).toBe("unit");
    }
  });

  test.each([
    [4, 1],
    [5, 5],
    [7, 7],
    [8, 8],
    [9, 8],
  ] as const)(`${graphControl} plans %i affected DB files across %i shards`, (count, expected) => {
    const plan = buildTestPlan({
      mode: "affected",
      reason: "DB tests changed",
      unitFiles: [],
      dbFiles: Array.from({ length: count }, (_, i) => `apps/api/${i}.test.ts`),
      runDbIntegrity: true,
    });
    expect(plan.dbShardCount).toBe(expected);
  });

  test.each(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])(
    "[control:S553-UNIT] checks an unmounted router in the unit pool for .%s",
    (extension) => {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [`apps/api/src/trpc/routers/new.${extension}`],
        allTestFiles: ALL_TESTS,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph: GRAPH,
        workspacePackages: WORKSPACES,
      });
      expect(verdict).toMatchObject({
        mode: "affected",
        unitFiles: [...FIXTURE_INVARIANTS].sort(),
        dbFiles: [],
      });
    },
  );

  test("[control:CI-AFFECTED-GUARD] fails closed when a changed source file selects zero tests (deliberate-miss proof)", () => {
    const missed = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["packages/health/src/untested.ts"],
      allTestFiles: ALL_TESTS,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: GRAPH,
      workspacePackages: WORKSPACES,
    });
    expect(missed).toEqual({
      mode: "error",
      reason:
        "no-test-selected guard: changed source files selected 0 tests: packages/health/src/untested.ts",
      uncoveredFiles: ["packages/health/src/untested.ts"],
    });
  });

  test("[control:CI-AFFECTED-SIDE-EFFECT] selects the tests of an importer for each file that it imports only for side effects", () => {
    const files: Record<string, string> = {
      "packages/cache/src/register.ts": "globalThis.registered = true;\n",
      "packages/cache/src/polyfill.ts": "globalThis.polyfilled = true;\n",
      "packages/cache/src/lru.ts": "export const lru = () => 1;\n",
      "packages/cache/src/setup.ts":
        'import "./register";\nimport "./polyfill";\nimport { lru } from "./lru";\n',
      "packages/cache/src/setup.test.ts": 'import "./setup";\nimport { test } from "bun:test";\n',
    };
    const reverseGraph = buildReverseImportGraph(
      Object.keys(files),
      (file) => files[file] ?? "",
      WORKSPACES,
    );
    for (const changed of ["register", "polyfill", "lru", "setup"]) {
      expect(
        selectAffectedTests({
          event: "pull_request",
          changedFiles: [`packages/cache/src/${changed}.ts`],
          allTestFiles: ["packages/cache/src/setup.test.ts"],
          fullRunGlobs: FULL_GLOBS,
          reverseGraph,
          workspacePackages: WORKSPACES,
        }),
        changed,
      ).toEqual({
        mode: "affected",
        reason: expect.any(String),
        unitFiles: ["packages/cache/src/setup.test.ts"],
        dbFiles: [],
        runDbIntegrity: false,
      });
    }
  });

  test("selects an importer test for a workspace side-effect import", () => {
    const workspaces = [
      {
        name: "@sumdoor/ui",
        dir: "packages/ui",
        exports: {
          "./globals.css": "./src/styles/globals.css",
          "./read": "./src/read.ts",
        },
      },
      { name: "@sumdoor/dashboard", dir: "apps/dashboard" },
    ] as const;
    const files: Record<string, string> = {
      "packages/ui/src/styles/globals.css": "@import 'tailwindcss';\n",
      "packages/ui/src/read.ts": "export const read = () => 1;\n",
      "apps/dashboard/src/app/layout.tsx":
        'import "@sumdoor/ui/globals.css";\nimport { read } from "@sumdoor/ui/read";\nexport const layout = () => read();\n',
      "apps/dashboard/src/app/layout.test.ts":
        'import { layout } from "./layout";\nexport const run = () => layout();\n',
    };
    const reverseGraph = buildReverseImportGraph(
      Object.keys(files),
      (file) => files[file] ?? "",
      workspaces,
    );
    expect(
      selectAffectedTests({
        event: "pull_request",
        changedFiles: ["packages/ui/src/styles/globals.css"],
        allTestFiles: ["apps/dashboard/src/app/layout.test.ts"],
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages: workspaces,
      }),
    ).toEqual({
      mode: "affected",
      reason: expect.any(String),
      unitFiles: ["apps/dashboard/src/app/layout.test.ts"],
      dbFiles: [],
      runDbIntegrity: false,
    });
  });

  test("maps docs changes to doc invariant tests without running DB shards", () => {
    const docsOnly = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["docs/RUNBOOK.md"],
      allTestFiles: ALL_TESTS,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: GRAPH,
      workspacePackages: WORKSPACES,
    });
    expect(docsOnly).toEqual({
      mode: "affected",
      reason: expect.any(String),
      unitFiles: [...FIXTURE_INVARIANTS].sort(),
      dbFiles: [],
      runDbIntegrity: false,
    });
  });

  test("falls back to full suite when source or test files are deleted, and keeps affected mode for deleted docs", () => {
    const parsedDiff = parseNameStatusZ(
      "D\0packages/health/src/deleted.ts\0M\0packages/cache/src/lru.ts\0",
    );
    expect(parsedDiff).toEqual({
      changedFiles: ["packages/cache/src/lru.ts"],
      deletedFiles: ["packages/health/src/deleted.ts"],
    });

    const parsedStatus = parsePorcelainStatusZ(
      "R  packages/health/src/new.ts\0packages/health/src/old.ts\0 D docs/old.md\0",
    );
    expect(parsedStatus).toEqual({
      changedFiles: ["packages/health/src/new.ts"],
      deletedFiles: ["packages/health/src/old.ts", "docs/old.md"],
    });

    const deletedSource = selectAffectedTests({
      event: "pull_request",
      changedFiles: parsedDiff.changedFiles,
      deletedFiles: parsedDiff.deletedFiles,
      allTestFiles: ALL_TESTS,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: GRAPH,
      workspacePackages: WORKSPACES,
    });
    expect(deletedSource.mode).toBe("full");
    if (deletedSource.mode === "full") {
      expect(deletedSource.runDbIntegrity).toBe(true);
      expect(deletedSource.reason).toContain("packages/health/src/deleted.ts");
    }

    const deletedDoc = selectAffectedTests({
      event: "pull_request",
      changedFiles: [],
      deletedFiles: ["docs/old.md"],
      allTestFiles: ALL_TESTS,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: GRAPH,
      workspacePackages: WORKSPACES,
    });
    expect(deletedDoc).toEqual({
      mode: "affected",
      reason: expect.any(String),
      unitFiles: [...FIXTURE_INVARIANTS].sort(),
      dbFiles: [],
      runDbIntegrity: false,
    });
  });

  test("[control:I8-SELECT] maps Fumadocs MDX and every tracked source file in the repository without failing the coverage guard", () => {
    const tracked = discoverTrackedFiles(ROOT);
    const workspacePackages = discoverWorkspacePackages(ROOT);
    const allTestFiles = discoverRunnableTestFiles(ROOT);
    const reverseGraph = buildReverseImportGraph(
      tracked,
      (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : ""),
      workspacePackages,
    );

    const mdxVerdict = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["apps/docs/content/docs/getting-started.mdx"],
      allTestFiles,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph,
      workspacePackages,
    });
    expect(mdxVerdict.mode).toBe("affected");
    if (mdxVerdict.mode === "affected") {
      expect(mdxVerdict.unitFiles).toContain("apps/docs/src/lib/origins.test.ts");
      expect(mdxVerdict.unitFiles).toContain("tooling/docs-check.test.ts");
      expect(mdxVerdict.dbFiles).toEqual([]);
      expect(mdxVerdict.runDbIntegrity).toBe(false);
    }

    const uncovered: string[] = [];
    for (const file of tracked) {
      const inbox = /^(packages\/inbox\/(src|goldens)\/|tooling\/eval\/inbox)/.test(file);
      const duplicates = file === "tooling/eval/duplicates.ts";
      const recurring = /^(packages\/recurring\/(src|goldens)\/|tooling\/eval\/recurring\.)/.test(
        file,
      );
      if (!inbox && !duplicates && !recurring && !isSourceFile(file)) continue;
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [file],
        allTestFiles,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages,
      });
      if (verdict.mode === "error") uncovered.push(file);
      if (!inbox && !duplicates && !recurring) continue;
      expect(verdict.mode, file).toBe("affected");
      if (verdict.mode !== "affected") continue;
      if (recurring) {
        expect(verdict.unitFiles, file).toContain("tooling/eval/recurring.test.ts");
        if (file.startsWith("packages/recurring/src/")) {
          expect(verdict.unitFiles, file).toContain("packages/recurring/src/detect.test.ts");
          expect(verdict.unitFiles, file).toContain("packages/recurring/src/purity.test.ts");
        }
        continue;
      }
      if (duplicates) {
        expect(verdict.unitFiles, file).toContain("packages/matching/src/dedup.test.ts");
        continue;
      }
      if (file.startsWith("packages/inbox/src/")) {
        expect(verdict.unitFiles, file).toContain("packages/inbox/src/score.test.ts");
      }
      if (file !== "packages/inbox/src/score.test.ts") {
        expect(verdict.unitFiles, file).toContain("tooling/eval/inbox.test.ts");
      }
    }
    expect(uncovered).toEqual([]);
  });

  test.each([
    ["packages/matching/src/dedup.ts", "packages/matching/src/purity.test.ts"],
    ["packages/matching/goldens/dedup/goldens.json", "packages/matching/src/dedup.test.ts"],
    ["packages/matching/goldens/dedup/thresholds.json", "packages/matching/src/dedup.test.ts"],
    ["packages/ledger/goldens/transfers/goldens.json", "packages/ledger/src/transfers.test.ts"],
    ["packages/ledger/goldens/transfers/thresholds.json", "packages/ledger/src/transfers.test.ts"],
    ["packages/import/goldens/monzo.rows.json", "packages/ledger/src/transfers.test.ts"],
    ["packages/import/goldens/monzo.rows.json", "packages/matching/src/dedup.test.ts"],
    ["packages/import/goldens/amex-uk.rows.json", "packages/ledger/src/transfers.test.ts"],
    ["packages/import/goldens/amex-uk.rows.json", "packages/matching/src/dedup.test.ts"],
  ] as const)("[control:P8-CI] a change to %s selects %s", (changed, suite) => {
    const verdict = selectAffectedTests({
      event: "pull_request",
      changedFiles: [changed],
      allTestFiles: discoverRunnableTestFiles(ROOT),
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: new Map([
        ["packages/matching/src/dedup.ts", new Set(["packages/matching/src/dedup.test.ts"])],
      ]),
      workspacePackages: discoverWorkspacePackages(ROOT),
    });
    expect(verdict.mode).toBe("affected");
    if (verdict.mode === "affected") expect(verdict.unitFiles).toContain(suite);
  });

  test.each([
    "packages/ledger/goldens/sankey/goldens.json",
    "packages/ledger/goldens/transfers/goldens.json",
    "packages/import/goldens/monzo.rows.json",
    "packages/import/goldens/revolut.rows.json",
  ])("[control:P10-CI] %s selects the Sankey replay", (changed) => {
    const verdict = selectAffectedTests({
      event: "pull_request",
      changedFiles: [changed],
      allTestFiles: discoverRunnableTestFiles(ROOT),
      fullRunGlobs: FULL_GLOBS,
      reverseGraph: new Map(),
      workspacePackages: discoverWorkspacePackages(ROOT),
    });
    expect(verdict.mode).toBe("affected");
    if (verdict.mode === "affected")
      expect(verdict.unitFiles).toContain("packages/ledger/src/sankey.test.ts");
  });

  test("[control:S7-SELECT] each CSV smoke input selects the fixture suite on its own", () => {
    const files = discoverTrackedFiles(ROOT).filter((file) => file.startsWith("packages/e2e/"));
    const workspacePackages = discoverWorkspacePackages(ROOT);
    const reverseGraph = buildReverseImportGraph(
      files,
      (file) => readFileSync(join(ROOT, file), "utf8"),
      workspacePackages,
    );
    const allTestFiles = discoverRunnableTestFiles(ROOT);
    const helpers = files.filter(
      (file) => file.startsWith("packages/e2e/src/") && file.endsWith(".ts"),
    );
    expect(helpers).toContain("packages/e2e/src/login.ts");
    for (const changed of ["packages/e2e/sankey.spec.ts", ...helpers]) {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [changed],
        allTestFiles,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages,
      });
      expect(verdict.mode).toBe("affected");
      if (verdict.mode === "affected")
        expect(verdict.unitFiles).toContain("packages/e2e/sankey.test.ts");
    }
  });

  test("selects the purity test of packages/categories for a change to any of its source files", () => {
    const purityTest = "packages/categories/src/purity.test.ts";
    const allTestFiles = discoverRunnableTestFiles(ROOT);
    const reverseGraph = buildReverseImportGraph(
      discoverTrackedFiles(ROOT),
      (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : ""),
      discoverWorkspacePackages(ROOT),
    );
    const selectsPurityTest = (changedFile: string) => {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [changedFile],
        allTestFiles,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages: discoverWorkspacePackages(ROOT),
      });
      return verdict.mode === "affected" && verdict.unitFiles.includes(purityTest);
    };

    expect(selectsPurityTest("packages/categories/src/colour.ts")).toBe(true);
    expect(selectsPurityTest("packages/categories/src/tree.ts")).toBe(true);
    expect(selectsPurityTest("packages/cache/src/lru.ts")).toBe(false);
  });

  test("groups --run-local test execution into each owning workspace so package bunfig preloads apply", () => {
    const workspaceDirs = discoverWorkspacePackages(ROOT).map((pkg) => pkg.dir);
    const dashboardTest = "apps/dashboard/src/app/[locale]/layout.test.ts";
    const commands = buildLocalRunCommands(
      ROOT,
      [dashboardTest, "tooling/boundaries.test.ts"],
      workspaceDirs,
    );
    expect(commands).toEqual([
      {
        cwd: resolve(ROOT, "apps/dashboard"),
        workspaceDir: "apps/dashboard",
        args: ["test", "./src/app/[locale]/layout.test.ts"],
      },
      {
        cwd: resolve(ROOT, "tooling"),
        workspaceDir: "tooling",
        args: ["test", "./boundaries.test.ts"],
      },
    ]);
    expect(runLocalAffectedTests(ROOT, [dashboardTest], workspaceDirs)).toBe(0);
  });

  test("selects the purity test of @sumdoor/llm for each change under its src, since it bundles the files and imports none", () => {
    const tracked = discoverTrackedFiles(ROOT);
    const workspacePackages = discoverWorkspacePackages(ROOT);
    const reverseGraph = buildReverseImportGraph(
      tracked,
      (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : ""),
      workspacePackages,
    );
    const purityIsSelectedFor = (changedFile: string) => {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [changedFile],
        allTestFiles: discoverRunnableTestFiles(ROOT),
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages,
      });
      return (
        verdict.mode === "affected" && verdict.unitFiles.includes("packages/llm/src/purity.test.ts")
      );
    };
    expect(
      [
        "packages/llm/src/request.ts",
        "packages/llm/src/gateway.ts",
        "packages/cache/src/index.ts",
      ].filter(purityIsSelectedFor),
    ).toEqual(["packages/llm/src/request.ts", "packages/llm/src/gateway.ts"]);
  });

  test("maps Fly manifests and filesystem-read snapshots/configs to their owning tests", () => {
    const tracked = discoverTrackedFiles(ROOT);
    const workspacePackages = discoverWorkspacePackages(ROOT);
    const allTestFiles = discoverRunnableTestFiles(ROOT);
    const reverseGraph = buildReverseImportGraph(
      tracked,
      (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : ""),
      workspacePackages,
    );

    for (const flyManifest of ["apps/api/fly.toml", "apps/api/fly.preview.toml"]) {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [flyManifest],
        allTestFiles,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages,
      });
      expect(verdict.mode).toBe("affected");
      if (verdict.mode === "affected") {
        expect(verdict.dbFiles).toContain("apps/api/src/__tests__/logger-redaction.test.ts");
        expect(verdict.unitFiles).toContain("tooling/scripts/production-migrate.test.ts");
      }
    }

    for (const deployInput of ["apps/api/Dockerfile", "apps/api/src/services/fx/jobs/daily.ts"]) {
      const verdict = selectAffectedTests({
        event: "pull_request",
        changedFiles: [deployInput],
        allTestFiles,
        fullRunGlobs: FULL_GLOBS,
        reverseGraph,
        workspacePackages,
      });
      expect(verdict.mode).toBe("affected");
      if (verdict.mode === "affected") {
        expect(verdict.unitFiles).toContain("tooling/ci/deploy-filters.test.ts");
      }
    }

    const certVerdict = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["packages/db/certs/supabase-prod-ca-2021.crt"],
      allTestFiles,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph,
      workspacePackages,
    });
    expect(certVerdict.mode).toBe("affected");
    if (certVerdict.mode === "affected") {
      expect(certVerdict.dbFiles).toContain("packages/db/src/client.test.ts");
    }

    const localesVerdict = selectAffectedTests({
      event: "pull_request",
      changedFiles: ["packages/i18n/locales.json"],
      allTestFiles,
      fullRunGlobs: FULL_GLOBS,
      reverseGraph,
      workspacePackages,
    });
    expect(localesVerdict.mode).toBe("affected");
    if (localesVerdict.mode === "affected") {
      expect(localesVerdict.dbFiles).toContain("tooling/seed-reference.test.ts");
    }

    const wildcardFiles: Record<string, string> = {
      "packages/widgets/src/chart/chart.ts": "export const c = 1;\n",
      "apps/api/src/use.test.ts": 'import "@sumdoor/widgets/chart";\n',
    };
    const wildcardGraph = buildReverseImportGraph(
      Object.keys(wildcardFiles),
      (file) => wildcardFiles[file] ?? "",
      [
        { name: "@sumdoor/widgets", dir: "packages/widgets", exports: { "./*": "./src/*/*.ts" } },
        { name: "@sumdoor/api", dir: "apps/api" },
      ],
    );
    expect(wildcardGraph.get("packages/widgets/src/chart/chart.ts")).toEqual(
      new Set(["apps/api/src/use.test.ts"]),
    );
  });
});
