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
  readonly bunfigSortImports: boolean | undefined;
  readonly hasBiomeConfig: boolean;
  readonly hasBiomeDep: boolean;
  readonly rootOxlint: {
    readonly plugins: readonly string[];
    readonly correctnessCategory: string | undefined;
    readonly noExplicitAny: string | undefined;
    readonly noNonNullAssertion: string | undefined;
    readonly banTsComment: string | undefined;
    readonly nextOverrideFiles: readonly string[];
    readonly nextOverrideHasPlugin: boolean;
  };
  readonly jobsOxlint: {
    readonly extendsList: readonly string[];
    readonly noConsole: string | undefined;
  };
  readonly packageLintScripts: readonly PackageLintScript[];
  readonly packageTypecheckScripts: readonly PackageTypecheckScript[];
};

export type LintConfigVerdict =
  | { readonly ok: true; readonly checkedPackages: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const ROOT_LINT_CMD =
  'bun tooling/gates.ts "format=bun fmt --check" "lint=oxlint --deny-warnings ."';
const SINGLE_PASS_OXLINT_CMD = "oxlint --deny-warnings .";
const REQUIRED_PLUGINS = ["typescript", "unicorn", "oxc", "react", "jsx-a11y"] as const;
const REQUIRED_NEXT_APPS = ["apps/dashboard/**", "apps/website/**", "apps/docs/**"] as const;

export function checkLintConfig(input: LintConfigInput): LintConfigVerdict {
  const violations: string[] = [];

  if (input.rootLintScript.trim() !== ROOT_LINT_CMD) {
    violations.push(
      `root package.json lint must be "${ROOT_LINT_CMD}" (got "${input.rootLintScript}")`,
    );
  }
  if (input.rootLintRootScript.trim() !== SINGLE_PASS_OXLINT_CMD) {
    violations.push(
      `root package.json lint:root must be "${SINGLE_PASS_OXLINT_CMD}" (got "${input.rootLintRootScript}")`,
    );
  }
  if (input.rootFormatScript.trim() !== "bun fmt") {
    violations.push(`root package.json format must be "bun fmt" (got "${input.rootFormatScript}")`);
  }
  if (input.bunfigPrintWidth !== 100) {
    violations.push("bunfig.toml [fmt] must set printWidth = 100");
  }
  if (input.bunfigSortImports !== true) {
    violations.push("bunfig.toml [fmt] must set sortImports = true");
  }
  if (input.hasBiomeConfig) {
    violations.push("biome.json must be removed once Oxlint owns linting");
  }
  if (input.hasBiomeDep) {
    violations.push("@biomejs/biome must be removed from root devDependencies");
  }

  for (const plugin of REQUIRED_PLUGINS) {
    if (!input.rootOxlint.plugins.includes(plugin)) {
      violations.push(`.oxlintrc.json must enable plugin "${plugin}"`);
    }
  }
  if (input.rootOxlint.correctnessCategory !== "error") {
    violations.push('.oxlintrc.json must set categories.correctness to "error"');
  }
  if (input.rootOxlint.noExplicitAny !== "error") {
    violations.push('.oxlintrc.json must set typescript/no-explicit-any to "error"');
  }
  if (input.rootOxlint.noNonNullAssertion !== "error") {
    violations.push('.oxlintrc.json must set typescript/no-non-null-assertion to "error"');
  }
  if (input.rootOxlint.banTsComment !== "error") {
    violations.push('.oxlintrc.json must set typescript/ban-ts-comment to "error"');
  }
  if (!input.rootOxlint.nextOverrideHasPlugin) {
    violations.push(".oxlintrc.json must enable the nextjs plugin in Next.js overrides");
  }
  for (const appGlob of REQUIRED_NEXT_APPS) {
    if (!input.rootOxlint.nextOverrideFiles.includes(appGlob)) {
      violations.push(`.oxlintrc.json nextjs override must cover "${appGlob}"`);
    }
  }

  if (!input.jobsOxlint.extendsList.includes("../../.oxlintrc.json")) {
    violations.push('apps/jobs/.oxlintrc.json must extend "../../.oxlintrc.json"');
  }
  if (input.jobsOxlint.noConsole !== "error") {
    violations.push('apps/jobs/.oxlintrc.json must enforce no-console as "error"');
  }

  for (const pkg of input.packageLintScripts) {
    if (pkg.lintScript.trim() !== SINGLE_PASS_OXLINT_CMD) {
      violations.push(
        `${pkg.packagePath} declares non-Oxlint lint script "${pkg.lintScript}" instead of "${SINGLE_PASS_OXLINT_CMD}"`,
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
