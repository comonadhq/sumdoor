import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  checkRepositoryRuntimeDeps,
  REPO_ROOT,
  verifyWorkspaceRuntimeDeps,
  type WorkspaceRuntimeInput,
} from "./runtime-deps";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function plantRepo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "sumdoor-runtime-deps-"));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return root;
}

function singleWorkspace(
  input: Partial<WorkspaceRuntimeInput> & { readonly files: WorkspaceRuntimeInput["files"] },
): WorkspaceRuntimeInput {
  return {
    workspaceDir: input.workspaceDir ?? "packages/sample",
    manifest: input.manifest ?? {
      name: "@sumdoor/sample",
      dependencies: { "declared-pkg": "1.0.0" },
      peerDependencies: { "peer-pkg": "1.0.0" },
      devDependencies: { "dev-only-pkg": "1.0.0", "@scope/dev-pkg": "1.0.0" },
    },
    files: input.files,
    pathAliases: input.pathAliases,
  };
}

const LOAD_DEV = 'load("dev-only-pkg")';
const DEV_ONLY = [["dev_dependency_only", "dev-only-pkg"]];

function violationsForSource(
  content: string,
  overrides: Partial<Omit<WorkspaceRuntimeInput, "files">> = {},
  fileName = "case.ts",
): (string | undefined)[][] {
  const workspace = singleWorkspace({
    ...overrides,
    files: [{ path: `packages/sample/src/${fileName}`, content }],
  });
  const verdict = verifyWorkspaceRuntimeDeps([workspace]);
  return verdict.ok ? [] : verdict.violations.map((v) => [v.kind, v.packageName]);
}

function undeclaredAliasSpecifiers(
  files: Readonly<Record<string, string>>,
): (string | undefined)[] {
  const verdict = checkRepositoryRuntimeDeps(
    plantRepo({
      "packages/app/package.json": JSON.stringify({ name: "@sumdoor/app", dependencies: {} }),
      ...files,
    }),
  );
  if (verdict.ok) return [];
  expect(new Set(verdict.violations.map((v) => v.kind))).toEqual(
    new Set(["undeclared_dependency"]),
  );
  return verdict.violations.map((v) => v.specifier);
}

function tsconfigText(config: {
  readonly extends?: string | readonly string[];
  readonly paths?: Readonly<Record<string, readonly string[]>> | null;
}): string {
  const compilerOptions = "paths" in config ? { paths: config.paths } : {};
  return JSON.stringify({ extends: config.extends, compilerOptions });
}

describe("runtime dependencies on the real repository", () => {
  test("[control:S621-REAL-REPO] every non-test runtime import under apps/*/src and packages/*/src is declared in dependencies or peerDependencies", () => {
    const verdict = checkRepositoryRuntimeDeps(REPO_ROOT);
    expect(verdict).toEqual({ ok: true });
  });

  test("[control:S621-I18N-ZOD-DEP] packages/i18n/package.json declares zod in dependencies and not devDependencies or peerDependencies", () => {
    const raw: unknown = JSON.parse(
      readFileSync(join(REPO_ROOT, "packages/i18n/package.json"), "utf8"),
    );
    expect(typeof raw === "object" && raw !== null && !Array.isArray(raw)).toBe(true);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
    const readMapField = (section: string): unknown => {
      const map: unknown = Reflect.get(raw, section);
      if (typeof map !== "object" || map === null || Array.isArray(map)) return undefined;
      return Reflect.get(map, "zod");
    };
    const depZod = readMapField("dependencies");
    expect(typeof depZod).toBe("string");
    expect(typeof depZod === "string" ? depZod.length : 0).toBeGreaterThan(0);
    expect(readMapField("devDependencies")).toBeUndefined();
    expect(readMapField("peerDependencies")).toBeUndefined();
  });
});

