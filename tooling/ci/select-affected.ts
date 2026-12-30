import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, posix, relative, resolve } from "node:path";

import { gitEnv } from "../never-name";
import { baseRef } from "../proof-scope";
import { type DeployBuild, parseDeployFilters, selectDeployBuilds } from "./deploy-filters";
import {
  classifyPool,
  DEFAULT_DB_SHARDS,
  DEFAULT_UNIT_SHARDS,
  discoverRunnableTestFiles,
  groupFilesByWorkspace,
  ROOT,
  toBunExactPath,
} from "./shard-tests";

export interface FullRunInputsConfig {
  readonly version: 1;
  readonly description: string;
  readonly globs: readonly string[];
}

export interface WorkspacePackageInfo {
  readonly name: string;
  readonly dir: string;
  readonly exports?: Readonly<Record<string, string>>;
}

export interface SelectionInput {
  readonly event: string;
  readonly changedFiles: readonly string[];
  readonly deletedFiles?: readonly string[];
  readonly allTestFiles: readonly string[];
  readonly fullRunGlobs: readonly string[];
  readonly reverseGraph: ReadonlyMap<string, ReadonlySet<string>>;
  readonly workspacePackages: readonly WorkspacePackageInfo[];
}

export type SelectionVerdict =
  | {
      readonly mode: "full";
      readonly reason: string;
      readonly unitFiles: readonly string[];
      readonly dbFiles: readonly string[];
      readonly runDbIntegrity: true;
    }
  | {
      readonly mode: "affected";
      readonly reason: string;
      readonly unitFiles: readonly string[];
      readonly dbFiles: readonly string[];
      readonly runDbIntegrity: boolean;
    }
  | {
      readonly mode: "error";
      readonly reason: string;
      readonly uncoveredFiles: readonly string[];
    };

export interface TestPlanFile {
  readonly version: 1;
  readonly mode: "full" | "affected";
  readonly reason: string;
  readonly unitFiles: readonly string[];
  readonly dbFiles: readonly string[];
  readonly runDbIntegrity: boolean;
  readonly unitShardCount: number;
  readonly dbShardCount: number;
}

export const DEFAULT_FULL_RUN_INPUTS_PATH = "tooling/ci/full-run-inputs.json";
const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".sql",
  ".css",
  ".mdx",
  ".sh",
]);
const CODE_ROOTS = ["apps/", "packages/", "tooling/"] as const;
const MUTATION_GATE = "tooling/after-mutation-gate.test.ts";
export const REPO_INVARIANT_TESTS = [
  "packages/ui/src/lib/raw-palette.test.ts",
  MUTATION_GATE,
  "tooling/b03-preservation.test.ts",
  "tooling/boundaries.test.ts",
  "tooling/ci/deploy-filters.test.ts",
  "tooling/ci/deploy-inputs.test.ts",
  "tooling/conflict-markers.test.ts",
  "tooling/docs-check.test.ts",
  "tooling/fx-rates-writers.test.ts",
  "tooling/lint/chart-islands.test.ts",
  "tooling/lint/copy-literals.test.ts",
  "tooling/lint/logo-img.test.ts",
  "tooling/lint/ui-sdk.test.ts",
  "tooling/market-defaults.test.ts",
  "tooling/mcp-boundaries.test.ts",
  "tooling/model-ids.test.ts",
  "tooling/never-build.test.ts",
  "tooling/never-name.test.ts",
  "tooling/package-names.test.ts",
  "tooling/parity/doors.test.ts",
  "tooling/proof-scope.test.ts",
  "tooling/runtime-deps.test.ts",
  "tooling/runtime-imports.test.ts",
  "tooling/toolchain.test.ts",
] as const;

const COMMENT = String.raw`\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/`;
const NAMED_BINDINGS = String.raw`\{(?:[^{};\/]|${COMMENT})*\}`;
const MODULE_STRING_NAME = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;
const STAR_CLAUSE = String.raw`\*(?:(?:\s|${COMMENT})*\bas\b(?:\s|${COMMENT})*(?:${MODULE_STRING_NAME}))?`;
const IMPORT_CLAUSE = String.raw`(?:[\p{ID_Continue}$\s,]|${COMMENT}|${NAMED_BINDINGS}|${STAR_CLAUSE})*?`;

