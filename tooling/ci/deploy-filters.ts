export type DeployTarget = "trigger" | "api" | "dashboard" | "website" | "docs";

export type DeployPipelineInput = {
  readonly filters: Readonly<Record<DeployTarget, readonly string[]>>;
  readonly transitivePackageDirs: Readonly<Record<DeployTarget, readonly string[]>>;
  readonly triggerBundleAppFiles: readonly string[];
  readonly gatesWaitsForCheck: boolean;
  readonly websiteNeeds: readonly string[];
  readonly docsNeeds: readonly string[];
  readonly dashboardNeeds: readonly string[];
  readonly cancelInProgress: boolean;
  readonly dockerfileText: string;
};

export type DeployPipelineVerdict =
  | { readonly ok: true; readonly checkedTargets: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const TARGETS: readonly DeployTarget[] = ["trigger", "api", "dashboard", "website", "docs"];

function coversDir(patterns: readonly string[], dir: string): boolean {
  return patterns.some((pattern) => {
    if (pattern === `${dir}/**`) return true;
    if (dir === "packages/supabase" && pattern === "packages/supabase/src/**") return true;
    return false;
  });
}

export function verifyDeployPipeline(input: DeployPipelineInput): DeployPipelineVerdict {
  const violations: string[] = [];

  if (input.cancelInProgress !== false) {
    violations.push("production.yml must set concurrency.cancel-in-progress to false");
  }
  if (!input.gatesWaitsForCheck) {
    violations.push(
      "production.yml gates must wait for an in-flight check.yml run on GITHUB_SHA before falling back",
    );
  }
  if (input.websiteNeeds.includes("deploy-api") || input.websiteNeeds.includes("migrate")) {
    violations.push("deploy-website must not wait on migrate or deploy-api");
  }
  if (input.docsNeeds.includes("deploy-api") || input.docsNeeds.includes("migrate")) {
    violations.push("deploy-docs must not wait on migrate or deploy-api");
  }
  if (!input.dashboardNeeds.includes("deploy-api") || !input.dashboardNeeds.includes("migrate")) {
    violations.push("deploy-dashboard must wait on migrate and deploy-api");
  }

  for (const target of TARGETS) {
    const patterns = input.filters[target];
    if (patterns.includes("packages/!(supabase)/**")) {
      violations.push(
        `${target} filter uses broad packages/!(supabase)/** instead of explicit transitive package dependencies`,
      );
    }
    for (const pkgDir of input.transitivePackageDirs[target]) {
      if (!pkgDir.startsWith("packages/")) continue;
      if (!coversDir(patterns, pkgDir)) {
        violations.push(`${target} filter misses transitive dependency ${pkgDir}`);
      }
    }
  }

  for (const file of input.triggerBundleAppFiles) {
    if (!input.filters.trigger.some((pattern) => new Bun.Glob(pattern).match(file))) {
      violations.push(`trigger filter misses bundled file ${file}`);
    }
  }

  for (const staticTarget of ["website", "docs"] as const) {
    const patterns = input.filters[staticTarget];
    for (const backendPkg of ["packages/ledger", "packages/db", "packages/mcp"]) {
      if (coversDir(patterns, backendPkg)) {
        violations.push(`${staticTarget} filter over-triggers on backend package ${backendPkg}`);
      }
    }
  }

  if (
    !input.dockerfileText.includes("turbo") ||
    !input.dockerfileText.includes("prune @sumdoor/api --docker")
  ) {
    violations.push("apps/api/Dockerfile must prune @sumdoor/api with turbo prune --docker");
  }
  if (!input.dockerfileText.includes("--mount=type=cache,target=/root/.bun/install/cache")) {
    violations.push("apps/api/Dockerfile must mount BuildKit cache for /root/.bun/install/cache");
  }

  return violations.length === 0
    ? { ok: true, checkedTargets: TARGETS.length }
    : { ok: false, violations };
}

export type DeployFilters = DeployPipelineInput["filters"];

/** The job of check.yml that runs the production build of each deploy. */
export const DEPLOY_CHECKS = {
  trigger: "deploy-build",
  api: "deploy-build",
  dashboard: "build",
  website: "build",
  docs: "build",
} as const satisfies Readonly<Record<DeployTarget, string>>;

export type DeployBuild = {
  [Target in DeployTarget]: (typeof DEPLOY_CHECKS)[Target] extends "deploy-build" ? Target : never;
}[DeployTarget];

export const DEPLOY_BUILDS: readonly DeployBuild[] = ["trigger", "api"];

// A change to the check runs the check.
const CHECK_INPUTS = [
  ".github/actions/setup/action.yml",
  ".github/workflows/check.yml",
  "tooling/ci/deploy-build.ts",
  "tooling/ci/deploy-filters.ts",
  "tooling/ci/select-affected.ts",
  "tooling/ci/trigger-index.ts",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseDeployFilters(productionYaml: string): DeployFilters {
  const parsed: unknown = Bun.YAML.parse(productionYaml);
  const jobs = isRecord(parsed) && isRecord(parsed.jobs) ? parsed.jobs : {};
  const changes = isRecord(jobs.changes) ? jobs.changes.steps : undefined;
  const filter = (Array.isArray(changes) ? changes.filter(isRecord) : []).find(
    (step) => typeof step.uses === "string" && step.uses.startsWith("dorny/paths-filter@"),
  );
  const source = isRecord(filter?.with) ? filter.with.filters : undefined;
  const filters: unknown = typeof source === "string" ? Bun.YAML.parse(source) : undefined;
  const patternsOf = (target: DeployTarget): readonly string[] => {
    const raw = isRecord(filters) ? filters[target] : undefined;
    const patterns = Array.isArray(raw) ? raw.filter((item) => typeof item === "string") : [];
    if (patterns.length === 0) throw new Error(`production.yml has no path filter for ${target}`);
    return patterns;
  };
  return {
    trigger: patternsOf("trigger"),
    api: patternsOf("api"),
    dashboard: patternsOf("dashboard"),
    website: patternsOf("website"),
    docs: patternsOf("docs"),
  };
}

/** The builds that the changed paths need. An unknown diff needs each build. */
export function selectDeployBuilds(
  filters: DeployFilters,
  changed: readonly string[] | undefined,
): readonly DeployBuild[] {
  if (changed === undefined) return DEPLOY_BUILDS;
  return DEPLOY_BUILDS.filter((build) => {
    const globs = [...filters[build], ...CHECK_INPUTS].map((pattern) => new Bun.Glob(pattern));
    return changed.some((path) => globs.some((glob) => glob.match(path)));
  });
}