describe("runtime dependencies, planted negative controls", () => {
  test("[control:S621-DEV-STATIC] rejects a static value import whose package is only in devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/schema.ts",
            content: 'import { z } from "dev-only-pkg";\nexport const s = z;\n',
          },
        ],
      }),
    ]);

    expect(verdict).toEqual({
      ok: false,
      violations: [
        {
          kind: "dev_dependency_only",
          workspaceDir: "packages/sample",
          file: "packages/sample/src/schema.ts",
          specifier: "dev-only-pkg",
          packageName: "dev-only-pkg",
          message:
            'packages/sample/src/schema.ts: runtime import "dev-only-pkg" resolves to "dev-only-pkg", which is declared only in packages/sample/package.json devDependencies',
        },
      ],
    });
  });

  test("[control:S621-DEV-SIDE-EFFECT] rejects a side-effect import and a mixed type/value import from devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/init.ts",
            content:
              'import "dev-only-pkg";\nimport { type Foo, bar } from "@scope/dev-pkg";\nexport const x = bar;\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }
  });

  test("[control:S621-DEV-DYNAMIC] rejects a dynamic import() whose package is only in devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/lazy.ts",
            content:
              'export const load = async (flag: boolean) => import(flag ? "dev-only-pkg" : `@scope/dev-pkg/sub`);\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }
  });

  test("[control:S621-DEV-REEXPORT] rejects a named value re-export from devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/reexport.ts",
            content: 'export { type OnlyType, runtimeValue } from "dev-only-pkg";\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }
  });

  test("[control:S621-DEV-STAR-REEXPORT] rejects export * from devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/star.ts",
            content: 'export * from "dev-only-pkg";\nexport * as ns from "@scope/dev-pkg";\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }
  });

  test("[control:S621-DEV-SUBPATH] normalizes subpath imports to the root package name", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/subpath.ts",
            content: 'import { v4 } from "dev-only-pkg/v4/extra";\nexport const value = v4;\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations).toHaveLength(1);
      expect(verdict.violations[0]?.kind).toBe("dev_dependency_only");
      expect(verdict.violations[0]?.packageName).toBe("dev-only-pkg");
    }
  });

  test("[control:S621-DEV-SCOPED] normalizes scoped subpath imports to @scope/name", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/scoped.ts",
            content:
              'import { helper } from "@scope/dev-pkg/deep/entry";\nexport const h = helper;\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations).toHaveLength(1);
      expect(verdict.violations[0]?.kind).toBe("dev_dependency_only");
      expect(verdict.violations[0]?.packageName).toBe("@scope/dev-pkg");
    }
  });

  test("[control:S621-DEV-REQUIRE] rejects CommonJS require() and import = require() from devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/cjs.ts",
            content:
              'import legacy = require("@scope/dev-pkg");\nconst loaded = require("dev-only-pkg");\nexport const out = [legacy, loaded];\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }
  });

  test("[control:S621-UNDECLARED] rejects an undeclared package import", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "apps/api/src/boot.ts",
            content: 'import { missing } from "ghost-pkg";\nexport const m = missing;\n',
          },
        ],
        workspaceDir: "apps/api",
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations).toHaveLength(1);
      expect(verdict.violations[0]?.kind).toBe("undeclared_dependency");
      expect(verdict.violations[0]?.packageName).toBe("ghost-pkg");
    }
  });

  test("[control:S621-VIRTUAL-WRONG-WS] rejects fumadocs-mdx:collections outside apps/docs", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        workspaceDir: "apps/api",
        files: [
          {
            path: "apps/api/src/docs-leak.ts",
            content:
              'import { docs } from "fumadocs-mdx:collections/server";\nexport const d = docs;\n',
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations).toHaveLength(1);
      expect(verdict.violations[0]?.kind).toBe("undeclared_dependency");
    }
  });

  test("[control:S621-DEV-CONST-BINDING] resolves local const string bindings for dynamic import and require", () => {
    const badVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/const-dyn.ts",
            content: [
              'const pkg = "dev-only-pkg";',
              'const scoped = "@scope/dev-pkg" as const;',
              "const nested = `${scoped}/sub`;",
              "export const loadA = async () => import(pkg);",
              "export const loadB = () => require(nested);",
            ].join("\n"),
          },
        ],
      }),
    ]);

    expect(badVerdict.ok).toBe(false);
    if (!badVerdict.ok) {
      expect(badVerdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }

    const okVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/const-ok.ts",
            content: [
              'const pkg = "declared-pkg";',
              "export const load = async () => import(pkg);",
            ].join("\n"),
          },
        ],
      }),
    ]);
    expect(okVerdict).toEqual({ ok: true });
  });

  test("[control:S621-DEV-TEMPLATE-SUBPATH] resolves template literals whose leading quasi identifies a package or subpath", () => {
    const badVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/template-subpath.ts",
            content: [
              "export const loadA = async (part: string) => import(`dev-only-pkg/${part}`);",
              "export const loadB = async (part: string) => import(`@scope/dev-pkg/${part}`);",
            ].join("\n"),
          },
        ],
      }),
    ]);

    expect(badVerdict.ok).toBe(false);
    if (!badVerdict.ok) {
      expect(badVerdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
      ]);
    }

    const okVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/template-ok.ts",
            content: [
              "export const loadPkg = async (part: string) => import(`declared-pkg/${part}`);",
              "export const loadRel = async (part: string) => import(`./locales/${part}.json`);",
            ].join("\n"),
          },
        ],
      }),
    ]);
    expect(okVerdict).toEqual({ ok: true });
  });

  test("[control:S621-DYNAMIC-UNRESOLVABLE] rejects unresolvable dynamic import, require, and import.meta.require expressions", () => {
    const cases: readonly { readonly name: string; readonly content: string }[] = [
      {
        name: "param-import",
        content: "export const load = async (pkg: string) => import(pkg);\n",
      },
      {
        name: "incomplete-unscoped-template",
        content: "export const load = async (part: string) => import(`dev-only-${part}`);\n",
      },
      {
        name: "incomplete-scoped-template",
        content: "export const load = async (part: string) => import(`@scope/${part}`);\n",
      },
      {
        name: "mutable-let",
        content:
          'let pkg = "declared-pkg";\npkg = "dev-only-pkg";\nexport const load = async () => import(pkg);\n',
      },
      {
        name: "call-require",
        content: "export const load = (getPkg: () => string) => require(getPkg());\n",
      },
      {
        name: "dynamic-meta-require",
        content: "export const load = (pkg: string) => import.meta.require(pkg);\n",
      },
    ];

    for (const c of cases) {
      const verdict = verifyWorkspaceRuntimeDeps([
        singleWorkspace({
          files: [{ path: `packages/sample/src/${c.name}.ts`, content: c.content }],
        }),
      ]);
      expect(verdict.ok, c.name).toBe(false);
      if (!verdict.ok) {
        expect(
          verdict.violations.some((v) => v.kind === "dynamic_specifier"),
          `${c.name}: ${JSON.stringify(verdict.violations)}`,
        ).toBe(true);
      }
    }
  });

  test("[control:S621-DEV-IMPORT-META-REQUIRE] detects import.meta.require and import.meta?.require as runtime loaders", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/meta-require.ts",
            content: [
              'const pkg = "ghost-pkg";',
              "const { require: loadMeta } = import.meta;",
              'export const a = import.meta.require("dev-only-pkg");',
              'export const b = import.meta?.require("@scope/dev-pkg/entry");',
              "export const c = import.meta.require?.(pkg);",
              'export const d = loadMeta("ghost-pkg-2");',
            ].join("\n"),
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "@scope/dev-pkg"],
        ["dev_dependency_only", "dev-only-pkg"],
        ["undeclared_dependency", "ghost-pkg"],
        ["undeclared_dependency", "ghost-pkg-2"],
      ]);
    }
  });

  test("[control:S621-COMMONJS-FILES] parses CommonJS .cjs and .cts files with top-level return and enforces require checks", () => {
    const okVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/entry.cjs",
            content: [
              '"use strict";',
              "if (process.env.SKIP) return;",
              'const ok = require("declared-pkg");',
              "module.exports = ok;",
            ].join("\n"),
          },
        ],
      }),
    ]);
    expect(okVerdict).toEqual({ ok: true });

    const badVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/bad.cjs",
            content: [
              '"use strict";',
              "if (process.env.SKIP) return;",
              'const bad = require("dev-only-pkg");',
              "module.exports = bad;",
            ].join("\n"),
          },
          {
            path: "packages/sample/src/bad.cts",
            content: [
              "if (!process.env.RUN) return;",
              'import legacy = require("@scope/dev-pkg");',
              "export = legacy;",
            ].join("\n"),
          },
        ],
      }),
    ]);

    expect(badVerdict.ok).toBe(false);
    if (!badVerdict.ok) {
      expect(badVerdict.violations.map((v) => [v.kind, v.file, v.packageName])).toEqual([
        ["dev_dependency_only", "packages/sample/src/bad.cjs", "dev-only-pkg"],
        ["dev_dependency_only", "packages/sample/src/bad.cts", "@scope/dev-pkg"],
      ]);
    }
  });

  test("[control:S621-BARE-BUILTIN-PREFIX] treats a dynamic prefix below a bare built-in name as an external package", () => {
    const content = [
      'export const a = async (part: string) => import("buffer/" + part);',
      "export const b = (part: string) => require(`punycode/${part}`);",
      'const base = "string_decoder/";',
      "export const c = async (part: string) => import(base + part);",
      'export const d = async () => import("buffer/index.js");',
    ].join("\n");
    expect(violationsForSource(content)).toEqual([
      ["undeclared_dependency", "buffer"],
      ["undeclared_dependency", "buffer"],
      ["undeclared_dependency", "punycode"],
      ["undeclared_dependency", "string_decoder"],
    ]);
    expect(
      violationsForSource('export const a = async (part: string) => import("buffer/" + part);', {
        manifest: { devDependencies: { buffer: "6.0.3" } },
      }),
    ).toEqual([["dev_dependency_only", "buffer"]]);

    const queries = [
      "export const a = async (part: string) => import(`buffer?${part}`);",
      'export const b = async () => import("punycode?raw");',
    ].join("\n");
    expect(violationsForSource(queries)).toEqual([
      ["undeclared_dependency", "punycode"],
      ["undeclared_dependency", "buffer"],
    ]);

    const packages = { buffer: "6.0.3", punycode: "2.3.1", string_decoder: "1.3.0" };
    expect(violationsForSource(content, { manifest: { dependencies: packages } })).toEqual([]);
    expect(violationsForSource(content, { manifest: { peerDependencies: packages } })).toEqual([]);
    expect(violationsForSource(queries, { manifest: { dependencies: packages } })).toEqual([]);

    const builtins = [
      'export const a = async (part: string) => import("node:fs/" + part);',
      "export const b = async (part: string) => import(`node:${part}`);",
      "export const c = (part: string) => require(`bun:${part}`);",
      "export const e = async (part: string) => import(`node:fs?${part}`);",
      'export const d = async () => [import("buffer"), import("fs/promises"), import("path/posix")];',
    ].join("\n");
    expect(violationsForSource(builtins)).toEqual([]);
  });

  test("[control:S621-DEV-IMPORT-META-DESTRUCTURE] tracks import.meta.require through every static destructuring key", () => {
    const cases: readonly string[] = [
      `const { "require": load } = import.meta; export const v = ${LOAD_DEV};`,
      `const { ["require"]: load } = import.meta; export const v = ${LOAD_DEV};`,
      `const { [\`require\`]: load } = import.meta; export const v = ${LOAD_DEV};`,
      `const key = "require"; const { [key]: load } = import.meta; export const v = ${LOAD_DEV};`,
      `const { require: load } = import.meta; export const v = ${LOAD_DEV};`,
      `const { "require": load = null } = import.meta; export const v = ${LOAD_DEV};`,
      `let { "require": load } = import.meta; export const v = ${LOAD_DEV};`,
      `export function f() { if (true) { var { "require": load } = import.meta; } return ${LOAD_DEV}; }`,
      'const key = process.env.KEY ? "require" : "url"; export const v = import.meta[key]("dev-only-pkg");',
      `const meta = import.meta; const { "require": load } = meta; export const v = ${LOAD_DEV};`,
      `export function f({ "require": load } = import.meta) { return ${LOAD_DEV}; }`,
    ];
    for (const content of cases) {
      expect(violationsForSource(content), content).toEqual(DEV_ONLY);
    }

    const otherKeys = [
      'const { "url": load, ["dir"]: other } = import.meta;',
      'export const v = [load("dev-only-pkg"), other("dev-only-pkg")];',
    ].join("\n");
    expect(violationsForSource(otherKeys)).toEqual([]);
  });

  test("[control:S621-DEV-CREATE-REQUIRE] tracks createRequire from node:module and module as a runtime loader", () => {
    const viaLoad = (setup: string): string => `${setup}\nexport const v = ${LOAD_DEV};`;
    const cases: readonly string[] = [
      'import { createRequire } from "node:module"; export const v = createRequire(import.meta.url)("dev-only-pkg");',
      'import { createRequire } from "module"; export const v = createRequire(import.meta.url)?.("dev-only-pkg/sub");',
      'import * as mod from "node:module"; export const v = mod.createRequire(import.meta.url)("dev-only-pkg");',
      'import { createRequire } from "node:module"; const require = createRequire(import.meta.url); export const v = require("dev-only-pkg");',
      'const { createRequire } = require("node:module"); export const v = createRequire(__filename)("dev-only-pkg");',
      'import * as mod from "node:module"; export const v = (0, mod.createRequire)(import.meta.url)("dev-only-pkg");',
      ...[
        'import { createRequire } from "node:module"; const load = createRequire(import.meta.url);',
        'import { createRequire } from "node:module"; let load = createRequire(import.meta.url);',
        'import { createRequire } from "node:module"; var load = createRequire(import.meta.url);',
        'import { createRequire } from "node:module"; const load = createRequire(import.meta.url) as (id: string) => unknown;',
        'import { createRequire } from "node:module"; const first = createRequire(import.meta.url); const load = first;',
        'import { createRequire as make } from "node:module"; const load = make(import.meta.url);',
        'import { "createRequire" as make } from "module"; const load = make(import.meta.url);',
        'import * as mod from "module"; const load = mod["createRequire"](import.meta.url);',
        'import * as mod from "node:module"; const load = mod.default.createRequire(import.meta.url);',
        'import Module from "node:module"; const load = Module.createRequire(import.meta.url);',
        'import { default as Module } from "module"; const load = Module.createRequire(import.meta.url);',
        'import { Module } from "node:module"; const load = Module.createRequire(import.meta.url);',
        'import Module from "node:module"; const { createRequire: make } = Module; const load = make(import.meta.url);',
        'import Module from "node:module"; const { "createRequire": make } = Module; const load = make(import.meta.url);',
        'import * as mod from "node:module"; const { builtinModules, ...rest } = mod; const load = rest.createRequire(import.meta.url);',
        'import mod = require("node:module"); const load = mod.createRequire(import.meta.url);',
        'import mod = require("module"); import make = mod.createRequire; const load = make(import.meta.url);',
        'const { createRequire } = await import("node:module"); const load = createRequire(import.meta.url);',
        'const { default: { createRequire } } = await import("node:module"); const load = createRequire(import.meta.url);',
        'const { createRequire } = import.meta.require("module"); const load = createRequire(import.meta.url);',
        'import { createRequire } from "node:module"; const load = typeof require === "function" ? require : createRequire(import.meta.url);',
        'import { createRequire } from "node:module"; const load = globalThis.load ?? createRequire(import.meta.url);',
        'import { createRequire } from "node:module"; const load = createRequire(import.meta.url) ?? globalThis.load;',
        'import { createRequire } from "node:module"; const load = process.env.LOAD ? createRequire(import.meta.url) : null;',
        'import { createRequire } from "node:module"; const load = process.env.LOAD ? null : createRequire(import.meta.url);',
        'const { createRequire } = await import(process.versions.bun ? "module" : "node:module"); const load = createRequire(import.meta.url);',
      ].map(viaLoad),
      `import { createRequire } from "node:module"; export function f(load = createRequire(import.meta.url)) { return ${LOAD_DEV}; }`,
      `import { createRequire } from "node:module"; export function f(load = createRequire(import.meta.url)) { var load; return ${LOAD_DEV}; }`,
      'import Module from "node:module"; export function f(make = Module) { var { createRequire: make } = Module; return make(import.meta.url)("dev-only-pkg"); }',
      'import { createRequire } from "node:module"; export function f(load = createRequire) { var load = load("./base.cjs"); return load("dev-only-pkg"); }',
      'import * as mod from "node:module"; const { helper: make = mod } = globalThis; export const v = make.createRequire(import.meta.url)("dev-only-pkg");',
      `import { createRequire } from "node:module"; export function f() { try { var load = createRequire(import.meta.url); } catch {} return ${LOAD_DEV}; }`,
      `import { createRequire } from "node:module"; export function f(k: number) { switch (k) { case 1: const req = createRequire("x"); var load = req; } return ${LOAD_DEV}; }`,
      `export function f() { for (let req = require, i = 0; i < 1; i += 1) { var load = req; } return ${LOAD_DEV}; }`,
      `export function f() { try { g(); } catch ({ req = require }: any) { var load = req; } return ${LOAD_DEV}; }`,
      `export function f() { var load = require; function load() {} return ${LOAD_DEV}; }`,
      `export function f(load = require) { { function load(x: string) { return x; } } return ${LOAD_DEV}; }`,
      `export function f(load = require) { declare function load(x: string): string; return ${LOAD_DEV}; }`,
      `export function f(load = require) { function load(x: string): string; return ${LOAD_DEV}; }`,
      `export function f(load = require) { type load = string; return ${LOAD_DEV}; }`,
      `export function f(load = require) { interface load {} return ${LOAD_DEV}; }`,
      `export function f(load = require) { namespace load { export type A = 1; } return ${LOAD_DEV}; }`,
      `export function f(load = require, run = () => ${LOAD_DEV}) { function load(x: string) { return x; } return [run(), load]; }`,
      `export function f(load = (x: string) => x) { function load(x: string) { return x; } var load: any = require; return ${LOAD_DEV}; }`,
      'import * as mod from "node:module"; for (const _ of [1, 2]) { var a: any = b ?? mod; var b: any = a.createRequire; } a("./x.cjs")("dev-only-pkg");',
    ];
    for (const content of cases) {
      expect(violationsForSource(content), content).toEqual(DEV_ONLY);
    }

    const importLoader = 'import { createRequire } from "node:module";';
    const dynamicCases: readonly string[] = [
      `${importLoader} export const f = (id: string) => createRequire(import.meta.url)(id);`,
      `${importLoader} const load = createRequire(import.meta.url); export const f = (id: string) => load(id);`,
      `${importLoader} const load = createRequire(import.meta.url); export const v = load();`,
    ];
    for (const content of dynamicCases) {
      expect(violationsForSource(content), content).toEqual([["dynamic_specifier", undefined]]);
    }
  });

  test("invalid lexical redeclarations in the function body cannot hide a loader parameter", () => {
    const declarations = [
      "const load = (x: string) => x;",
      "let load = (x: string) => x;",
      "class load {}",
    ];
    const violations = declarations.map((declaration) =>
      violationsForSource(
        `export function f(load = require) { ${declaration} return ${LOAD_DEV}; }`,
      ),
    );
    expect(violations).toEqual([DEV_ONLY, DEV_ONLY, DEV_ONLY]);
  });

  test("[control:S621-DEV-PARAM-DEFAULT] resolves a parameter default before later parameters and function-body bindings", () => {
    const cases: readonly string[] = [
      'export function f(x = require("dev-only-pkg")) { var require = (s: string) => s; return [x, require]; }',
      'export function f(x = require("dev-only-pkg")) { if (x) { var require = (s: string) => s; } return [x, require]; }',
      'export function f(x = require("dev-only-pkg")) { const require = (s: string) => s; return [x, require]; }',
      'export function f(x = require("dev-only-pkg")) { function require(s: string) { return s; } return [x, require]; }',
      'export function f(x = require("dev-only-pkg"), require = (s: string) => s) { return [x, require]; }',
      'export const f = (x = require("dev-only-pkg"), require = (s: string) => s) => [x, require];',
      'export const f = function (x = require("dev-only-pkg"), ...require: string[]) { return [x, require]; };',
      'export function f({ x = require("dev-only-pkg"), require }: Shape) { return [x, require]; } interface Shape { x?: unknown; require: unknown }',
      'export function f({ [require("dev-only-pkg")]: x, require }: Shape) { return [x, require]; } type Shape = Record<string, unknown>;',
      'export function f([x = require("dev-only-pkg"), require]: unknown[]) { return [x, require]; }',
      'export class A { m(x = require("dev-only-pkg"), require = 1) { return [x, require]; } }',
      'export class A { constructor(private x = require("dev-only-pkg"), public require = 1) {} }',
      'import { createRequire } from "node:module"; export function f(x = createRequire(import.meta.url)("dev-only-pkg")) { var createRequire = 1; return [x, createRequire]; }',
      `import { createRequire } from "node:module"; export function f(load = createRequire(import.meta.url)) { var createRequire = 1; return [${LOAD_DEV}, createRequire]; }`,
      `export function f(run = () => ${LOAD_DEV}, load = require) { return run(); }`,
      'export function f(run = () => require("dev-only-pkg")) { var require = (s: string) => s; return [run(), require]; }',
      'export class A { constructor(@Inject(require("dev-only-pkg")) private require: unknown) {} }',
    ];
    for (const content of cases) {
      expect(violationsForSource(content), content).toEqual(DEV_ONLY);
    }

    const laterParameterCases: readonly string[] = [
      'const id = "declared-pkg"; export function f(run = () => import(id), id = "dev-only-pkg") { return run(); }',
      'const id = "declared-pkg"; export function f({ run = () => import(id), id }: any) { return run(); }',
      'const id = "declared-pkg"; export const f = (run = () => import(id), ...id: string[]) => run();',
      'const id = "declared-pkg"; export function f(C = class { go() { return import(id); } }, id = "x") { return new C().go(); }',
      'const id = "declared-pkg"; export function f(C = class { v = import(id); }, id = "x") { return new C().v; }',
      'const id = "declared-pkg"; export class A { constructor(public run = () => import(id), private id: string) {} }',
      'export const f = (names: string[]) => { const [id = "declared-pkg"] = names; return import(id); };',
    ];
    for (const content of laterParameterCases) {
      expect(violationsForSource(content), content).toEqual([["dynamic_specifier", undefined]]);
    }
  });

  test("[control:S621-TSCONFIG-PATHS-REPLACED] rejects aliases that TypeScript drops when a later config replaces compilerOptions.paths", () => {
    const base = tsconfigText({ paths: { "@base/*": ["./src/base/*"] } });
    const other = tsconfigText({ paths: { "@other/*": ["./src/other/*"] } });
    const source = [
      'import { a } from "@base/a";',
      'import { b } from "@other/b";',
      'import { c } from "@own/c";',
      "export const all = [a, b, c];",
    ].join("\n");
    const cases: readonly {
      readonly name: string;
      readonly files: Readonly<Record<string, string>>;
      readonly rejected: readonly string[];
    }[] = [
      {
        name: "child paths replace parent paths",
        files: {
          "tsconfig.json": tsconfigText({
            extends: "./base.json",
            paths: { "@own/*": ["./src/own/*"] },
          }),
        },
        rejected: ["@base/a", "@other/b"],
      },
      {
        name: "empty child paths clear parent paths",
        files: { "tsconfig.json": tsconfigText({ extends: "./base.json", paths: {} }) },
        rejected: ["@base/a", "@other/b", "@own/c"],
      },
      {
        name: "null child paths clear parent paths",
        files: { "tsconfig.json": tsconfigText({ extends: "./base.json", paths: null }) },
        rejected: ["@base/a", "@other/b", "@own/c"],
      },
      {
        name: "a middle config replaces the paths of its parent",
        files: {
          "middle.json": tsconfigText({ extends: "./base.json", paths: {} }),
          "tsconfig.json": tsconfigText({ extends: "./middle.json" }),
        },
        rejected: ["@base/a", "@other/b", "@own/c"],
      },
      {
        name: "a later extends entry replaces an earlier one",
        files: { "tsconfig.json": tsconfigText({ extends: ["./base.json", "./other.json"] }) },
        rejected: ["@base/a", "@own/c"],
      },
      {
        name: "a later extends entry without paths keeps the earlier paths",
        files: {
          "plain.json": tsconfigText({}),
          "tsconfig.json": tsconfigText({ extends: ["./base.json", "./plain.json"] }),
        },
        rejected: ["@other/b", "@own/c"],
      },
      {
        name: "a later entry that reaches a shared parent again takes the paths of that parent",
        files: {
          "left.json": tsconfigText({ extends: "./base.json" }),
          "right.json": tsconfigText({ extends: "./base.json" }),
          "tsconfig.json": tsconfigText({
            extends: ["./left.json", "./other.json", "./right.json"],
          }),
        },
        rejected: ["@other/b", "@own/c"],
      },
      {
        name: "an extends cycle stops and keeps the paths outside the cycle",
        files: {
          "left.json": tsconfigText({
            extends: ["./tsconfig.json", "./right.json", "./base.json"],
          }),
          "right.json": tsconfigText({ extends: ["./tsconfig.json", "./left.json"] }),
          "tsconfig.json": tsconfigText({ extends: "./left.json" }),
        },
        rejected: ["@other/b", "@own/c"],
      },
      {
        name: "a deep diamond of configs reads each config once",
        files: {
          ...Object.fromEntries(
            Array.from({ length: 40 }, (_, level) => [
              `level-${level}.json`,
              tsconfigText({ extends: [`./level-${level + 1}`, `./level-${level + 1}.json`] }),
            ]),
          ),
          "level-40.json": base,
          "tsconfig.json": tsconfigText({ extends: "./level-0.json" }),
        },
        rejected: ["@other/b", "@own/c"],
      },
      {
        name: "a config with a byte order mark clears earlier paths",
        files: {
          "clear.json": `\uFEFF${tsconfigText({ paths: {} })}`,
          "tsconfig.json": tsconfigText({ extends: ["./base.json", "./clear.json"] }),
        },
        rejected: ["@base/a", "@other/b", "@own/c"],
      },
      {
        name: "a parent directory extends loads the tsconfig.json of that directory",
        files: {
          "../tsconfig.json": other,
          "../../packages.json": base,
          "tsconfig.json": tsconfigText({ extends: ["./base.json", ".."] }),
        },
        rejected: ["@base/a", "@own/c"],
      },
      {
        name: "a relative extends of a directory does not load its tsconfig.json",
        files: {
          "nested/tsconfig.json": base,
          "tsconfig.json": tsconfigText({ extends: "./nested" }),
        },
        rejected: ["@base/a", "@other/b", "@own/c"],
      },
    ];
    for (const { name, files, rejected } of cases) {
      const planted: Record<string, string> = {
        "packages/app/base.json": base,
        "packages/app/other.json": other,
        "packages/app/src/index.ts": source,
      };
      for (const [file, text] of Object.entries(files)) {
        planted[`packages/app/${file}`] = text;
      }
      expect(undeclaredAliasSpecifiers(planted), name).toEqual([...rejected]);
    }
  });

  test("[control:S621-TSCONFIG-PACKAGE-EXTENDS] resolves a package extends with the lookup rules of TypeScript", () => {
    const pathsFile = (alias: string): string =>
      tsconfigText({ paths: { [`@${alias}/*`]: ["./src/*"] } });
    const cases: readonly {
      readonly name: string;
      readonly extended: string;
      readonly files: Readonly<Record<string, string>>;
    }[] = [
      {
        name: "tsconfig field",
        extended: "cfg",
        files: {
          "node_modules/cfg/package.json": JSON.stringify({ tsconfig: "configs/main" }),
          "node_modules/cfg/configs/main.json": pathsFile("ok"),
          "node_modules/cfg/tsconfig.json": pathsFile("wrong"),
        },
      },
      {
        name: "export conditions",
        extended: "@scope/cfg/base.json",
        files: {
          "node_modules/@scope/cfg/package.json": JSON.stringify({
            exports: {
              "./base.json": {
                bun: "./bun.json",
                require: "./missing.json",
                types: "./types.json",
                default: "./base.json",
              },
            },
          }),
          "node_modules/@scope/cfg/types.json": pathsFile("ok"),
          "node_modules/@scope/cfg/bun.json": pathsFile("wrong"),
          "node_modules/@scope/cfg/base.json": pathsFile("wrong"),
        },
      },
      {
        name: "export pattern",
        extended: "cfg/strict/base",
        files: {
          "node_modules/cfg/package.json": JSON.stringify({
            exports: { "./strict/*": ["./dist/*.json"], "./*": "./*.json" },
          }),
          "node_modules/cfg/dist/base.json": pathsFile("ok"),
          "node_modules/cfg/strict/base.json": pathsFile("wrong"),
        },
      },
      ...[
        { "./*": "./broad/*", "./*.json": "./specific/*.json" },
        { "./*.json": "./specific/*.json", "./*": "./broad/*" },
        { "./*": "./broad/*", "./*.json": "./specific/*.json", "./*on": "./broad/*on" },
        { "./*base.json": "./specific/*base.json", "./*.json": "./broad/*.json" },
      ].map((exports) => ({
        name: `export patterns with equal prefixes: ${Object.keys(exports).join(", ")}`,
        extended: "cfg/base.json",
        files: {
          "node_modules/cfg/package.json": JSON.stringify({ exports }),
          "node_modules/cfg/specific/base.json": pathsFile("ok"),
          "node_modules/cfg/broad/base.json": pathsFile("wrong"),
        },
      })),
      {
        name: "export pattern with a longer prefix and a shorter suffix",
        extended: "cfg/strict/base.json",
        files: {
          "node_modules/cfg/package.json": JSON.stringify({
            exports: { "./*/base.json": "./broad/*.json", "./strict/*": "./specific/*" },
          }),
          "node_modules/cfg/specific/base.json": pathsFile("ok"),
          "node_modules/cfg/broad/strict.json": pathsFile("wrong"),
        },
      },
      {
        name: "an empty capture with no suffix",
        extended: "cfg/base",
        files: {
          "node_modules/cfg/package.json": JSON.stringify({
            exports: { "./base*": "./specific/base*.json", "./*": "./broad/*.json" },
          }),
          "node_modules/cfg/specific/base.json": pathsFile("ok"),
          "node_modules/cfg/broad/base.json": pathsFile("wrong"),
        },
      },
      {
        name: "a prefix and suffix cannot overlap",
        extended: "cfg/a",
        files: {
          "node_modules/cfg/package.json": JSON.stringify({
            exports: { "./a*a": "./broad/*a.json", "./*": "./specific/*.json" },
          }),
          "node_modules/cfg/specific/a.json": pathsFile("ok"),
          "node_modules/cfg/broad/a.json": pathsFile("wrong"),
        },
      },
      {
        name: "nearest copy without the config",
        extended: "cfg/base.json",
        files: {
          "packages/app/node_modules/cfg/package.json": JSON.stringify({
            exports: { "./other.json": "./base.json", "*.json": "./*.json" },
          }),
          "packages/app/node_modules/cfg/base.json": pathsFile("wrong"),
          "node_modules/cfg/package.json": JSON.stringify({ name: "cfg" }),
          "node_modules/cfg/base.json": pathsFile("ok"),
        },
      },
      {
        name: "package with a built-in name",
        extended: "util",
        files: {
          "node_modules/util/package.json": JSON.stringify({ exports: "./tsconfig.json" }),
          "node_modules/util/tsconfig.json": pathsFile("ok"),
        },
      },
      {
        name: "self reference",
        extended: "../cfg/bun.json",
        files: {
          "packages/cfg/package.json": JSON.stringify({
            name: "@scope/cfg",
            exports: { "./base.json": "./dist/base.json" },
          }),
          "packages/cfg/bun.json": tsconfigText({ extends: "@scope/cfg/base.json" }),
          "packages/cfg/dist/base.json": pathsFile("ok"),
        },
      },
      {
        name: "self reference that does not export the config",
        extended: "../cfg/bun.json",
        files: {
          "packages/cfg/package.json": JSON.stringify({ name: "cfg", exports: "./bun.json" }),
          "packages/cfg/bun.json": tsconfigText({ extends: "cfg/base.json" }),
          "packages/cfg/base.json": pathsFile("wrong"),
          "node_modules/cfg/base.json": pathsFile("ok"),
        },
      },
    ];
    for (const { name, extended, files } of cases) {
      const rejected = undeclaredAliasSpecifiers({
        "packages/app/src/index.ts": 'export * from "@ok/a";\nexport * from "@wrong/b";\n',
        "packages/app/tsconfig.json": tsconfigText({ extends: extended }),
        ...files,
      });
      expect(rejected, name).toEqual(["@wrong/b"]);
    }
  });

  test("a less specific config export cannot hide a devDependency behind a paths alias", () => {
    for (const exports of [
      { "./*": "./broad/*", "./*.json": "./specific/*.json" },
      {
        "./*": "./specific/*",
        "./*.json": "./broad/*.json",
        "./*base.json": "./specific/*base.json",
      },
    ]) {
      const verdict = checkRepositoryRuntimeDeps(
        plantRepo({
          "packages/app/package.json": JSON.stringify({
            name: "@sumdoor/app",
            devDependencies: { "dev-only-pkg": "1.0.0" },
          }),
          "packages/app/tsconfig.json": tsconfigText({ extends: "cfg/base.json" }),
          "packages/app/src/index.ts": 'import "dev-only-pkg";\n',
          "node_modules/cfg/package.json": JSON.stringify({ name: "cfg", exports }),
          "node_modules/cfg/broad/base.json": tsconfigText({
            paths: { "dev-only-pkg": ["./local.ts"] },
          }),
          "node_modules/cfg/broad/local.ts": "export {};",
          "node_modules/cfg/specific/base.json": tsconfigText({}),
        }),
      );
      expect(
        verdict.ok ? [] : verdict.violations.map((v) => [v.kind, v.packageName]),
        JSON.stringify(exports),
      ).toEqual(DEV_ONLY);
    }
  });

  test("[control:S621-TSCONFIG-ROOT-UNRELATED] rejects root tsconfig aliases that the workspace extends chain does not reach", () => {
    const files = {
      "tsconfig.json": tsconfigText({ paths: { "@root/*": ["./shared/*"] } }),
      "packages/app/src/index.ts": 'export { a } from "@root/a";\n',
    };
    expect(undeclaredAliasSpecifiers(files)).toEqual(["@root/a"]);
    expect(
      undeclaredAliasSpecifiers({ ...files, "packages/app/tsconfig.json": tsconfigText({}) }),
    ).toEqual(["@root/a"]);
    expect(
      undeclaredAliasSpecifiers({
        ...files,
        "packages/app/tsconfig.json": tsconfigText({ extends: "../../tsconfig.json", paths: {} }),
      }),
    ).toEqual(["@root/a"]);
    expect(
      undeclaredAliasSpecifiers({
        ...files,
        "packages/app/tsconfig.json": tsconfigText({ extends: "../../tsconfig.json" }),
      }),
    ).toEqual([]);
  });
});

