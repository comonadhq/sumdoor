export type PackageLintScript = {
  readonly packagePath: string;
  readonly lintScript: string;
};

export type LintConfigInput = {
  readonly rootLintScript: string;
  readonly rootLintRootScript: string;
  readonly rootBiomeRules: {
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
};

export type LintConfigVerdict =
  | { readonly ok: true; readonly checkedPackages: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const SINGLE_PASS_CMD = "biome check --error-on-warnings .";

export function checkLintConfig(input: LintConfigInput): LintConfigVerdict {
  const violations: string[] = [];

  if (input.rootLintScript.trim() !== SINGLE_PASS_CMD) {
    violations.push(
      `root package.json lint must be "${SINGLE_PASS_CMD}" (got "${input.rootLintScript}")`,
    );
  }
  if (input.rootLintRootScript.trim() !== SINGLE_PASS_CMD) {
    violations.push(
      `root package.json lint:root must be "${SINGLE_PASS_CMD}" (got "${input.rootLintRootScript}")`,
    );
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

  return violations.length === 0
    ? { ok: true, checkedPackages: input.packageLintScripts.length }
    : { ok: false, violations };
}
