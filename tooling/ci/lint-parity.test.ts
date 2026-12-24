import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  checkLintConfig,
  type LintConfigInput,
  type PackageLintScript,
  type PackageTypecheckScript,
} from "./lint-parity";
import { discoverTrackedFiles, discoverWorkspacePackages } from "./select-affected";

const ROOT = resolve(import.meta.dir, "../..");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} did not parse to a JSON object`);
  return parsed;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readCurrentLintConfig(): LintConfigInput {
  const rootPkg = readJson(join(ROOT, "package.json"));
  const scripts = isRecord(rootPkg.scripts) ? rootPkg.scripts : {};
  const devDeps = isRecord(rootPkg.devDependencies) ? rootPkg.devDependencies : {};
  const bunfig: unknown = Bun.TOML.parse(readFileSync(join(ROOT, "bunfig.toml"), "utf8"));
  const fmt = isRecord(bunfig) && isRecord(bunfig.fmt) ? bunfig.fmt : {};

  const rootOxlint = readJson(join(ROOT, ".oxlintrc.json"));
  const categories = isRecord(rootOxlint.categories) ? rootOxlint.categories : {};
  const rules = isRecord(rootOxlint.rules) ? rootOxlint.rules : {};
  const overrides = Array.isArray(rootOxlint.overrides) ? rootOxlint.overrides : [];
  const nextOverride = overrides.find(
    (entry) => isRecord(entry) && stringArray(entry.plugins).includes("nextjs"),
  );
  const nextOverrideFiles = isRecord(nextOverride) ? stringArray(nextOverride.files) : [];

  const jobsOxlint = readJson(join(ROOT, "apps/jobs/.oxlintrc.json"));
  const jobsRules = isRecord(jobsOxlint.rules) ? jobsOxlint.rules : {};

  const packageLintScripts: PackageLintScript[] = [];
  const packageTypecheckScripts: PackageTypecheckScript[] = [];
  for (const pattern of [
    "apps/*/package.json",
    "packages/*/package.json",
    "tooling/package.json",
  ]) {
    for (const manifest of new Bun.Glob(pattern).scanSync({ cwd: ROOT })) {
      const pkg = readJson(join(ROOT, manifest));
      const pkgScripts = isRecord(pkg.scripts) ? pkg.scripts : {};
      if (typeof pkgScripts.lint === "string") {
        packageLintScripts.push({ packagePath: manifest, lintScript: pkgScripts.lint });
      }
      if (typeof pkgScripts.typecheck === "string") {
        packageTypecheckScripts.push({
          packagePath: manifest,
          typecheckScript: pkgScripts.typecheck,
        });
      }
    }
  }
  packageLintScripts.sort((a, b) => a.packagePath.localeCompare(b.packagePath));
  packageTypecheckScripts.sort((a, b) => a.packagePath.localeCompare(b.packagePath));

  return {
    rootLintScript: typeof scripts.lint === "string" ? scripts.lint : "",
    rootLintRootScript: typeof scripts["lint:root"] === "string" ? scripts["lint:root"] : "",
    rootFormatScript: typeof scripts.format === "string" ? scripts.format : "",
    bunfigPrintWidth: typeof fmt.printWidth === "number" ? fmt.printWidth : undefined,
    bunfigSortImports: typeof fmt.sortImports === "boolean" ? fmt.sortImports : undefined,
    hasBiomeConfig:
      existsSync(join(ROOT, "biome.json")) || existsSync(join(ROOT, "apps/jobs/biome.json")),
    hasBiomeDep: "@biomejs/biome" in devDeps,
    rootOxlint: {
      plugins: stringArray(rootOxlint.plugins),
      correctnessCategory:
        typeof categories.correctness === "string" ? categories.correctness : undefined,
      noExplicitAny:
        typeof rules["typescript/no-explicit-any"] === "string"
          ? rules["typescript/no-explicit-any"]
          : undefined,
      noNonNullAssertion:
        typeof rules["typescript/no-non-null-assertion"] === "string"
          ? rules["typescript/no-non-null-assertion"]
          : undefined,
      banTsComment:
        typeof rules["typescript/ban-ts-comment"] === "string"
          ? rules["typescript/ban-ts-comment"]
          : undefined,
      nextOverrideFiles,
      nextOverrideHasPlugin: nextOverride !== undefined,
    },
    jobsOxlint: {
      extendsList: stringArray(jobsOxlint.extends),
      noConsole: typeof jobsRules["no-console"] === "string" ? jobsRules["no-console"] : undefined,
    },
    packageLintScripts,
    packageTypecheckScripts,
  };
}

describe("Bun + Oxlint single-pass lint parity", () => {
  test("[control:CI-TOOL-SINGLE-PASS] real repository runs bun fmt (with sortImports), bun check, and single-pass Oxlint with zero Biome leftovers", () => {
    const config = readCurrentLintConfig();
    expect(config.packageLintScripts.length).toBeGreaterThanOrEqual(15);
    const tracked = discoverTrackedFiles(ROOT);
    const packagesWithTypeScript = discoverWorkspacePackages(ROOT)
      .filter(({ dir }) =>
        tracked.some((file) => file.startsWith(`${dir}/`) && /\.tsx?$/.test(file)),
      )
      .map(({ dir }) => `${dir}/package.json`);
    expect(config.packageTypecheckScripts.map(({ packagePath }) => packagePath).sort()).toEqual(
      packagesWithTypeScript.sort(),
    );
    expect(checkLintConfig(config)).toEqual({
      ok: true,
      checkedPackages: config.packageLintScripts.length,
    });
  });

  test("[control:CI-TOOL-STRICT-WARNINGS] rejects multi-process turbo lint, Biome leftovers, disabled sortImports, tsc fallback, and dropped rules", () => {
    const base = readCurrentLintConfig();

    const turboRevert = checkLintConfig({
      ...base,
      rootLintScript: "turbo lint --force --continue=dependencies-successful",
    });
    expect(turboRevert.ok).toBe(false);
    if (!turboRevert.ok) {
      expect(turboRevert.violations[0]).toContain("oxlint --deny-warnings .");
    }

    expect(checkLintConfig({ ...base, bunfigSortImports: false }).ok).toBe(false);
    expect(checkLintConfig({ ...base, hasBiomeConfig: true }).ok).toBe(false);
    expect(checkLintConfig({ ...base, hasBiomeDep: true }).ok).toBe(false);

    const tscFallback = checkLintConfig({
      ...base,
      packageTypecheckScripts: [
        ...base.packageTypecheckScripts,
        { packagePath: "packages/extra/package.json", typecheckScript: "tsc --noEmit" },
      ],
    });
    expect(tscFallback.ok).toBe(false);

    const droppedJobsRule = checkLintConfig({
      ...base,
      jobsOxlint: { ...base.jobsOxlint, noConsole: "warn" },
    });
    expect(droppedJobsRule.ok).toBe(false);

    const nonOxlintPkg = checkLintConfig({
      ...base,
      packageLintScripts: [
        ...base.packageLintScripts,
        { packagePath: "apps/extra/package.json", lintScript: "biome check ." },
      ],
    });
    expect(nonOxlintPkg.ok).toBe(false);
    if (!nonOxlintPkg.ok) {
      expect(nonOxlintPkg.violations[0]).toContain("non-Oxlint lint script");
    }
  });

  test("[control:CI-TOOL-PARITY] live single-pass root Oxlint enforces nested apps/jobs/.oxlintrc.json no-console and inherited strict TypeScript rules", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "sumdoor-oxlint-parity-"));
    try {
      writeFileSync(
        join(sandbox, ".oxlintrc.json"),
        readFileSync(join(ROOT, ".oxlintrc.json"), "utf8"),
      );
      mkdirSync(join(sandbox, "apps/jobs/src"), { recursive: true });
      writeFileSync(
        join(sandbox, "apps/jobs/.oxlintrc.json"),
        readFileSync(join(ROOT, "apps/jobs/.oxlintrc.json"), "utf8"),
      );
      writeFileSync(
        join(sandbox, "apps/jobs/src/probe.ts"),
        "export function probe(value: any): void {\n  console.log(value);\n}\n",
      );

      const result = Bun.spawnSync(
        [process.execPath, join(ROOT, "node_modules/.bin/oxlint"), "--deny-warnings", "."],
        { cwd: sandbox, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
      const output = `${result.stdout.toString()}\n${result.stderr.toString()}`;
      expect(result.exitCode).toBe(1);
      expect(output).toContain("eslint(no-console)");
      expect(output).toContain("typescript(no-explicit-any)");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