describe("runtime dependencies, planted positive controls", () => {
  test("[control:S621-ALLOW-TYPE-ONLY] allows type-only imports, type-only specifiers, type re-exports, and import() types of devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/types.ts",
            content: [
              'import type { Alpha } from "dev-only-pkg";',
              'import { type Beta, type Gamma } from "@scope/dev-pkg/sub";',
              'export type { Delta } from "dev-only-pkg";',
              'export { type Epsilon } from "@scope/dev-pkg";',
              'export type * from "dev-only-pkg";',
              'export type * as Ns from "@scope/dev-pkg";',
              'export type DynamicType = import("dev-only-pkg").Shape;',
              'declare module "dev-only-pkg" {',
              '  import { ignored } from "ghost-ambient";',
              "}",
              "export type Combined = Alpha | Beta | Gamma | Delta | Epsilon | DynamicType;",
            ].join("\n"),
          },
        ],
      }),
    ]);

    expect(verdict).toEqual({ ok: true });
  });

  test("[control:S621-ALLOW-TEST-FILES] allows test, spec, story, test helper, and declaration files to import devDependencies", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/foo.test.ts",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
          {
            path: "packages/sample/src/foo.test-d.ts",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
          {
            path: "packages/sample/src/foo.spec.tsx",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
          {
            path: "packages/sample/src/button.stories.tsx",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
          {
            path: "packages/sample/src/__tests__/helper.ts",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
          {
            path: "packages/sample/src/test/preload.ts",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
          {
            path: "packages/sample/src/env.d.ts",
            content: 'import { z } from "dev-only-pkg";\nexport const x = z;\n',
          },
        ],
      }),
    ]);

    expect(verdict).toEqual({ ok: true });
  });

  test("[control:S621-ALLOW-PEER-AND-BUILTINS] allows dependencies, peerDependencies, relative paths, configured @/ aliases, and Node/Bun built-ins", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        pathAliases: ["@/*"],
        files: [
          {
            path: "packages/sample/src/runtime.tsx",
            content: [
              'import { ok } from "declared-pkg/sub";',
              'import { peer } from "peer-pkg";',
              'import { local } from "./local";',
              'import { parent } from "../parent";',
              'import { alias } from "@/lib/alias";',
              'import { readFileSync } from "node:fs";',
              'import { readFile } from "fs/promises";',
              'import { hash } from "bun";',
              'import { Database } from "bun:sqlite";',
              "export const all = [ok, peer, local, parent, alias, readFileSync, readFile, hash, Database];",
            ].join("\n"),
          },
        ],
      }),
    ]);

    expect(verdict).toEqual({ ok: true });
  });

  test("[control:S621-ALLOW-DOCS-VIRTUAL] allows fumadocs-mdx:collections in apps/docs", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        workspaceDir: "apps/docs",
        manifest: {
          name: "@sumdoor/docs",
          dependencies: { "fumadocs-core": "catalog:" },
        },
        files: [
          {
            path: "apps/docs/src/lib/source.ts",
            content:
              'import { loader } from "fumadocs-core/source";\nimport { docs } from "fumadocs-mdx:collections/server";\nexport const s = loader(docs);\n',
          },
        ],
      }),
    ]);

    expect(verdict).toEqual({ ok: true });
  });

  test("[control:S621-ALLOW-SHADOWED-REQUIRE] ignores calls to locally shadowed require bindings while keeping unshadowed require checked", () => {
    const okVerdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/shadowed.ts",
            content: [
              'import { helper as importedFn } from "declared-pkg";',
              'export function fromParam(require: (s: string) => unknown) { return require("dev-only-pkg"); }',
              'export function fromConst() { const require = (s: string) => s; return require("dev-only-pkg"); }',
              'export function fromVar() { if (true) { var require = (s: string) => s; } return require("dev-only-pkg"); }',
              'export function fromHoistedFn() { const v = require("dev-only-pkg"); function require(s: string) { return s; } return v; }',
              'export function fromCatch() { try { return importedFn(); } catch (require) { return (require as (s: string) => unknown)("dev-only-pkg"); } }',
              'export function fromClass() { class require {} return (require as unknown as (s: string) => unknown)("dev-only-pkg"); }',
              'export const fromFnExpr = function require() { return (require as unknown as (s: string) => unknown)("dev-only-pkg"); };',
            ].join("\n"),
          },
          {
            path: "packages/sample/src/shadowed-import.ts",
            content: [
              'import { helper as require } from "declared-pkg";',
              'export const value = require("dev-only-pkg");',
            ].join("\n"),
          },
        ],
      }),
    ]);
    expect(okVerdict).toEqual({ ok: true });

    const ambientNotShadowed = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/ambient-require.ts",
            content: [
              "declare function require(id: string): unknown;",
              'export const x = require("dev-only-pkg");',
            ].join("\n"),
          },
          {
            path: "packages/sample/src/outer-after-fn-expr.ts",
            content: [
              "export const f = function require() { return 1; };",
              'export const y = require("@scope/dev-pkg");',
            ].join("\n"),
          },
        ],
      }),
    ]);
    expect(ambientNotShadowed.ok).toBe(false);
    if (!ambientNotShadowed.ok) {
      expect(ambientNotShadowed.violations.map((v) => [v.kind, v.packageName])).toEqual([
        ["dev_dependency_only", "dev-only-pkg"],
        ["dev_dependency_only", "@scope/dev-pkg"],
      ]);
    }
  });

  test("[control:S621-ALLOW-SHADOWED-CREATE-REQUIRE] ignores shadowed or unrelated createRequire bindings and defaults that read an earlier parameter", () => {
    const importLoader = 'import { createRequire } from "node:module";';
    const cases: readonly string[] = [
      `${importLoader} export function f(createRequire: (u: string) => (s: string) => string) { return createRequire("x")("dev-only-pkg"); }`,
      `${importLoader} export function f() { const createRequire = (u: string) => (s: string) => u + s; return createRequire("x")("dev-only-pkg"); }`,
      `${importLoader} export function f() { const load = createRequire("x")("dev-only-pkg"); function createRequire(u: string) { return (s: string) => u + s; } return load; }`,
      `${importLoader} const load = createRequire(import.meta.url); export function f(load: (s: string) => string) { return ${LOAD_DEV}; } export const v = load("declared-pkg");`,
      'import * as mod from "node:module"; export function f(mod: { createRequire: (u: string) => (s: string) => string }) { return mod.createRequire("x")("dev-only-pkg"); }',
      'import * as mod from "node:module"; export const v = mod.isBuiltin("dev-only-pkg");',
      'import { createRequire } from "declared-pkg"; export const v = createRequire("x")("dev-only-pkg");',
      'import { helper as createRequire } from "./local"; export const v = createRequire("x")("dev-only-pkg");',
      'export const v = createRequire("x")("dev-only-pkg"); function createRequire(u: string) { return (s: string) => u + s; }',
      `${importLoader} const load = createRequire(import.meta.url); export const v = [load("declared-pkg/sub"), load("peer-pkg"), load("node:fs"), load("fs"), load("./local.cjs")];`,
      'export function f(require: (s: string) => string, x = require("dev-only-pkg")) { return x; }',
      'export function f({ require, x = require("dev-only-pkg") }: { require: (s: string) => string; x?: string }) { return x; }',
      'export const f = (require: (s: string) => string) => (x = require("dev-only-pkg")) => x;',
      'export function f(x = 1) { var require = (s: string) => s; return [x, require("dev-only-pkg")]; }',
      'export function f(x = 1) { if (x) { var require = (s: string) => s; } return require("dev-only-pkg"); }',
      'export const f = function require(x = (require as unknown as (s: string) => string)("dev-only-pkg")) { return x; };',
      'export function f() { { const require = (s: string) => s; var load = require; } return load("dev-only-pkg"); }',
      'export function f(run = () => require("dev-only-pkg"), require = (s: string) => s) { return run(); }',
      'export function f(k: number) { switch (k) { case 1: const require = (s: string) => s; var load = require; return load("dev-only-pkg"); } }',
      'export function f(fns: ((s: string) => string)[]) { for (const require of fns) { var load = require; load("dev-only-pkg"); } }',
      'export function f() { try { g(); } catch (require: any) { var load = require; load("dev-only-pkg"); } }',
      `${importLoader} export function f(load = createRequire(import.meta.url)) { { const load = (x: string) => x; return ${LOAD_DEV}; } }`,
      `export const f = (load = require) => { { let load = (x: string) => x; return ${LOAD_DEV}; } };`,
      'export function f(load = require("node:module")) { { class load { static createRequire(u: string) { return (s: string) => u + s; } } return load.createRequire(import.meta.url)("dev-only-pkg"); } }',
      `export function f(load = require) { { function load(x: string): string; function load(x: string) { return x; } return ${LOAD_DEV}; } }`,
      `export function f(load = require) { for (const load of [(x: string) => x]) return ${LOAD_DEV}; }`,
      `export function f(load = require) { switch (1) { case 1: const load = (x: string) => x; return ${LOAD_DEV}; } }`,
      `export function f(load = require) { try { throw (x: string) => x; } catch (load: any) { return ${LOAD_DEV}; } }`,
    ];
    for (const content of cases) {
      expect(violationsForSource(content), content).toEqual([]);
    }

    const jsCases = [
      ...["function load(x) { return x; }", "var load; function load(x) { return x; }"].flatMap(
        (declaration) => [
          `${importLoader} export function f(load = createRequire(import.meta.url)) { ${declaration} return ${LOAD_DEV}; }`,
          `${importLoader} export const f = (load = createRequire(import.meta.url)) => { const v = ${LOAD_DEV}; ${declaration} return v; };`,
          `export class A { m({ load = require }) { ${declaration} return ${LOAD_DEV}; } }`,
        ],
      ),
      `${importLoader} export function f(make = createRequire) { function make(u) { return (s) => u + s; } const load = make("x"); return ${LOAD_DEV}; }`,
    ];
    for (const content of jsCases) {
      expect(violationsForSource(content, {}, "case.js"), content).toEqual([]);
    }
  });

  test("[control:S621-ALLOW-BARE-BUILTINS-AND-TSCONFIG-PATHS] admits bare Node built-ins and the tsconfig paths aliases that TypeScript keeps for the workspace", () => {
    const manifest = (name: string): string =>
      JSON.stringify({ name, dependencies: { "declared-pkg": "1.0.0" } });
    const okRoot = plantRepo({
      "tsconfig.json": `{
        // root alias config with JSONC comment and trailing comma
        "compilerOptions": {
          "paths": {
            "@root/*": ["./shared/*"],
          },
        },
      }`,
      "node_modules/@scope/tsconfig/package.json": JSON.stringify({ name: "@scope/tsconfig" }),
      "node_modules/@scope/tsconfig/base.json": tsconfigText({ paths: { "@pkg/*": ["./src/*"] } }),
      "packages/own/package.json": manifest("@sumdoor/own"),
      "packages/own/tsconfig.base.json": tsconfigText({ paths: { "@base/*": ["./src/base/*"] } }),
      "packages/own/tsconfig.json": `{
        /* workspace alias config */
        "extends": "./tsconfig.base.json",
        "compilerOptions": {
          "paths": {
            "~/*": ["./src/*"],
            "@/*": ["./src/*"],
          },
        },
      }`,
      "packages/own/src/index.ts": [
        'import { readFile } from "fs/promises";',
        'import fs from "fs";',
        'import path from "path";',
        'import { a } from "~/lib/a";',
        'import { b } from "@/lib/b";',
        "export const dynAlias = async (name: string) => import(`~/chunks/${name}`);",
        "export const all = [readFile, fs, path, a, b];",
      ].join("\n"),
      "packages/inherited/package.json": manifest("@sumdoor/inherited"),
      "packages/inherited/tsconfig.base.json": tsconfigText({ extends: "../../tsconfig" }),
      "packages/inherited/tsconfig.json": tsconfigText({ extends: "./tsconfig.base.json" }),
      "packages/inherited/src/index.ts": 'export { c } from "@root/c";\n',
      "packages/shared/package.json": manifest("@sumdoor/shared"),
      "packages/shared/tsconfig.json": tsconfigText({ extends: "@scope/tsconfig/base.json" }),
      "packages/shared/src/index.ts": 'export { d } from "@pkg/d";\n',
    });
    expect(checkRepositoryRuntimeDeps(okRoot)).toEqual({ ok: true });

    expect(
      undeclaredAliasSpecifiers({
        "packages/app/tsconfig.json": tsconfigText({}),
        "packages/app/src/index.ts": [
          'import { a } from "~/lib/a";',
          'import { b } from "@/lib/b";',
          "export const all = [a, b];",
        ].join("\n"),
      }),
    ).toEqual(["@/lib/b", "~/lib/a"]);
  });
});