const IMPORT_PATTERNS = [
  new RegExp(String.raw`\b(?:import|export)\b${IMPORT_CLAUSE}\bfrom\s+["']([^"'\n]+)["']`, "gu"),
  /\bimport\s+["']([^"'\n]+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseFullRunInputs(raw: string): FullRunInputsConfig {
  const parsed: unknown = JSON.parse(raw);
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    typeof parsed.description !== "string" ||
    !Array.isArray(parsed.globs)
  ) {
    throw new Error("invalid full-run-inputs.json: expected { version: 1, description, globs }");
  }
  const globs = parsed.globs.filter((g): g is string => typeof g === "string" && g.length > 0);
  if (globs.length === 0) {
    throw new Error("invalid full-run-inputs.json: globs must be non-empty");
  }
  return { version: 1, description: parsed.description, globs };
}

export function isSourceFile(file: string): boolean {
  if (!CODE_ROOTS.some((root) => file.startsWith(root))) return false;
  return SOURCE_EXTENSIONS.has(extname(file));
}

export function extractImportSpecifiers(sourceText: string): string[] {
  const specs = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of sourceText.matchAll(pattern)) {
      const spec = match[1];
      if (spec !== undefined && spec.length > 0) specs.add(spec);
    }
  }
  return [...specs];
}

