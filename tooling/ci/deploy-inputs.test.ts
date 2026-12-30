import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { gitEnv } from "../never-name";
import { DEPLOY_CHECKS, parseDeployFilters, selectDeployBuilds } from "./deploy-filters";
import { REPO_INVARIANT_TESTS } from "./select-affected";

const ROOT = resolve(import.meta.dir, "../..");
const filters = parseDeployFilters(
  readFileSync(join(ROOT, ".github/workflows/production.yml"), "utf8"),
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function bundledFiles(entrypoints: readonly string[], target: "bun" | "node") {
  const { metafile } = await Bun.build({
    entrypoints: entrypoints.map((file) => join(ROOT, file)),
    target,
    metafile: true,
  });
  return Object.keys(metafile?.inputs ?? {})
    .map((file) => relative(ROOT, resolve(file)))
    .filter((file) => !file.includes("node_modules/"))
    .sort();
}

const readTriggerBundleFiles = () =>
  bundledFiles(
    [...new Bun.Glob("apps/jobs/src/tasks/**/*.ts").scanSync({ cwd: ROOT })].filter(
      (file) => !file.endsWith(".test.ts"),
    ),
    "node",
  );

// `turbo prune` copies whole packages, and the API reads no file of the Supabase stack.
const isInert = (file: string) => file.startsWith("packages/supabase/supabase/");

/** What the API imports, and what `turbo prune` and each COPY of its Dockerfile put in the image. */
async function readApiImageFiles(): Promise<readonly string[]> {
  const imported = await bundledFiles(["apps/api/src/index.ts"], "bun");
  const out = mkdtempSync(join(tmpdir(), "sumdoor-prune-"));
  try {
    const prune = Bun.spawnSync(
      ["node_modules/.bin/turbo", "prune", "@sumdoor/api", "--docker", "--out-dir", out],
      { cwd: ROOT },
    );
    if (prune.exitCode !== 0) throw new Error(prune.stderr.toString());
    const dockerfile = readFileSync(join(ROOT, "apps/api/Dockerfile"), "utf8");
    const copied = [...dockerfile.matchAll(/^COPY (?:--from=pruner \/app\/)?(\w[^ ]*) /gm)]
      .map(([, path = ""]) => path)
      .filter((path) => !path.startsWith("out/"))
      .flatMap((path) => gitFiles(path));
    const pruned = ["full", "json"].flatMap((folder) => [
      ...new Bun.Glob("**").scanSync({ cwd: join(out, folder), dot: true }),
    ]);
    return [
      ...new Set([
        "apps/api/Dockerfile",
        "apps/api/fly.toml",
        ".dockerignore",
        ".npmrc",
        "bun.lock",
        ...copied,
        ...imported,
        ...pruned.filter((file) => !isInert(file)),
      ]),
    ].sort();
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const gitFiles = (path: string) =>
  execFileSync("git", ["ls-files", "--", path], { cwd: ROOT, encoding: "utf8", env: gitEnv() })
    .split("\n")
    .filter((file) => file !== "");

/** esbuild reads the closest package.json and tsconfig.json above each file, and its metafile names neither. */
function withConfigs(files: readonly string[]): readonly string[] {
  const tracked = new Set(gitFiles("."));
  const closest = (file: string, name: string): readonly string[] => {
    const directory = dirname(file);
    const config = join(directory, name);
    if (tracked.has(config)) return [config];
    return directory === "." ? [] : closest(directory, name);
  };
  return [
    ...new Set(
      files.flatMap((file) => [
        file,
        ...closest(file, "package.json"),
        ...closest(file, "tsconfig.json"),
      ]),
    ),
  ].sort();
}

const missedBy = (patterns: readonly string[], files: readonly string[]) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return files.filter((file) => !globs.some((glob) => glob.match(file)));
};

describe("the inputs of the deploy builds", () => {
  test("[control:DEPLOY-BUILD-INPUTS] the trigger and api filters hold each file that the two builds read", async () => {
    const { trigger, api } = filters;
    const installed = [".npmrc", "bun.lock", "bunfig.toml", "package.json"];
    const bundle = [
      ...installed,
      "apps/jobs/trigger.config.ts",
      ...withConfigs(await readTriggerBundleFiles()),
    ];
    const image = await readApiImageFiles();
    expect(REPO_INVARIANT_TESTS).toContain("tooling/ci/deploy-inputs.test.ts");
    expect(missedBy(trigger, bundle)).toEqual([]);
    expect(missedBy(api, image)).toEqual([]);
    for (const [patterns, files, pattern, file] of [
      [trigger, bundle, "bunfig.toml", "bunfig.toml"],
      [trigger, bundle, "packages/db/**", "packages/db/src/client.ts"],
      [trigger, bundle, "apps/api/package.json", "apps/api/package.json"],
      [trigger, bundle, "apps/api/tsconfig.json", "apps/api/tsconfig.json"],
      [trigger, bundle, ".npmrc", ".npmrc"],
      [api, image, ".dockerignore", ".dockerignore"],
      [api, image, ".gitignore", ".gitignore"],
      [api, image, ".npmrc", ".npmrc"],
      [api, image, "bunfig.toml", "bunfig.toml"],
      [api, image, "packages/i18n/**", "packages/i18n/package.json"],
      [api, image, "tooling/stubs/sharp/**", "tooling/stubs/sharp/package.json"],
    ] as const) {
      const others = patterns.filter((candidate) => candidate !== pattern);
      expect(missedBy(others, files)).toContain(file);
    }
  });

  test("[control:DEPLOY-BUILD-SELECT] a change selects the builds whose deploy reads it", () => {
    for (const [path, builds] of [
      ["docs/DEPLOYMENT.md", []],
      ["apps/dashboard/src/app/layout.tsx", []],
      ["packages/supabase/supabase/seed.sql", []],
      [".gitignore", ["api"]],
      [".npmrc", ["trigger", "api"]],
      ["apps/api/Dockerfile", ["api"]],
      ["tooling/stubs/sharp/index.js", ["api"]],
      ["apps/api/package.json", ["trigger", "api"]],
      ["apps/api/tsconfig.json", ["trigger", "api"]],
      ["apps/jobs/src/tasks/fx/daily.ts", ["trigger"]],
      ["packages/i18n/package.json", ["trigger", "api"]],
      [".github/workflows/production.yml", ["trigger", "api"]],
      [".github/workflows/check.yml", ["trigger", "api"]],
      [".github/actions/setup/action.yml", ["trigger", "api"]],
      ["tooling/ci/deploy-build.ts", ["trigger", "api"]],
      ["tooling/ci/deploy-filters.ts", ["trigger", "api"]],
      ["tooling/ci/select-affected.ts", ["trigger", "api"]],
      ["tooling/ci/trigger-index.ts", ["trigger", "api"]],
    ] as const) {
      expect([path, selectDeployBuilds(filters, ["README.md", path])]).toEqual([path, builds]);
    }
    expect(selectDeployBuilds(filters, [])).toEqual([]);
    expect(selectDeployBuilds(filters, undefined)).toEqual(["trigger", "api"]);
    expect(() => parseDeployFilters("jobs: {}")).toThrow("no path filter for trigger");
  });

  test("[control:DEPLOY-BUILD-COVER] each deploy job of production.yml has a job of check.yml that runs its build", () => {
    const jobsOf = (file: string) => {
      const parsed: unknown = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8"));
      return isRecord(parsed) && isRecord(parsed.jobs) ? parsed.jobs : {};
    };
    const deploys = Object.keys(jobsOf(".github/workflows/production.yml")).filter((name) =>
      name.startsWith("deploy-"),
    );
    expect(deploys.sort()).toEqual(
      Object.keys(DEPLOY_CHECKS)
        .map((target) => `deploy-${target}`)
        .sort(),
    );
    const checks = jobsOf(".github/workflows/check.yml");
    expect(Object.values(DEPLOY_CHECKS).filter((name) => !isRecord(checks[name]))).toEqual([]);
    const scriptOf = (file: string) => {
      const parsed: unknown = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
      return isRecord(parsed) && isRecord(parsed.scripts) ? parsed.scripts.build : undefined;
    };
    expect(JSON.stringify(checks.build)).toContain('"run":"bun run build"');
    expect(scriptOf("package.json")).toMatch(/^turbo build(?! .*--filter)/);
    for (const [target, name] of Object.entries(DEPLOY_CHECKS)) {
      if (name === "build") expect(scriptOf(`apps/${target}/package.json`)).toContain("next build");
    }
  });
});