describe("runtime dependencies, fail-closed and filesystem controls", () => {
  test("[control:S621-PARSE-ERROR] fails closed when a runtime source file fails to parse", () => {
    const verdict = verifyWorkspaceRuntimeDeps([
      singleWorkspace({
        files: [
          {
            path: "packages/sample/src/broken.ts",
            content: "import { from 'unclosed;\n",
          },
        ],
      }),
    ]);

    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations).toHaveLength(1);
      expect(verdict.violations[0]?.kind).toBe("parse_error");
    }
  });

  test("[control:S621-INVALID-MANIFEST] fails closed on unreadable or malformed workspace manifests", () => {
    const root = plantRepo({
      "packages/broken/package.json": "{ not valid json",
      "packages/broken/src/index.ts": "export const x = 1;\n",
      "packages/bad-deps/package.json": JSON.stringify({
        name: "@sumdoor/bad-deps",
        dependencies: ["not-an-object"],
      }),
      "packages/bad-deps/src/index.ts": "export const y = 2;\n",
    });

    const verdict = checkRepositoryRuntimeDeps(root);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.file])).toEqual([
        ["invalid_manifest", "packages/bad-deps/package.json"],
        ["invalid_manifest", "packages/broken/package.json"],
      ]);
    }
  });

  test("[control:S621-MISSING-MANIFEST] fails closed when a workspace under apps/ or packages/ has runtime files under src/ without package.json", () => {
    const badRoot = plantRepo({
      "packages/orphan/src/index.ts": 'import { z } from "zod";\nexport const x = z;\n',
      "apps/orphan-app/src/server.ts": "export const ok = true;\n",
      "packages/empty-dir/README.md": "# No src runtime files\n",
      "packages/tests-only/src/sample.test.ts":
        'import { x } from "dev-only";\nexport const y = x;\n',
    });

    const verdict = checkRepositoryRuntimeDeps(badRoot);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.violations.map((v) => [v.kind, v.workspaceDir, v.file])).toEqual([
        ["missing_manifest", "apps/orphan-app", "apps/orphan-app/package.json"],
        ["missing_manifest", "packages/orphan", "packages/orphan/package.json"],
      ]);
    }
  });

  test("[control:S621-FS-PLANTED] scans planted workspaces on disk and separates runtime files from test files", () => {
    const badRoot = plantRepo({
      "packages/i18n/package.json": JSON.stringify({
        name: "@sumdoor/i18n",
        dependencies: { "use-intl": "catalog:" },
        devDependencies: { zod: "catalog:", "oxc-parser": "catalog:" },
      }),
      "packages/i18n/src/manifest-schema.ts":
        'import { z } from "zod";\nexport const schema = z.string();\n',
      "packages/i18n/src/catalogue.test.ts":
        'import { parseSync } from "oxc-parser";\nexport const p = parseSync;\n',
    });

    const badVerdict = checkRepositoryRuntimeDeps(badRoot);
    expect(badVerdict.ok).toBe(false);
    if (!badVerdict.ok) {
      expect(badVerdict.violations).toHaveLength(1);
      expect(badVerdict.violations[0]?.kind).toBe("dev_dependency_only");
      expect(badVerdict.violations[0]?.file).toBe("packages/i18n/src/manifest-schema.ts");
      expect(badVerdict.violations[0]?.packageName).toBe("zod");
    }

    const goodRoot = plantRepo({
      "packages/i18n/package.json": JSON.stringify({
        name: "@sumdoor/i18n",
        dependencies: { "use-intl": "catalog:", zod: "catalog:" },
        devDependencies: { "oxc-parser": "catalog:" },
      }),
      "packages/i18n/src/manifest-schema.ts":
        'import { z } from "zod";\nexport const schema = z.string();\n',
      "packages/i18n/src/catalogue.test.ts":
        'import { parseSync } from "oxc-parser";\nexport const p = parseSync;\n',
      "packages/i18n/src/types-only.ts":
        'import type { ParseResult } from "oxc-parser";\nexport type R = ParseResult;\n',
    });

    expect(checkRepositoryRuntimeDeps(goodRoot)).toEqual({ ok: true });
  });
});
