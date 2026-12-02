export type PackageLintScript = {
  readonly packagePath: string;
  readonly lintScript: string;
};

export type PackageTypecheckScript = {
  readonly packagePath: string;
  readonly typecheckScript: string;
};

export type LintConfigInput = {
  readonly rootLintScript: string;
  readonly rootLintRootScript: string;
  readonly rootFormatScript: string;
  readonly bunfigPrintWidth: number | undefined;
  readonly rootBiomeRules: {
    readonly formatterEnabled: boolean | undefined;
    readonly noNonNullAssertion: string | undefined;
    readonly noExplicitAny: string | undefined;
    readonly noTsIgnore: string | undefined;
    readonly organizeImports: string | undefined;
    readonly tailwindDirectives: boolean | undefined;
  };
  readonly jobsBiome: {
    readonly root: boolean | undefined;
    readonly extendsValue: string | undefined;
    readonly noConsole: string | undefined;
  };
  readonly packageLintScripts: readonly PackageLintScript[];
  readonly packageTypecheckScripts: readonly PackageTypecheckScript[];
};

export type LintConfigVerdict =
  | { readonly ok: true; readonly checkedPackages: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const ROOT_LINT_CMD =
  'bun tooling/gates.ts "format=bun fmt --check" "lint=biome check --error-on-warnings ."';
const SINGLE_PASS_BIOME_CMD = "biome check --error-on-warnings .";

export function checkLintConfig(input: LintConfigInput): LintConfigVerdict {
  const violations: string[] = [];

  if (input.rootLintScript.trim() !== ROOT_LINT_CMD) {
    violations.push(
      `root package.json lint must be "${ROOT_LINT_CMD}" (got "${input.rootLintScript}")`,
    );
  }
  if (input.rootLintRootScript.trim() !== SINGLE_PASS_BIOME_CMD) {
    violations.push(
      `root package.json lint:root must be "${SINGLE_PASS_BIOME_CMD}" (got "${input.rootLintRootScript}")`,
    );
  }
  if (input.rootFormatScript.trim() !== "bun fmt") {
    violations.push(`root package.json format must be "bun fmt" (got "${input.rootFormatScript}")`);
  }
  if (input.bunfigPrintWidth !== 100) {
    violations.push("bunfig.toml [fmt] must set printWidth = 100");
  }
  if (input.rootBiomeRules.formatterEnabled !== false) {
    violations.push("biome.json must disable formatter so bun fmt is the single formatter");
  }
  if (input.rootBiomeRules.noNonNullAssertion !== "error") {
    violations.push("biome.json must set style.noNonNullAssertion to error");
  }
  if (input.rootBiomeRules.noExplicitAny !== "error") {
    violations.push("biome.json must set suspicious.noExplicitAny to error");
  }
  if (input.rootBiomeRules.noTsIgnore !== "error") {
    violations.push("biome.json must set suspicious.noTsIgnore to error");
  }
  if (input.rootBiomeRules.organizeImports !== "on") {
    violations.push("biome.json must keep assist.actions.source.organizeImports on");
  }
  if (input.rootBiomeRules.tailwindDirectives !== true) {
    violations.push("biome.json must keep css.parser.tailwindDirectives enabled");
  }
  if (input.jobsBiome.root !== false) {
    violations.push("apps/jobs/biome.json must set root to false for nested root discovery");
  }
  if (input.jobsBiome.extendsValue !== "//") {
    violations.push('apps/jobs/biome.json must extend "//"');
  }
  if (input.jobsBiome.noConsole !== "error") {
    violations.push("apps/jobs/biome.json must enforce suspicious.noConsole as error");
  }
  for (const pkg of input.packageLintScripts) {
    if (!pkg.lintScript.trim().startsWith("biome check")) {
      violations.push(
        `${pkg.packagePath} declares non-Biome lint script "${pkg.lintScript}" that single-pass root Biome would skip`,
      );
    }
  }
  for (const pkg of input.packageTypecheckScripts) {
    if (!pkg.typecheckScript.includes("bun check") || pkg.typecheckScript.includes("tsc ")) {
      violations.push(
        `${pkg.packagePath} must run bun check instead of tsc (got "${pkg.typecheckScript}")`,
      );
    }
  }

  return violations.length === 0
    ? { ok: true, checkedPackages: input.packageLintScripts.length }
    : { ok: false, violations };
}
