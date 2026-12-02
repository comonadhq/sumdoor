import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  type DeployPipelineInput,
  type DeployTarget,
  verifyDeployPipeline,
} from "./deploy-filters";

const ROOT = resolve(import.meta.dir, "../..");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNeeds(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return [];
}

function readTransitivePackageDirs(): Readonly<Record<DeployTarget, readonly string[]>> {
  const pkgMap = new Map<string, { dir: string; deps: string[] }>();
  for (const pattern of [
    "apps/*/package.json",
    "packages/*/package.json",
    "tooling/package.json",
  ]) {
    for (const rel of new Bun.Glob(pattern).scanSync({ cwd: ROOT })) {
      const parsed: unknown = JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
      if (!isRecord(parsed) || typeof parsed.name !== "string") continue;
      const deps: string[] = [];
      for (const field of ["dependencies", "devDependencies"]) {
        const block = parsed[field];
        if (!isRecord(block)) continue;
        for (const [depName, depVer] of Object.entries(block)) {
          if (typeof depVer === "string" && depVer.startsWith("workspace:")) {
            deps.push(depName);
          }
        }
      }
      pkgMap.set(parsed.name, { dir: rel.replace(/\/package\.json$/, ""), deps });
    }
  }

  const closureOf = (rootName: string): readonly string[] => {
    const visited = new Set<string>();
    const dirs = new Set<string>();
    const stack = [rootName];
    for (let current = stack.pop(); current !== undefined; current = stack.pop()) {
      if (visited.has(current)) continue;
      visited.add(current);
      const node = pkgMap.get(current);
      if (node === undefined) continue;
      dirs.add(node.dir);
      for (const dep of node.deps) stack.push(dep);
    }
    return [...dirs].sort();
  };

  return {
    trigger: closureOf("@sumdoor/jobs-worker"),
    api: closureOf("@sumdoor/api"),
    dashboard: closureOf("@sumdoor/dashboard"),
    website: closureOf("@sumdoor/website"),
    docs: closureOf("@sumdoor/docs"),
  };
}

function readCurrentDeployInput(): DeployPipelineInput {
  const workflowRaw = readFileSync(join(ROOT, ".github/workflows/production.yml"), "utf8");
  const parsed: unknown = Bun.YAML.parse(workflowRaw);
  const workflow = isRecord(parsed) ? parsed : {};
  const concurrency = isRecord(workflow.concurrency) ? workflow.concurrency : {};
  const jobs = isRecord(workflow.jobs) ? workflow.jobs : {};

  const changesJob = isRecord(jobs.changes) ? jobs.changes : {};
  const changesSteps = Array.isArray(changesJob.steps) ? changesJob.steps.filter(isRecord) : [];
  const filterStep = changesSteps.find(
    (step) => typeof step.uses === "string" && step.uses.startsWith("dorny/paths-filter@"),
  );
  const filterWith = filterStep && isRecord(filterStep.with) ? filterStep.with : {};
  const filtersParsed: unknown = Bun.YAML.parse(
    typeof filterWith.filters === "string" ? filterWith.filters : "",
  );
  const filtersRecord = isRecord(filtersParsed) ? filtersParsed : {};
  const readPatterns = (key: DeployTarget): readonly string[] => {
    const raw = filtersRecord[key];
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  };

  const gatesJob = isRecord(jobs.gates) ? jobs.gates : {};
  const gatesSteps = Array.isArray(gatesJob.steps) ? gatesJob.steps.filter(isRecord) : [];
  const statusStep = gatesSteps.find((step) => step.id === "check_status");
  const statusRun = typeof statusStep?.run === "string" ? statusStep.run : "";
  const gatesWaitsForCheck =
    statusRun.includes("in_progress") &&
    statusRun.includes("Waiting for in-flight check.yml") &&
    statusRun.includes('conclusion != "success"');

  const jobOf = (name: string) => (isRecord(jobs[name]) ? jobs[name] : {});

  return {
    filters: {
      trigger: readPatterns("trigger"),
      api: readPatterns("api"),
      dashboard: readPatterns("dashboard"),
      website: readPatterns("website"),
      docs: readPatterns("docs"),
    },
    transitivePackageDirs: readTransitivePackageDirs(),
    gatesWaitsForCheck,
    websiteNeeds: asNeeds(jobOf("deploy-website").needs),
    docsNeeds: asNeeds(jobOf("deploy-docs").needs),
    dashboardNeeds: asNeeds(jobOf("deploy-dashboard").needs),
    cancelInProgress: concurrency["cancel-in-progress"] === true,
    dockerfileText: readFileSync(join(ROOT, "apps/api/Dockerfile"), "utf8"),
  };
}

describe("production deploy pipeline graph and caching", () => {
  test("[control:CI-DEPLOY-GRAPH] production.yml filters cover every transitive package dependency without over-triggering static sites", () => {
    const input = readCurrentDeployInput();
    expect(verifyDeployPipeline(input)).toEqual({ ok: true, checkedTargets: 5 });
  });

  test("[control:CI-DEPLOY-WAIT] refuses missing transitive dependencies, broad wildcards, blocking static sites on API, or missing BuildKit cache", () => {
    const base = readCurrentDeployInput();

    const missingDep = verifyDeployPipeline({
      ...base,
      filters: {
        ...base.filters,
        website: base.filters.website.filter((p) => p !== "packages/ui/**"),
      },
    });
    expect(missingDep.ok).toBe(false);
    if (!missingDep.ok) {
      expect(missingDep.violations[0]).toContain(
        "website filter misses transitive dependency packages/ui",
      );
    }

    const broadWildcard = verifyDeployPipeline({
      ...base,
      filters: { ...base.filters, docs: [...base.filters.docs, "packages/!(supabase)/**"] },
    });
    expect(broadWildcard.ok).toBe(false);

    const noWait = verifyDeployPipeline({ ...base, gatesWaitsForCheck: false });
    expect(noWait.ok).toBe(false);

    const blockedDocs = verifyDeployPipeline({
      ...base,
      docsNeeds: ["changes", "gates", "migrate", "deploy-api"],
    });
    expect(blockedDocs.ok).toBe(false);

    const cancelOn = verifyDeployPipeline({ ...base, cancelInProgress: true });
    expect(cancelOn.ok).toBe(false);

    const noBuildKit = verifyDeployPipeline({
      ...base,
      dockerfileText: "RUN turbo prune @sumdoor/api --docker\nRUN bun install --frozen-lockfile",
    });
    expect(noBuildKit.ok).toBe(false);
  });

  test("[control:CI-DEPLOY-DOCKER] apps/api/Dockerfile keeps turbo prune and BuildKit cache mount", () => {
    const dockerfile = readFileSync(join(ROOT, "apps/api/Dockerfile"), "utf8");
    expect(dockerfile).toContain("prune @sumdoor/api --docker");
    expect(dockerfile).toContain("--mount=type=cache,target=/root/.bun/install/cache");
  });
});
