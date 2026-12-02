import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  checkLintConfig,
  type LintConfigInput,
  type PackageLintScript,
  type PackageTypecheckScript,
} from "./lint-parity";

const ROOT = resolve(import.meta.dir, "../..");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} did not parse to a JSON object`);
  return parsed;
}

function readCurrentLintConfig(): LintConfigInput {
  const rootPkg = readJson(join(ROOT, "package.json"));
  const scripts = isRecord(rootPkg.scripts) ? rootPkg.scripts : {};
  const bunfig: unknown = Bun.TOML.parse(readFileSync(join(ROOT, "bunfig.toml"), "utf8"));
  const fmt = isRecord(bunfig) && isRecord(bunfig.fmt) ? bunfig.fmt : {};
  const biome = readJson(join(ROOT, "biome.json"));
  const formatter = isRecord(biome.formatter) ? biome.formatter : {};
  const linter = isRecord(biome.linter) ? biome.linter : {};
  const rules = isRecord(linter.rules) ? linter.rules : {};
  const style = isRecord(rules.style) ? rules.style : {};
  const suspicious = isRecord(rules.suspicious) ? rules.suspicious : {};
  const assist = isRecord(biome.assist) ? biome.assist : {};
  const actions = isRecord(assist.actions) ? assist.actions : {};
  const source = isRecord(actions.source) ? actions.source : {};
  const css = isRecord(biome.css) ? biome.css : {};
  const parser = isRecord(css.parser) ? css.parser : {};

  const jobsBiome = readJson(join(ROOT, "apps/jobs/biome.json"));
  const jobsLinter = isRecord(jobsBiome.linter) ? jobsBiome.linter : {};
  const jobsRules = isRecord(jobsLinter.rules) ? jobsLinter.rules : {};
  const jobsSuspicious = isRecord(jobsRules.suspicious) ? jobsRules.suspicious : {};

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
    rootBiomeRules: {
      formatterEnabled: typeof formatter.enabled === "boolean" ? formatter.enabled : undefined,
      noNonNullAssertion:
        typeof style.noNonNullAssertion === "string" ? style.noNonNullAssertion : undefined,
      noExplicitAny:
        typeof suspicious.noExplicitAny === "string" ? suspicious.noExplicitAny : undefined,
      noTsIgnore: typeof suspicious.noTsIgnore === "string" ? suspicious.noTsIgnore : undefined,
      organizeImports:
        typeof source.organizeImports === "string" ? source.organizeImports : undefined,
      tailwindDirectives:
        typeof parser.tailwindDirectives === "boolean" ? parser.tailwindDirectives : undefined,
    },
    jobsBiome: {
      root: typeof jobsBiome.root === "boolean" ? jobsBiome.root : undefined,
      extendsValue: typeof jobsBiome.extends === "string" ? jobsBiome.extends : undefined,
      noConsole:
        typeof jobsSuspicious.noConsole === "string" ? jobsSuspicious.noConsole : undefined,
    },
    packageLintScripts,
    packageTypecheckScripts,
  };
}

describe("Bun toolchain and single-pass Biome lint parity", () => {
  test("[control:CI-TOOL-SINGLE-PASS] real repository runs bun fmt, bun check, and single-pass Biome with zero missing package rules", () => {
    const config = readCurrentLintConfig();
    expect(config.packageLintScripts.length).toBeGreaterThanOrEqual(15);
    expect(config.packageTypecheckScripts.length).toBe(18);
    expect(checkLintConfig(config)).toEqual({
      ok: true,
      checkedPackages: config.packageLintScripts.length,
    });
  });

  test("[control:CI-TOOL-STRICT-WARNINGS] rejects multi-process turbo lint, relaxed warnings, dual formatters, tsc fallback, and dropped rules", () => {
    const base = readCurrentLintConfig();

    const turboRevert = checkLintConfig({
      ...base,
      rootLintScript: "turbo lint --force --continue=dependencies-successful",
    });
    expect(turboRevert.ok).toBe(false);
    if (!turboRevert.ok) {
      expect(turboRevert.violations[0]).toContain("bun fmt --check");
    }

    const dualFormatters = checkLintConfig({
      ...base,
      rootBiomeRules: { ...base.rootBiomeRules, formatterEnabled: true },
    });
    expect(dualFormatters.ok).toBe(false);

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
      jobsBiome: { ...base.jobsBiome, noConsole: "warn" },
    });
    expect(droppedJobsRule.ok).toBe(false);

    const nonBiomePkg = checkLintConfig({
      ...base,
      packageLintScripts: [
        ...base.packageLintScripts,
        { packagePath: "apps/extra/package.json", lintScript: "eslint ." },
      ],
    });
    expect(nonBiomePkg.ok).toBe(false);
    if (!nonBiomePkg.ok) {
      expect(nonBiomePkg.violations[0]).toContain("non-Biome lint script");
    }
  });

  test("[control:CI-TOOL-PARITY] live single-pass root Biome enforces nested apps/jobs/biome.json noConsole rule", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "sumdoor-biome-parity-"));
    try {
      const rootBiome = readJson(join(ROOT, "biome.json"));
      const sandboxBiome = { ...rootBiome, vcs: { enabled: false } };
      writeFileSync(join(sandbox, "biome.json"), JSON.stringify(sandboxBiome, null, 2));
      mkdirSync(join(sandbox, "apps/jobs/src"), { recursive: true });
      writeFileSync(
        join(sandbox, "apps/jobs/biome.json"),
        readFileSync(join(ROOT, "apps/jobs/biome.json"), "utf8"),
      );
      writeFileSync(
        join(sandbox, "apps/jobs/src/probe.ts"),
        'export function probe(): void {\n  console.log("blocked");\n}\n',
      );

      const result = Bun.spawnSync(
        [join(ROOT, "node_modules/.bin/biome"), "check", "--error-on-warnings", "."],
        { cwd: sandbox, stdout: "pipe", stderr: "pipe" },
      );
      const output = `${result.stdout.toString()}\n${result.stderr.toString()}`;
      expect(result.exitCode).toBe(1);
      expect(output).toContain("lint/suspicious/noConsole");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
