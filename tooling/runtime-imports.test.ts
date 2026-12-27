import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { z } from "zod";

const ROOT = resolve(import.meta.dir, "..");
const API = "@sumdoor/api";

const Manifest = z.object({
  name: z.string(),
  exports: z.record(z.string(), z.unknown()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
});

type Package = z.output<typeof Manifest> & { readonly dir: string };

const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
};
const builtins = new Set(["bun", ...builtinModules]);

const isBuiltin = (specifier: string) =>
  /^(?:node|bun):/.test(specifier) || builtins.has(specifier);

const isDeclaration = (path: string) => /\.d\.[cm]?ts$/.test(path);

function modulesOf(target: unknown): string[] {
  if (typeof target === "string") return isDeclaration(target) ? [] : [target];
  return typeof target === "object" && target !== null
    ? Object.values(target).flatMap(modulesOf)
    : [];
}

const packageNameOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

function workspacePackages(root: string): ReadonlyMap<string, Package> {
  const manifests = [...new Bun.Glob("{apps,packages}/*/package.json").scanSync({ cwd: root })];
  return new Map(
    manifests.map((path) => {
      const manifest = Manifest.parse(JSON.parse(readFileSync(join(root, path), "utf8")));
      return [manifest.name, { ...manifest, dir: join(root, dirname(path)) }];
    }),
  );
}

function productionGraph(packages: ReadonlyMap<string, Package>): readonly Package[] {
  const reached = new Set<Package>();
  const visit = (name: string) => {
    const found = packages.get(name);
    if (found === undefined || reached.has(found)) return;
    reached.add(found);
    for (const dependency of Object.keys(found.dependencies)) visit(dependency);
  };
  visit(API);
  return [...reached];
}

function undeclaredImports({ name, dir, exports, dependencies }: Package) {
  const entries = modulesOf(exports);
  if (name === API) entries.push("./src/index.ts");
  const files = entries
    .flatMap((entry) => [...new Bun.Glob(entry.replace(/^\.\//, "")).scanSync({ cwd: dir })])
    .filter((path) => !/\.test\.tsx?$/.test(path))
    .map((path) => join(dir, path));
  const seen = new Set<string>();
  const undeclared: string[] = [];
  for (const file of files) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const { path } of transpilers[file.endsWith("x") ? "tsx" : "ts"].scanImports(source)) {
      if (path.startsWith(".")) {
        files.push(Bun.resolveSync(path, dirname(file)));
      } else if (!isBuiltin(path)) {
        const imported = packageNameOf(path);
        if (imported !== name && !Object.hasOwn(dependencies, imported)) {
          undeclared.push(`${name} ${relative(dir, file)}: ${imported}`);
        }
      }
    }
  }
  return { files: seen.size, undeclared };
}

const findingsIn = (root: string) =>
  productionGraph(workspacePackages(root)).map((entry) => ({
    name: entry.name,
    ...undeclaredImports(entry),
  }));

function inPlantedRepo(work: (root: string, write: (path: string, text: string) => void) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sumdoor-runtime-imports-")));
  try {
    work(root, (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("the runtime imports of the API image", () => {
  test("[control:B08-S2-API-IMPORTS] each package that the API installs in production declares what it imports", () => {
    const findings = findingsIn(ROOT);
    expect(findings.flatMap(({ undeclared }) => undeclared)).toEqual([]);
    expect(findings.map(({ name }) => name)).toContain("@sumdoor/i18n");
    expect(findings.filter(({ files }) => files === 0)).toEqual([]);
  });

  test("an import of a devDependency is refused, and a type or a declared package is not", () => {
    inPlantedRepo((root, write) => {
      write(
        "apps/api/package.json",
        JSON.stringify({ name: API, dependencies: { "@sumdoor/one": "workspace:*" } }),
      );
      write("apps/api/src/index.ts", 'import { one } from "@sumdoor/one";\none();\n');
      write(
        "packages/one/package.json",
        JSON.stringify({
          name: "@sumdoor/one",
          exports: { ".": "./src/index.ts" },
          dependencies: { declared: "1.0.0" },
          devDependencies: { planted: "1.0.0" },
        }),
      );
      write("packages/one/src/index.ts", 'export { one } from "./one";\n');
      write(
        "packages/one/src/one.ts",
        [
          'import { join } from "node:path";',
          'import type { Shape } from "typed";',
          'import { declared } from "declared/sub";',
          'import { planted } from "planted";',
          "export const one = (shape: Shape) => join(declared(shape), planted());",
        ].join("\n"),
      );
      expect(findingsIn(root).flatMap(({ undeclared }) => undeclared)).toEqual([
        "@sumdoor/one src/one.ts: planted",
      ]);
    });
  });

  test("an export with conditions gives the module of each condition, and no declaration file", () => {
    inPlantedRepo((root, write) => {
      const conditions = {
        types: "./src/types.d.ts",
        bun: "./src/bun.ts",
        import: { node: ["./src/node.ts"], default: "./src/import.ts" },
        browser: null,
        default: "./src/default.ts",
      };
      write(
        "apps/api/package.json",
        JSON.stringify({ name: API, exports: { "./conditional": conditions } }),
      );
      for (const name of ["types.d", "bun", "node", "import", "default", "index"]) {
        write(`apps/api/src/${name}.ts`, `import "from-${name}";\n`);
      }
      expect(findingsIn(root).flatMap(({ undeclared }) => undeclared)).toEqual([
        `${API} src/bun.ts: from-bun`,
        `${API} src/node.ts: from-node`,
        `${API} src/import.ts: from-import`,
        `${API} src/default.ts: from-default`,
        `${API} src/index.ts: from-index`,
      ]);
    });
  });
});
