export interface HooksConfigInput {
  readonly prepareScript: string | undefined;
  readonly preCommitScript: string | undefined;
  readonly preCommitExecutable: boolean;
  readonly prePushScript: string | undefined;
  readonly prePushExecutable: boolean;
  readonly checkWorkflowYaml: string;
  readonly fullRunGlobs: readonly string[];
}

export type HooksConfigVerdict =
  { readonly kind: "valid" } | { readonly kind: "invalid"; readonly violations: readonly string[] };

const ZERO_SHA = "0000000000000000000000000000000000000000";

export function verifyHooksConfig(input: HooksConfigInput): HooksConfigVerdict {
  const violations: string[] = [];

  if (input.prepareScript === undefined) {
    violations.push("root package.json must define a prepare script to configure core.hooksPath");
  } else {
    if (!input.prepareScript.includes("git config core.hooksPath .githooks")) {
      violations.push("prepare script must configure git core.hooksPath .githooks");
    }
    if (!input.prepareScript.includes("CI")) {
      violations.push("prepare script must skip hook installation when CI is set");
    }
    if (!input.prepareScript.includes("git rev-parse --git-dir")) {
      violations.push("prepare script must guard against non-git environments");
    }
  }

  if (input.preCommitScript === undefined) {
    violations.push(".githooks/pre-commit must exist");
  } else {
    if (!input.preCommitExecutable) {
      violations.push(".githooks/pre-commit must have the executable bit set");
    }
    if (!input.preCommitScript.includes("git diff --cached")) {
      violations.push(".githooks/pre-commit must inspect staged files only");
    }
    if (!input.preCommitScript.includes("bun fmt")) {
      violations.push(".githooks/pre-commit must format staged files with bun fmt");
    }
    if (
      !input.preCommitScript.includes("biome") ||
      !input.preCommitScript.includes("--error-on-warnings")
    ) {
      violations.push(".githooks/pre-commit must run Biome with --error-on-warnings");
    }
    if (!input.preCommitScript.includes("--no-errors-on-unmatched")) {
      violations.push(
        ".githooks/pre-commit must pass --no-errors-on-unmatched for non-JS staged files",
      );
    }
    if (
      !input.preCommitScript.includes("git diff --quiet") ||
      !input.preCommitScript.includes('git show ":$file"')
    ) {
      violations.push(
        ".githooks/pre-commit must check staged index snapshots for partially staged files",
      );
    }
  }

  if (input.prePushScript === undefined) {
    violations.push(".githooks/pre-push must exist");
  } else {
    if (!input.prePushExecutable) {
      violations.push(".githooks/pre-push must have the executable bit set");
    }
    if (!input.prePushScript.includes("bun fmt --check")) {
      violations.push(".githooks/pre-push must check formatting with bun fmt --check");
    }
    if (
      !input.prePushScript.includes("biome") ||
      !input.prePushScript.includes("--error-on-warnings")
    ) {
      violations.push(".githooks/pre-push must run Biome with --error-on-warnings");
    }
    if (!input.prePushScript.includes("turbo") || !input.prePushScript.includes("typecheck")) {
      violations.push(".githooks/pre-push must run affected Turborepo typecheck");
    }
    if (!input.prePushScript.includes("tooling/gates.ts")) {
      violations.push(
        ".githooks/pre-push must compose format, lint, and typecheck via tooling/gates.ts",
      );
    }
    if (!input.prePushScript.includes(ZERO_SHA)) {
      violations.push(".githooks/pre-push must skip delete-only branch pushes");
    }
  }

  if (!input.checkWorkflowYaml.includes("bun run lint")) {
    violations.push("CI check.yml must enforce lint to match local hooks");
  }
  if (!input.checkWorkflowYaml.includes("bun run typecheck")) {
    violations.push("CI check.yml must enforce typecheck to match local hooks");
  }

  if (!input.fullRunGlobs.includes(".githooks/**")) {
    violations.push("tooling/ci/full-run-inputs.json must include .githooks/**");
  }

  if (violations.length === 0) {
    return { kind: "valid" };
  }
  return { kind: "invalid", violations };
}
