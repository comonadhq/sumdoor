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

  test("[control:S621-ALLOW-BARE-BUILTINS-AND-TSCONFIG-PATHS] admits bare Node built-ins and configured tsconfig paths aliases while rejecting unconfigured aliases", () => {
    const okRoot = plantRepo({
      "tsconfig.json": `{
        // root alias config with JSONC comment and trailing comma
        "compilerOptions": {
          "paths": {
            "@root/*": ["./shared/*"],
          },
        },
      }`,
      "packages/app-pkg/package.json": JSON.stringify({
        name: "@sumdoor/app-pkg",
        dependencies: { "declared-pkg": "1.0.0" },
      }),
      "packages/app-pkg/tsconfig.base.json": JSON.stringify({
        compilerOptions: {
          paths: {
            "@base/*": ["./src/base/*"],
          },
        },
      }),
      "packages/app-pkg/tsconfig.json": `{
        /* workspace alias config */
        "extends": "./tsconfig.base.json",
        "compilerOptions": {
          "paths": {
            "~/*": ["./src/*"],
            "@/*": ["./src/*"],
          },
        },
      }`,
      "packages/app-pkg/src/index.ts": [
        'import { readFile } from "fs/promises";',
        'import fs from "fs";',
        'import path from "path";',
        'import { a } from "~/lib/a";',
        'import { b } from "@/lib/b";',
        'import { c } from "@root/c";',
        'import { d } from "@base/d";',
        "export const dynAlias = async (name: string) => import(`~/chunks/${name}`);",
        "export const all = [readFile, fs, path, a, b, c, d];",
      ].join("\n"),
    });
    expect(checkRepositoryRuntimeDeps(okRoot)).toEqual({ ok: true });

    const unconfiguredRoot = plantRepo({
      "packages/plain/package.json": JSON.stringify({
        name: "@sumdoor/plain",
        dependencies: {},
      }),
      "packages/plain/tsconfig.json": JSON.stringify({
        compilerOptions: {},
      }),
      "packages/plain/src/index.ts": [
        'import { a } from "~/lib/a";',
        'import { b } from "@/lib/b";',
        "export const all = [a, b];",
      ].join("\n"),
    });
    const unconfiguredVerdict = checkRepositoryRuntimeDeps(unconfiguredRoot);
    expect(unconfiguredVerdict.ok).toBe(false);
    if (!unconfiguredVerdict.ok) {
      expect(unconfiguredVerdict.violations.map((v) => [v.kind, v.specifier])).toEqual([
        ["undeclared_dependency", "@/lib/b"],
        ["undeclared_dependency", "~/lib/a"],
      ]);
    }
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
