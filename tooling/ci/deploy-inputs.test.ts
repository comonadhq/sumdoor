import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { gitEnv } from "../never-name";
import { parseDeployFilters } from "./deploy-filters";
import { REPO_INVARIANT_TESTS } from "./select-affected";

const ROOT = resolve(import.meta.dir, "../..");
const filters = parseDeployFilters(
  readFileSync(join(ROOT, ".github/workflows/production.yml"), "utf8"),
);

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

// `turbo prune` copies whole packages, and the API reads none of these files.
const isInert = (file: string) =>
  file.endsWith(".gitignore") || file.startsWith("packages/supabase/supabase/");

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
    const pruned = [...new Bun.Glob("**").scanSync({ cwd: join(out, "full"), dot: true })];
    return [
      ...new Set([
        "apps/api/Dockerfile",
        "apps/api/fly.toml",
        ".dockerignore",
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

const missedBy = (patterns: readonly string[], files: readonly string[]) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return files.filter((file) => !globs.some((glob) => glob.match(file)));
};

describe("the inputs of the deploy builds", () => {
  test("[control:DEPLOY-BUILD-INPUTS] the trigger and api filters hold each file that the two builds read", async () => {
    const { trigger, api } = filters;
    const installed = ["bun.lock", "bunfig.toml", "package.json"];
    const bundle = [
      ...installed,
      "apps/jobs/trigger.config.ts",
      ...(await readTriggerBundleFiles()),
    ];
    const image = await readApiImageFiles();
    expect(REPO_INVARIANT_TESTS).toContain("tooling/ci/deploy-inputs.test.ts");
    expect(missedBy(trigger, bundle)).toEqual([]);
    expect(missedBy(api, image)).toEqual([]);
    for (const [patterns, files, pattern, file] of [
      [trigger, bundle, "bunfig.toml", "bunfig.toml"],
      [trigger, bundle, "packages/db/**", "packages/db/src/client.ts"],
      [api, image, ".dockerignore", ".dockerignore"],
      [api, image, "bunfig.toml", "bunfig.toml"],
      [api, image, "packages/i18n/**", "packages/i18n/package.json"],
      [api, image, "tooling/stubs/sharp/**", "tooling/stubs/sharp/package.json"],
    ] as const) {
      const others = patterns.filter((candidate) => candidate !== pattern);
      expect(missedBy(others, files)).toContain(file);
    }
  });
});
