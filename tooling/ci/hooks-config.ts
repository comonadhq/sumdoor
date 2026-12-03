export interface LefthookJob {
  readonly name: string;
  readonly glob?: string;
  readonly run: string;
  readonly stageFixed: boolean;
  readonly useStdin: boolean;
}

export interface HooksConfigInput {
  readonly prepareScript: string | undefined;
  readonly hasReactDoctorDep: boolean;
  readonly lefthookExists: boolean;
  readonly preCommitPiped: boolean;
  readonly preCommitJobs: readonly LefthookJob[];
  readonly prePushJobs: readonly LefthookJob[];
  readonly prePushScript: string | undefined;
  readonly prePushExecutable: boolean;
  readonly checkWorkflowYaml: string;
  readonly fullRunGlobs: readonly string[];
}

export type HooksConfigVerdict =
  { readonly kind: "valid" } | { readonly kind: "invalid"; readonly violations: readonly string[] };

const ZERO_SHA = "0000000000000000000000000000000000000000";
const REACT_WORKSPACES = ["apps/dashboard", "apps/website", "apps/docs", "packages/ui"] as const;

export function verifyHooksConfig(input: HooksConfigInput): HooksConfigVerdict {
  const violations: string[] = [];

  if (input.prepareScript === undefined) {
    violations.push("root package.json must define a prepare script to install lefthook");
  } else {
    if (!input.prepareScript.includes("lefthook install --reset-hooks-path")) {
      violations.push("prepare script must run lefthook install --reset-hooks-path");
    }
    if (!input.prepareScript.includes("CI")) {
      violations.push("prepare script must skip hook installation when CI is set");
    }
    if (!input.prepareScript.includes("git rev-parse --git-dir")) {
      violations.push("prepare script must guard against non-git environments");
    }
  }

  if (!input.lefthookExists) {
    violations.push("lefthook.yml must exist");
  } else {
    if (!input.preCommitPiped) {
      violations.push("lefthook.yml pre-commit must set piped: true");
    }

    const fmtJob = input.preCommitJobs.find((job) => job.name === "bun fmt");
    if (fmtJob === undefined) {
      violations.push("lefthook.yml pre-commit must include a bun fmt job");
    } else {
      if (!fmtJob.run.includes("bun fmt --no-script") || !fmtJob.run.includes("{staged_files}")) {
        violations.push("bun fmt pre-commit job must run bun fmt --no-script on {staged_files}");
      }
      if (!fmtJob.stageFixed) {
        violations.push("bun fmt pre-commit job must set stage_fixed: true");
      }
    }

    const lintJob = input.preCommitJobs.find((job) => job.name === "oxlint");
    if (lintJob === undefined) {
      violations.push("lefthook.yml pre-commit must include an oxlint job");
    } else if (
      !lintJob.run.includes("oxlint") ||
      !lintJob.run.includes("--deny-warnings") ||
      !lintJob.run.includes("{staged_files}")
    ) {
      violations.push("oxlint pre-commit job must run oxlint --deny-warnings on {staged_files}");
    }

    if (!input.hasReactDoctorDep) {
      violations.push(
        "root package.json devDependencies must declare react-doctor so bun.lock and licenses.ts audit it",
      );
    }

    for (const workspace of REACT_WORKSPACES) {
      const doctorJob = input.preCommitJobs.find(
        (job) =>
          job.run.includes("./node_modules/.bin/react-doctor") &&
          !job.run.includes("bunx") &&
          !job.run.includes("npx") &&
          job.run.includes(workspace) &&
          job.glob === `${workspace}/src/**/*.{ts,tsx}`,
      );
      if (doctorJob === undefined) {
        violations.push(
          `lefthook.yml pre-commit must include a local react-doctor job for ${workspace}`,
        );
      } else {
        for (const flag of [
          "--staged",
          "--scope lines",
          "--blocking error",
          "--no-score",
          "--no-supply-chain",
          "--yes",
        ]) {
          if (!doctorJob.run.includes(flag)) {
            violations.push(`react-doctor job for ${workspace} must pass ${flag}`);
          }
        }
      }
    }

    const prePushGate = input.prePushJobs.find((job) => job.run.includes("tooling/ci/pre-push.sh"));
    if (prePushGate === undefined) {
      violations.push("lefthook.yml pre-push must invoke tooling/ci/pre-push.sh");
    } else if (!prePushGate.useStdin) {
      violations.push("lefthook.yml pre-push gate job must set use_stdin: true");
    }
  }

  if (input.prePushScript === undefined) {
    violations.push("tooling/ci/pre-push.sh must exist");
  } else {
    if (!input.prePushExecutable) {
      violations.push("tooling/ci/pre-push.sh must have the executable bit set");
    }
    if (!input.prePushScript.includes("bun fmt --check")) {
      violations.push("tooling/ci/pre-push.sh must check formatting with bun fmt --check");
    }
    if (
      !input.prePushScript.includes("oxlint") ||
      !input.prePushScript.includes("--deny-warnings")
    ) {
      violations.push("tooling/ci/pre-push.sh must run oxlint --deny-warnings");
    }
    if (!input.prePushScript.includes("turbo") || !input.prePushScript.includes("typecheck")) {
      violations.push("tooling/ci/pre-push.sh must run affected Turborepo typecheck");
    }
    if (!input.prePushScript.includes("tooling/gates.ts")) {
      violations.push(
        "tooling/ci/pre-push.sh must compose format, lint, and typecheck via tooling/gates.ts",
      );
    }
    if (!input.prePushScript.includes(ZERO_SHA)) {
      violations.push("tooling/ci/pre-push.sh must skip delete-only branch pushes");
    }
    if (!input.prePushScript.includes("tooling/ci/check-commit-messages.ts")) {
      violations.push(
        "tooling/ci/pre-push.sh must check pushed commits via tooling/ci/check-commit-messages.ts",
      );
    }
  }

  if (!input.checkWorkflowYaml.includes("bun run lint")) {
    violations.push("CI check.yml must enforce lint to match local hooks");
  }
  if (!input.checkWorkflowYaml.includes("bun run typecheck")) {
    violations.push("CI check.yml must enforce typecheck to match local hooks");
  }

  if (!input.fullRunGlobs.includes("lefthook.yml")) {
    violations.push("tooling/ci/full-run-inputs.json must include lefthook.yml");
  }
  if (!input.fullRunGlobs.includes(".oxlintrc.json")) {
    violations.push("tooling/ci/full-run-inputs.json must include .oxlintrc.json");
  }

  if (violations.length === 0) {
    return { kind: "valid" };
  }
  return { kind: "invalid", violations };
}