function resolveRelativeTarget(
  importerFile: string,
  spec: string,
  trackedSet: ReadonlySet<string>,
): string | undefined {
  const baseDir = posix.dirname(importerFile);
  const raw = posix.normalize(posix.join(baseDir, spec));
  const candidates = [
    raw,
    `${raw}.ts`,
    `${raw}.tsx`,
    `${raw}.mts`,
    `${raw}.cts`,
    `${raw}.js`,
    `${raw}.jsx`,
    `${raw}.json`,
    `${raw}/index.ts`,
    `${raw}/index.tsx`,
    `${raw}/index.js`,
  ];
  if (raw.endsWith(".js") || raw.endsWith(".mjs")) {
    const stem = raw.slice(0, raw.lastIndexOf("."));
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`);
  }
  return candidates.find((candidate) => trackedSet.has(candidate));
}

function resolveWorkspaceTarget(
  pkg: WorkspacePackageInfo,
  subpath: string | undefined,
  trackedSet: ReadonlySet<string>,
): string | undefined {
  const exportKey = subpath ? `./${subpath}` : ".";
  const exportsMap = pkg.exports ?? {};
  const direct = exportsMap[exportKey];
  if (direct !== undefined) {
    const resolved = resolveRelativeTarget(`${pkg.dir}/package.json`, direct, trackedSet);
    if (resolved !== undefined) return resolved;
  }
  if (subpath !== undefined) {
    for (const [pattern, target] of Object.entries(exportsMap)) {
      const starIdx = pattern.indexOf("*");
      if (starIdx === -1) continue;
      const prefix = pattern.slice(0, starIdx);
      const suffix = pattern.slice(starIdx + 1);
      if (exportKey.startsWith(prefix) && exportKey.endsWith(suffix)) {
        const matched = exportKey.slice(prefix.length, exportKey.length - suffix.length);
        const expanded = target.replaceAll("*", () => matched);
        const resolved = resolveRelativeTarget(`${pkg.dir}/package.json`, expanded, trackedSet);
        if (resolved !== undefined) return resolved;
      }
    }
    const bySrc = resolveRelativeTarget(`${pkg.dir}/src/__anchor__.ts`, `./${subpath}`, trackedSet);
    if (bySrc !== undefined) return bySrc;
    return resolveRelativeTarget(`${pkg.dir}/package.json`, `./${subpath}`, trackedSet);
  }
  return (
    resolveRelativeTarget(`${pkg.dir}/package.json`, "./src/index.ts", trackedSet) ??
    resolveRelativeTarget(`${pkg.dir}/package.json`, "./index.ts", trackedSet)
  );
}

export function buildReverseImportGraph(
  trackedFiles: readonly string[],
  readFile: (file: string) => string,
  workspacePackages: readonly WorkspacePackageInfo[],
): Map<string, Set<string>> {
  const trackedSet = new Set(trackedFiles);
  const pkgByName = new Map(workspacePackages.map((pkg) => [pkg.name, pkg]));

  const reverse = new Map<string, Set<string>>();
  const addEdge = (target: string, importer: string) => {
    let set = reverse.get(target);
    if (set === undefined) {
      set = new Set<string>();
      reverse.set(target, set);
    }
    set.add(importer);
  };

  for (const file of trackedFiles) {
    if (!isSourceFile(file)) continue;
    const text = readFile(file);
    for (const spec of extractImportSpecifiers(text)) {
      if (spec.startsWith("./") || spec.startsWith("../")) {
        const resolved = resolveRelativeTarget(file, spec, trackedSet);
        if (resolved !== undefined) addEdge(resolved, file);
        continue;
      }
      if (spec.startsWith("@/")) {
        const pkg = workspacePackages.find((p) => file.startsWith(`${p.dir}/`));
        if (pkg !== undefined) {
          const resolved = resolveRelativeTarget(
            `${pkg.dir}/src/__anchor__.ts`,
            `./${spec.slice(2)}`,
            trackedSet,
          );
          if (resolved !== undefined) addEdge(resolved, file);
        }
        continue;
      }
      if (spec.startsWith("@sumdoor/")) {
        const parts = spec.split("/");
        const pkgName = `${parts[0]}/${parts[1]}`;
        const subpath = parts.length > 2 ? parts.slice(2).join("/") : undefined;
        const pkg = pkgByName.get(pkgName);
        if (pkg !== undefined) {
          const resolved = resolveWorkspaceTarget(pkg, subpath, trackedSet);
          if (resolved !== undefined) addEdge(resolved, file);
        }
      }
    }
  }

  return reverse;
}

const EXPLICIT_FILE_TEST_MAP: Readonly<Record<string, readonly string[]>> = {
  ".env.example": [
    "tooling/ci/pinned-day.test.ts",
    "tooling/scripts/dev-bootstrap.test.ts",
    "tooling/stack/app-ports.test.ts",
    "tooling/stack/new.test.ts",
  ],
  "apps/api/Dockerfile": ["tooling/ci/deploy-filters.test.ts"],
  "apps/api/fly.toml": [
    "apps/api/src/__tests__/logger-redaction.test.ts",
    "tooling/ci/deploy-build.test.ts",
    "tooling/scripts/production-migrate.test.ts",
  ],
  "apps/api/fly.preview.toml": [
    "apps/api/src/__tests__/logger-redaction.test.ts",
    "tooling/scripts/production-migrate.test.ts",
  ],
  "apps/api/src/__snapshots__/openapi.json": ["apps/api/src/__tests__/openapi.snapshot.test.ts"],
  "apps/api/src/mcp/tools.snapshot.json": ["apps/api/src/mcp/tools.snapshot.test.ts"],
  "packages/cli/src/bin.ts": ["packages/cli/src/cli.test.ts"],
  "packages/cli/src/__snapshots__/commands.json": [
    "packages/cli/src/cli.test.ts",
    "tooling/parity/doors.test.ts",
  ],
  "packages/db/certs/supabase-prod-ca-2021.crt": ["packages/db/src/client.test.ts"],
  "packages/i18n/locales.json": [
    "packages/i18n/src/catalogue.test.ts",
    "packages/i18n/src/runtime.test.ts",
    "tooling/lint/copy-literals.test.ts",
    "tooling/seed-reference.test.ts",
  ],
  "packages/inbox/src/calibration.test.ts": [
    "packages/inbox/src/score.test.ts",
    "tooling/eval/inbox.test.ts",
  ],
  "tooling/pg-tap.ts": ["tooling/pg-tap.test.ts"],
  "tooling/auth/sign-in-link.ts": [
    "tooling/scripts/dev-bootstrap.test.ts",
    "tooling/scripts/dev-bootstrap-errors.test.ts",
  ],
  "tooling/scripts/dev-bootstrap.sh": [
    "tooling/scripts/dev-bootstrap.test.ts",
    "tooling/scripts/dev-bootstrap-errors.test.ts",
  ],
  "tooling/ledger.ts": ["tooling/docs-check.test.ts"],
  "tooling/ledger.test.ts": ["tooling/docs-check.test.ts"],
  "tooling/stack/studio-parser-correspondence.ts": ["tooling/proof-scope.test.ts"],
};

function addTestsUnderPrefix(
  prefix: string,
  allTestSet: ReadonlySet<string>,
  selected: Set<string>,
): void {
  for (const t of allTestSet) {
    if (t.startsWith(prefix)) selected.add(t);
  }
}

function appRootOf(file: string): string | undefined {
  const parts = file.split("/");
  if ((parts[0] === "apps" || parts[0] === "packages") && parts[1] !== undefined) {
    return `${parts[0]}/${parts[1]}/`;
  }
  return undefined;
}

function addNonImportAffectedTests(
  changedFile: string,
  allTestSet: ReadonlySet<string>,
  selected: Set<string>,
): void {
  const mapped = EXPLICIT_FILE_TEST_MAP[changedFile];
  if (mapped !== undefined) {
    for (const t of mapped) {
      if (allTestSet.has(t)) selected.add(t);
    }
    return;
  }
  if (
    changedFile.startsWith("apps/api/src/trpc/routers/") &&
    isSourceFile(changedFile) &&
    allTestSet.has(MUTATION_GATE)
  ) {
    selected.add(MUTATION_GATE);
  }
  if (
    changedFile.startsWith("packages/recurring/") ||
    changedFile === "tooling/eval/recurring.ts"
  ) {
    addTestsUnderPrefix("packages/recurring/src/", allTestSet, selected);
    const replay = "tooling/eval/recurring.test.ts";
    if (allTestSet.has(replay)) selected.add(replay);
    return;
  }
  const isImportHistory =
    changedFile.startsWith("packages/import/goldens/") && changedFile.endsWith(".rows.json");
  for (const [prefix, suite] of [
    ["packages/ledger/goldens/transfers/", "packages/ledger/src/transfers.test.ts"],
    ["packages/ledger/goldens/sankey/", "packages/ledger/src/sankey.test.ts"],
    ["packages/ledger/goldens/transfers/goldens.json", "packages/ledger/src/sankey.test.ts"],
    ["packages/matching/goldens/", "packages/matching/src/dedup.test.ts"],
  ] as const) {
    if ((isImportHistory || changedFile.startsWith(prefix)) && allTestSet.has(suite)) {
      selected.add(suite);
    }
  }
  if (changedFile.startsWith("tooling/auth/fixtures/")) {
    if (allTestSet.has("tooling/auth/push-hosted-auth.test.ts")) {
      selected.add("tooling/auth/push-hosted-auth.test.ts");
    }
    return;
  }
  if (changedFile.startsWith("tooling/forecast/fixtures/")) {
    for (const t of [
      "tooling/forecast.test.ts",
      "tooling/forecast/samples.test.ts",
      "tooling/forecast/schedule.test.ts",
    ]) {
      if (allTestSet.has(t)) selected.add(t);
    }
    return;
  }
  if (changedFile.startsWith("packages/i18n/messages/")) {
    for (const t of [
      "packages/i18n/src/catalogue.test.ts",
      "packages/i18n/src/runtime.test.ts",
      "tooling/lint/copy-literals.test.ts",
    ]) {
      if (allTestSet.has(t)) selected.add(t);
    }
    return;
  }
  if (
    changedFile.startsWith("packages/ui/src/styles/") ||
    changedFile === "packages/ui/postcss.config.mjs"
  ) {
    addTestsUnderPrefix("packages/ui/src/styles/", allTestSet, selected);
    return;
  }
  if (
    changedFile.startsWith("apps/dashboard/public/") ||
    changedFile.startsWith("apps/website/public/")
  ) {
    if (allTestSet.has("packages/ui/src/brand/brand.test.ts")) {
      selected.add("packages/ui/src/brand/brand.test.ts");
    }
    return;
  }
  if (
    changedFile.endsWith("/next.config.ts") ||
    changedFile.endsWith("/vercel.ts") ||
    changedFile.endsWith("/postcss.config.mjs") ||
    changedFile === "apps/jobs/trigger.config.ts" ||
    changedFile.startsWith("apps/dashboard/src/test/")
  ) {
    const root = appRootOf(changedFile);
    if (root !== undefined) addTestsUnderPrefix(root, allTestSet, selected);
    return;
  }
  if (changedFile.startsWith("apps/docs/")) {
    addTestsUnderPrefix("apps/docs/", allTestSet, selected);
    if (allTestSet.has("tooling/docs-check.test.ts")) selected.add("tooling/docs-check.test.ts");
    return;
  }
  if (changedFile.endsWith(".test-d.ts")) {
    const sibling = changedFile.replace(/\.test-d\.ts$/, ".test.ts");
    if (allTestSet.has(sibling)) {
      selected.add(sibling);
    } else {
      const root = appRootOf(changedFile);
      if (root !== undefined) addTestsUnderPrefix(root, allTestSet, selected);
    }
    return;
  }
  if (selected.size > 0) return;

  if (changedFile.startsWith("apps/website/")) {
    addTestsUnderPrefix("apps/website/", allTestSet, selected);
    if (allTestSet.has("packages/ui/src/lib/raw-palette.test.ts")) {
      selected.add("packages/ui/src/lib/raw-palette.test.ts");
    }
    return;
  }
  if (changedFile.startsWith("apps/dashboard/")) {
    addTestsUnderPrefix("apps/dashboard/", allTestSet, selected);
    if (allTestSet.has("packages/ui/src/lib/raw-palette.test.ts")) {
      selected.add("packages/ui/src/lib/raw-palette.test.ts");
    }
    return;
  }
  if (changedFile.startsWith("packages/ui/")) {
    for (const t of [
      "packages/ui/src/styles/classes.test.ts",
      "packages/ui/src/lib/raw-palette.test.ts",
      "tooling/lint/ui-sdk.test.ts",
    ]) {
      if (allTestSet.has(t)) selected.add(t);
    }
  }
}

function addInvariantTests(
  changedFiles: readonly string[],
  allTestSet: ReadonlySet<string>,
  selected: Set<string>,
): void {
  for (const invariantTest of REPO_INVARIANT_TESTS) {
    if (allTestSet.has(invariantTest)) selected.add(invariantTest);
  }
  if (changedFiles.some((file) => file.startsWith("packages/ui/src/"))) {
    if (allTestSet.has("packages/ui/src/styles/classes.test.ts")) {
      selected.add("packages/ui/src/styles/classes.test.ts");
    }
  }
  for (const name of ["categories", "llm", "matching"]) {
    const src = `packages/${name}/src/`;
    const purity = `${src}purity.test.ts`;
    if (allTestSet.has(purity) && changedFiles.some((file) => file.startsWith(src))) {
      selected.add(purity);
    }
  }
  if (changedFiles.some((file) => file.startsWith("apps/jobs/src/tasks/"))) {
    for (const t of ["apps/jobs/src/gated-cron.test.ts", "apps/jobs/src/queues.test.ts"]) {
      if (allTestSet.has(t)) selected.add(t);
    }
  }
}

export function selectAffectedTests(input: SelectionInput): SelectionVerdict {
  const allUnit = input.allTestFiles.filter((file) => classifyPool(file) === "unit").sort();
  const allDb = input.allTestFiles.filter((file) => classifyPool(file) === "db").sort();

  if (input.event !== "pull_request") {
    return {
      mode: "full",
      reason: `event ${input.event} always runs full suite`,
      unitFiles: allUnit,
      dbFiles: allDb,
      runDbIntegrity: true,
    };
  }

  const deletedSet = new Set(input.deletedFiles ?? []);
  const allTouched = [...new Set([...input.changedFiles, ...deletedSet])];

  if (allTouched.length === 0) {
    return {
      mode: "full",
      reason: "no changed files reported; failing safe to full suite",
      unitFiles: allUnit,
      dbFiles: allDb,
      runDbIntegrity: true,
    };
  }

  const compiledGlobs = input.fullRunGlobs.map((pattern) => ({
    pattern,
    glob: new Bun.Glob(pattern),
  }));
  for (const file of allTouched) {
    const hit = compiledGlobs.find((entry) => entry.glob.match(file));
    if (hit !== undefined) {
      return {
        mode: "full",
        reason: `full-run input matched (${hit.pattern}): ${file}`,
        unitFiles: allUnit,
        dbFiles: allDb,
        runDbIntegrity: true,
      };
    }
  }

  const deletedSources = [...deletedSet].filter(isSourceFile).sort();
  if (deletedSources.length > 0) {
    return {
      mode: "full",
      reason: `deleted source files cannot be resolved in reverse graph; failing safe to full suite: ${deletedSources.join(", ")}`,
      unitFiles: allUnit,
      dbFiles: allDb,
      runDbIntegrity: true,
    };
  }

  const allTestSet = new Set(input.allTestFiles);
  const selected = new Set<string>();
  const uncoveredSources: string[] = [];
  const activeChanged = input.changedFiles.filter((file) => !deletedSet.has(file));

  for (const deleted of deletedSet) {
    addNonImportAffectedTests(deleted, allTestSet, selected);
  }

  for (const changed of activeChanged) {
    const reachedForFile = new Set<string>();
    const visited = new Set<string>([changed]);
    const queue: string[] = [changed];

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      if (allTestSet.has(current)) reachedForFile.add(current);
      const importers = input.reverseGraph.get(current);
      if (importers !== undefined) {
        for (const next of importers) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
    }

    addNonImportAffectedTests(changed, allTestSet, reachedForFile);

    if (reachedForFile.size === 0 && isSourceFile(changed)) {
      uncoveredSources.push(changed);
    }
    for (const testFile of reachedForFile) selected.add(testFile);
  }

  if (uncoveredSources.length > 0) {
    return {
      mode: "error",
      reason: `no-test-selected guard: changed source files selected 0 tests: ${uncoveredSources.sort().join(", ")}`,
      uncoveredFiles: uncoveredSources.sort(),
    };
  }

  addInvariantTests(allTouched, allTestSet, selected);

  const unitFiles = [...selected].filter((file) => classifyPool(file) === "unit").sort();
  const dbFiles = [...selected].filter((file) => classifyPool(file) === "db").sort();
  const runDbIntegrity = dbFiles.length > 0;

  return {
    mode: "affected",
    reason: `selected ${unitFiles.length} unit and ${dbFiles.length} db tests for ${allTouched.length} changed files`,
    unitFiles,
    dbFiles,
    runDbIntegrity,
  };
}

export function shardCountFor(
  files: readonly string[],
  maxShards: number,
  mode: TestPlanFile["mode"],
): number {
  if (mode === "full") return maxShards;
  if (files.length === 0) return 0;
  if (files.length <= 4) return 1;
  return Math.min(maxShards, files.length);
}

export function buildTestPlan(
  verdict: Exclude<SelectionVerdict, { readonly mode: "error" }>,
): TestPlanFile {
  return {
    version: 1,
    mode: verdict.mode,
    reason: verdict.reason,
    unitFiles: verdict.unitFiles,
    dbFiles: verdict.dbFiles,
    runDbIntegrity: verdict.runDbIntegrity,
    unitShardCount: shardCountFor(verdict.unitFiles, DEFAULT_UNIT_SHARDS, verdict.mode),
    dbShardCount: shardCountFor(verdict.dbFiles, DEFAULT_DB_SHARDS, verdict.mode),
  };
}

function flattenExports(rawExports: unknown): Record<string, string> {
  if (!isRecord(rawExports)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawExports)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (isRecord(value)) {
      const target = value.bun ?? value.types ?? value.default;
      if (typeof target === "string") out[key] = target;
    }
  }
  return out;
}

export function discoverWorkspacePackages(root: string): WorkspacePackageInfo[] {
  const raw = execFileSync(
    "git",
    ["ls-files", "--", "apps/*/package.json", "packages/*/package.json", "tooling/package.json"],
    {
      cwd: root,
      encoding: "utf8",
      env: gitEnv(),
    },
  );
  const packages: WorkspacePackageInfo[] = [];
  for (const rel of raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const parsed: unknown = JSON.parse(readFileSync(join(root, rel), "utf8"));
    if (isRecord(parsed) && typeof parsed.name === "string") {
      packages.push({
        name: parsed.name,
        dir: posix.dirname(rel),
        exports: flattenExports(parsed.exports),
      });
    }
  }
  return packages;
}

export function discoverTrackedFiles(root: string): string[] {
  return execFileSync("git", ["ls-files"], {
    cwd: root,
    encoding: "utf8",
    env: gitEnv(),
  })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export interface DiffChanges {
  readonly changedFiles: readonly string[];
  readonly deletedFiles: readonly string[];
}

export function parseNameStatusZ(raw: string): DiffChanges {
  const tokens = raw.split("\0");
  const changedFiles: string[] = [];
  const deletedFiles: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i] ?? "";
    const path = tokens[i + 1] ?? "";
    if (status.length === 0 || path.length === 0) continue;
    if (status.startsWith("D")) {
      deletedFiles.push(path);
    } else {
      changedFiles.push(path);
    }
  }
  return { changedFiles, deletedFiles };
}

export function parsePorcelainStatusZ(raw: string): DiffChanges {
  const tokens = raw.split("\0");
  const changedFiles: string[] = [];
  const deletedFiles: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i] ?? "";
    if (entry.length < 4) continue;
    const x = entry[0] ?? " ";
    const y = entry[1] ?? " ";
    const path = entry.slice(3);
    if (x === "R" || x === "C") {
      const oldPath = tokens[i + 1] ?? "";
      i += 1;
      if (x === "R" && oldPath.length > 0) deletedFiles.push(oldPath);
      if (path.length > 0) changedFiles.push(path);
      continue;
    }
    if (x === "D" || y === "D") {
      deletedFiles.push(path);
    } else {
      changedFiles.push(path);
    }
  }
  return { changedFiles, deletedFiles };
}

function gitChangedFiles(root: string, ref: string): DiffChanges {
  const raw = execFileSync(
    "git",
    ["diff", "--name-status", "--no-renames", "-z", `${ref}...HEAD`],
    {
      cwd: root,
      encoding: "utf8",
      env: gitEnv(),
    },
  );
  return parseNameStatusZ(raw);
}

function hasCommit(root: string, sha: string): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd: root,
      env: gitEnv(),
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function parseFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx === -1 ? undefined : args[idx + 1];
}

function writeGitHubOutputs(plan: TestPlanFile, deployBuilds: readonly DeployBuild[]): void {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath === undefined || outputPath === "") return;
  const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const lines = [
    `mode=${plan.mode}`,
    `run_unit=${plan.unitFiles.length > 0 ? "true" : "false"}`,
    `run_db=${plan.dbFiles.length > 0 ? "true" : "false"}`,
    `run_db_integrity=${plan.runDbIntegrity ? "true" : "false"}`,
    `unit_shard_count=${plan.unitShardCount}`,
    `db_shard_count=${plan.dbShardCount}`,
    `unit_shards=${JSON.stringify(range(plan.unitShardCount))}`,
    `db_shards=${JSON.stringify(range(plan.dbShardCount))}`,
    `run_deploy_build=${deployBuilds.length > 0}`,
    `deploy_builds=${JSON.stringify(deployBuilds)}`,
  ];
  appendFileSync(outputPath, `${lines.join("\n")}\n`);
}

export interface LocalRunCommand {
  readonly cwd: string;
  readonly workspaceDir: string;
  readonly args: readonly string[];
}

export function buildLocalRunCommands(
  root: string,
  selectedFiles: readonly string[],
  workspaceDirs: readonly string[],
): LocalRunCommand[] {
  const grouped = groupFilesByWorkspace(selectedFiles, workspaceDirs);
  const commands: LocalRunCommand[] = [];
  for (const [workspaceDir, files] of grouped) {
    const cwd = workspaceDir === "." ? root : resolve(root, workspaceDir);
    const relFiles = files.map((file) => toBunExactPath(relative(cwd, resolve(root, file))));
    commands.push({ cwd, workspaceDir, args: ["test", ...relFiles] });
  }
  return commands;
}

export function runLocalAffectedTests(
  root: string,
  selectedFiles: readonly string[],
  workspaceDirs: readonly string[],
): number {
  const commands = buildLocalRunCommands(root, selectedFiles, workspaceDirs);
  let exitCode = 0;
  for (const cmd of commands) {
    const proc = Bun.spawnSync([process.execPath, ...cmd.args], {
      cwd: cmd.cwd,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (proc.exitCode !== 0) {
      exitCode = proc.exitCode || 1;
    }
  }
  return exitCode;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const event = parseFlag(args, "--event") ?? "pull_request";
  const before = parseFlag(args, "--before") ?? "";
  const outputFile = parseFlag(args, "--output");
  const localBase = parseFlag(args, "--local-base");
  const runLocal = args.includes("--run-local");

  const fullRunConfig = parseFullRunInputs(
    readFileSync(resolve(ROOT, DEFAULT_FULL_RUN_INPUTS_PATH), "utf8"),
  );
  const allTestFiles = discoverRunnableTestFiles(ROOT);
  const trackedFiles = discoverTrackedFiles(ROOT);
  const workspacePackages = discoverWorkspacePackages(ROOT);

  let changedFiles: string[] = [];
  let deletedFiles: string[] = [];
  let deployDiff: DiffChanges | undefined;
  if (localBase !== undefined || runLocal) {
    const base = localBase ?? "origin/main";
    const committed = gitChangedFiles(ROOT, base);
    const working = parsePorcelainStatusZ(
      execFileSync("git", ["status", "--porcelain=v1", "-z"], {
        cwd: ROOT,
        encoding: "utf8",
        env: gitEnv(),
      }),
    );
    const changedSet = new Set(committed.changedFiles);
    const deletedSet = new Set(committed.deletedFiles);
    for (const file of working.changedFiles) {
      deletedSet.delete(file);
      changedSet.add(file);
    }
    for (const file of working.deletedFiles) {
      changedSet.delete(file);
      deletedSet.add(file);
    }
    changedFiles = [...changedSet].sort();
    deletedFiles = [...deletedSet].sort();
    deployDiff = { changedFiles, deletedFiles };
  } else {
    const parents =
      execFileSync("git", ["rev-list", "--parents", "-n", "1", "HEAD"], {
        cwd: ROOT,
        encoding: "utf8",
        env: gitEnv(),
      })
        .trim()
        .split(" ").length - 1;
    const ref = baseRef(event, before, parents);
    if (ref.kind === "base" && hasCommit(ROOT, ref.ref)) {
      deployDiff = gitChangedFiles(ROOT, ref.ref);
    }
    if (event === "pull_request") {
      if (ref.kind === "refused") {
        console.error(`select-affected: ${ref.reason}`);
        process.exit(1);
      }
      const diff = deployDiff ?? gitChangedFiles(ROOT, ref.ref);
      changedFiles = [...diff.changedFiles];
      deletedFiles = [...diff.deletedFiles];
    }
  }

  const reverseGraph =
    event === "pull_request"
      ? buildReverseImportGraph(
          trackedFiles,
          (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : ""),
          workspacePackages,
        )
      : new Map<string, Set<string>>();

  const verdict = selectAffectedTests({
    event,
    changedFiles,
    deletedFiles,
    allTestFiles,
    fullRunGlobs: fullRunConfig.globs,
    reverseGraph,
    workspacePackages,
  });

  if (verdict.mode === "error") {
    console.error(`select-affected: ${verdict.reason}`);
    process.exit(1);
  }

  const plan = buildTestPlan(verdict);
  console.log(
    `select-affected: mode=${plan.mode} unit=${plan.unitFiles.length} (${plan.unitShardCount} shards) db=${plan.dbFiles.length} (${plan.dbShardCount} shards) dbIntegrity=${plan.runDbIntegrity} (${plan.reason})`,
  );

  if (outputFile !== undefined) {
    mkdirSync(dirname(resolve(ROOT, outputFile)), { recursive: true });
    writeFileSync(resolve(ROOT, outputFile), `${JSON.stringify(plan, null, 2)}\n`);
  }
  const deployBuilds = selectDeployBuilds(
    parseDeployFilters(readFileSync(resolve(ROOT, ".github/workflows/production.yml"), "utf8")),
    deployDiff && [...deployDiff.changedFiles, ...deployDiff.deletedFiles],
  );
  console.log(`select-affected: deploy builds: ${deployBuilds.join(", ") || "none"}`);
  writeGitHubOutputs(plan, deployBuilds);

  if (runLocal) {
    const selected = [...plan.unitFiles, ...plan.dbFiles];
    if (selected.length === 0) process.exit(0);
    const workspaceDirs = workspacePackages.map((pkg) => pkg.dir);
    process.exit(runLocalAffectedTests(ROOT, selected, workspaceDirs));
  }
}
