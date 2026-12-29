import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { gitEnv } from "../never-name";

export type TestPool = "unit" | "db";

export interface TimingsFile {
  readonly version: 1;
  readonly timingsMs: Readonly<Record<string, number>>;
}

export interface ShardPlan {
  readonly pool: TestPool;
  readonly shards: readonly (readonly string[])[];
  readonly weightsMs: readonly number[];
}

export type CompletenessVerdict =
  | { readonly ok: true; readonly totalFiles: number }
  | {
      readonly ok: false;
      readonly missing: readonly string[];
      readonly extra: readonly string[];
      readonly duplicates: readonly string[];
    };

export interface ShardReport {
  readonly version: 1;
  readonly pool: TestPool;
  readonly shard: number;
  readonly total: number;
  readonly assignedFiles: readonly string[];
  readonly executedFiles: readonly string[];
  readonly timingsMs: Readonly<Record<string, number>>;
  readonly durationMs: number;
}

export const ROOT = resolve(import.meta.dir, "../..");
// Source: DS-407.
export const DEFAULT_UNIT_SHARDS = 4;
// Source: DS-408.
export const DEFAULT_DB_SHARDS = 8;
export const DEFAULT_TIMINGS_PATH = "tooling/ci/test-timings.json";
export const EXCLUDED_TEST_FILES = new Set(["tooling/ledger.test.ts"]);
export const SIZE_FALLBACK_MS_PER_BYTE = 0.05;
export const MIN_WEIGHT_MS = 10;

const TEST_FILE_GLOBS = [
  "*.test.ts",
  "*.test.tsx",
  "*.test.mts",
  "*.test.cts",
  "*.test.js",
  "*.test.jsx",
  "*.test.mjs",
  "*.test.cjs",
  "*_test.ts",
  "*_test.tsx",
  "*_test.mts",
  "*_test.cts",
  "*_test.js",
  "*_test.jsx",
  "*_test.mjs",
  "*_test.cjs",
] as const;

const DB_EXACT_FILES = new Set([
  "tooling/stack/db-types.test.ts",
  "tooling/contract/mcp-handshake.test.ts",
  "tooling/auth/mint-user.test.ts",
  "tooling/seed-reference.test.ts",
]);

const DB_PREFIXES = ["packages/db/", "apps/api/", "apps/jobs/"] as const;
const SCHEMA_DRIFT_TEST = /^tooling\/stack\/schema-drift.*\.test\.ts$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function classifyPool(file: string): TestPool {
  if (DB_EXACT_FILES.has(file) || SCHEMA_DRIFT_TEST.test(file)) {
    return "db";
  }
  for (const prefix of DB_PREFIXES) {
    if (file.startsWith(prefix)) return "db";
  }
  return "unit";
}

export function estimateWeightMs(
  file: string,
  timingsMs: Readonly<Record<string, number>>,
  fileSizes: Readonly<Record<string, number>>,
): number {
  const recorded = timingsMs[file];
  if (typeof recorded === "number" && Number.isFinite(recorded) && recorded > 0) {
    return Math.max(MIN_WEIGHT_MS, Math.round(recorded));
  }
  const bytes = fileSizes[file] ?? 200;
  return Math.max(MIN_WEIGHT_MS, Math.round(bytes * SIZE_FALLBACK_MS_PER_BYTE));
}

export function assignShards(
  pool: TestPool,
  files: readonly string[],
  shardCount: number,
  timingsMs: Readonly<Record<string, number>>,
  fileSizes: Readonly<Record<string, number>>,
): ShardPlan {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new RangeError(`shardCount must be a positive integer, got ${String(shardCount)}`);
  }
  const buckets: string[][] = Array.from({ length: shardCount }, () => []);
  const weights: number[] = Array.from({ length: shardCount }, () => 0);

  const ranked = [...files]
    .map((file) => ({ file, weight: estimateWeightMs(file, timingsMs, fileSizes) }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));

  for (const item of ranked) {
    let bestIdx = 0;
    let bestWeight = weights[0] ?? 0;
    for (let i = 1; i < shardCount; i += 1) {
      const candidate = weights[i] ?? 0;
      if (candidate < bestWeight) {
        bestWeight = candidate;
        bestIdx = i;
      }
    }
    const bucket = buckets[bestIdx];
    if (bucket !== undefined) {
      bucket.push(item.file);
      weights[bestIdx] = bestWeight + item.weight;
    }
  }

  for (const bucket of buckets) {
    bucket.sort((a, b) => a.localeCompare(b));
  }

  return { pool, shards: buckets, weightsMs: weights };
}

export function verifyShardCompleteness(
  expectedFiles: readonly string[],
  assignedShards: readonly (readonly string[])[],
): CompletenessVerdict {
  const expected = new Set(expectedFiles);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const extra = new Set<string>();

  for (const shard of assignedShards) {
    for (const file of shard) {
      if (seen.has(file)) duplicates.add(file);
      seen.add(file);
      if (!expected.has(file)) extra.add(file);
    }
  }

  const missing = [...expected].filter((file) => !seen.has(file)).sort();
  if (missing.length === 0 && extra.size === 0 && duplicates.size === 0) {
    return { ok: true, totalFiles: expected.size };
  }
  return {
    ok: false,
    missing,
    extra: [...extra].sort(),
    duplicates: [...duplicates].sort(),
  };
}

export function mergeRunningAverage(
  previousMs: Readonly<Record<string, number>>,
  measuredMs: Readonly<Record<string, number>>,
  presentFiles?: readonly string[],
): Record<string, number> {
  const allowed = presentFiles ? new Set(presentFiles) : undefined;
  const merged = new Map<string, number>();

  for (const [file, value] of Object.entries(previousMs)) {
    if (allowed !== undefined && !allowed.has(file)) continue;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      merged.set(file, Math.max(MIN_WEIGHT_MS, Math.round(value)));
    }
  }

  for (const [file, value] of Object.entries(measuredMs)) {
    if (allowed !== undefined && !allowed.has(file)) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    const prev = merged.get(file);
    const next = prev === undefined ? value : (prev + value) / 2;
    merged.set(file, Math.max(MIN_WEIGHT_MS, Math.round(next)));
  }

  const sorted: Record<string, number> = {};
  for (const key of [...merged.keys()].sort((a, b) => a.localeCompare(b))) {
    const val = merged.get(key);
    if (val !== undefined) sorted[key] = val;
  }
  return sorted;
}

export function parseTimingsFile(raw: string): TimingsFile {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.timingsMs)) {
    throw new Error("invalid timings file: expected { version: 1, timingsMs: { ... } }");
  }
  const timingsMs: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed.timingsMs)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new Error(`invalid timing for ${key}: ${String(value)}`);
    }
    timingsMs[key] = value;
  }
  return { version: 1, timingsMs };
}

export function parseJunitFileTimings(xml: string, packageDir: string): Record<string, number> {
  const result: Record<string, number> = {};
  const tagPattern = /<testsuite\s+([^>]+)>/g;
  for (const match of xml.matchAll(tagPattern)) {
    const attrs = match[1] ?? "";
    if (/\bline="/.test(attrs)) continue;
    const fileMatch = /\bfile="([^"]+)"/.exec(attrs);
    const timeMatch = /\btime="([0-9.]+)"/.exec(attrs);
    if (fileMatch === null || timeMatch === null) continue;
    const rawFile = (fileMatch[1] ?? "").replace(/^\.\//, "");
    const seconds = Number(timeMatch[1]);
    if (!Number.isFinite(seconds)) continue;
    const normalized =
      packageDir === "." || rawFile.startsWith(`${packageDir}/`)
        ? rawFile
        : `${packageDir}/${rawFile}`;
    result[normalized] = Math.max(MIN_WEIGHT_MS, Math.round(seconds * 1000));
  }
  return result;
}

export function toBunExactPath(relPath: string): string {
  return relPath.startsWith("./") || relPath.startsWith("../") || relPath.startsWith("/")
    ? relPath
    : `./${relPath}`;
}

export function groupFilesByWorkspace(
  files: readonly string[],
  workspaceDirs: readonly string[],
): Map<string, string[]> {
  const sortedDirs = [...workspaceDirs].sort((a, b) => b.length - a.length);
  const grouped = new Map<string, string[]>();
  for (const file of files) {
    const dir = sortedDirs.find((candidate) => file.startsWith(`${candidate}/`)) ?? ".";
    const list = grouped.get(dir);
    if (list !== undefined) list.push(file);
    else grouped.set(dir, [file]);
  }
  return grouped;
}

function discoverWorkspaceDirs(root: string): string[] {
  const dirs: string[] = [];
  for (const parent of ["apps", "packages"]) {
    const full = join(root, parent);
    if (!existsSync(full)) continue;
    for (const entry of readdirSync(full)) {
      const candidate = join(parent, entry);
      if (existsSync(join(root, candidate, "package.json"))) {
        dirs.push(candidate);
      }
    }
  }
  if (existsSync(join(root, "tooling/package.json"))) {
    dirs.push("tooling");
  }
  return dirs.sort();
}

export function discoverRunnableTestFiles(root = ROOT): string[] {
  const out = execFileSync("git", ["ls-files", "--", ...TEST_FILE_GLOBS], {
    cwd: root,
    encoding: "utf8",
    env: gitEnv(),
  });
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !EXCLUDED_TEST_FILES.has(line))
    .sort((a, b) => a.localeCompare(b));
}

function readFileSizes(root: string, files: readonly string[]): Record<string, number> {
  const sizes: Record<string, number> = {};
  for (const file of files) {
    const full = join(root, file);
    sizes[file] = existsSync(full) ? statSync(full).size : 200;
  }
  return sizes;
}

function loadTimings(root: string, timingsRelPath: string): TimingsFile {
  const full = resolve(root, timingsRelPath);
  if (!existsSync(full)) return { version: 1, timingsMs: {} };
  return parseTimingsFile(readFileSync(full, "utf8"));
}

function collectJsonReports(dir: string): ShardReport[] {
  const reports: ShardReport[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(next);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        const parsed: unknown = JSON.parse(readFileSync(next, "utf8"));
        if (
          isRecord(parsed) &&
          parsed.version === 1 &&
          (parsed.pool === "unit" || parsed.pool === "db") &&
          Array.isArray(parsed.executedFiles) &&
          isRecord(parsed.timingsMs)
        ) {
          const timingsMs: Record<string, number> = {};
          for (const [k, v] of Object.entries(parsed.timingsMs)) {
            if (typeof v === "number" && Number.isFinite(v)) timingsMs[k] = v;
          }
          reports.push({
            version: 1,
            pool: parsed.pool,
            shard: typeof parsed.shard === "number" ? parsed.shard : 0,
            total: typeof parsed.total === "number" ? parsed.total : 0,
            assignedFiles: Array.isArray(parsed.assignedFiles)
              ? parsed.assignedFiles.filter((x): x is string => typeof x === "string")
              : [],
            executedFiles: parsed.executedFiles.filter((x): x is string => typeof x === "string"),
            timingsMs,
            durationMs: typeof parsed.durationMs === "number" ? parsed.durationMs : 0,
          });
        }
      }
    }
  };
  walk(dir);
  return reports;
}

function parseFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function loadPlanFiles(
  planPath: string | undefined,
): { readonly unitFiles: readonly string[]; readonly dbFiles: readonly string[] } | undefined {
  if (planPath === undefined) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(resolve(ROOT, planPath), "utf8"));
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.unitFiles) ||
    !Array.isArray(parsed.dbFiles)
  ) {
    throw new Error(`invalid test plan file: ${planPath}`);
  }
  return {
    unitFiles: parsed.unitFiles.filter((x): x is string => typeof x === "string"),
    dbFiles: parsed.dbFiles.filter((x): x is string => typeof x === "string"),
  };
}

function runShard(
  pool: TestPool,
  shardIndex: number,
  shardTotal: number,
  timingsPath: string,
  reportOut: string | undefined,
  planPath: string | undefined,
): number {
  const planFiles = loadPlanFiles(planPath);
  const allFiles = discoverRunnableTestFiles(ROOT);
  const poolFiles =
    planFiles !== undefined
      ? [...(pool === "unit" ? planFiles.unitFiles : planFiles.dbFiles)]
      : allFiles.filter((file) => classifyPool(file) === pool);
  const timings = loadTimings(ROOT, timingsPath);
  const sizes = readFileSizes(ROOT, poolFiles);
  const plan = assignShards(pool, poolFiles, shardTotal, timings.timingsMs, sizes);
  const assigned = plan.shards[shardIndex - 1];
  if (assigned === undefined) {
    console.error(`shard ${shardIndex}/${shardTotal} is out of range`);
    return 1;
  }

  const workspaceDirs = discoverWorkspaceDirs(ROOT);
  const grouped = groupFilesByWorkspace(assigned, workspaceDirs);
  const tmpDir = mkdtempSync(join(tmpdir(), `sumdoor-shard-${pool}-${shardIndex}-`));
  const measuredTimings: Record<string, number> = {};
  const executed = new Set<string>();
  const startAll = performance.now();
  let exitCode = 0;

  console.log(
    `shard ${pool} ${shardIndex}/${shardTotal}: running ${assigned.length} files (estimated ${Math.round((plan.weightsMs[shardIndex - 1] ?? 0) / 1000)}s)`,
  );

  try {
    let groupIdx = 0;
    for (const [workspaceDir, files] of grouped) {
      groupIdx += 1;
      const cwd = workspaceDir === "." ? ROOT : resolve(ROOT, workspaceDir);
      const relFiles = files.map((file) => toBunExactPath(relative(cwd, resolve(ROOT, file))));
      const junitPath = join(tmpDir, `group-${groupIdx}.xml`);
      const groupStart = performance.now();
      const proc = Bun.spawnSync(
        [
          process.execPath,
          "test",
          "--reporter=junit",
          `--reporter-outfile=${junitPath}`,
          ...relFiles,
        ],
        {
          cwd,
          stdout: "inherit",
          stderr: "inherit",
          env: process.env,
        },
      );
      const groupElapsed = Math.max(MIN_WEIGHT_MS, Math.round(performance.now() - groupStart));
      if (proc.exitCode !== 0) {
        exitCode = proc.exitCode || 1;
      }
      if (existsSync(junitPath)) {
        const xml = readFileSync(junitPath, "utf8");
        const parsed = parseJunitFileTimings(xml, workspaceDir);
        for (const [file, ms] of Object.entries(parsed)) {
          measuredTimings[file] = ms;
          executed.add(file);
        }
      }
      for (const file of files) {
        if (!executed.has(file) && proc.exitCode === 0) {
          executed.add(file);
          measuredTimings[file] = Math.max(MIN_WEIGHT_MS, Math.round(groupElapsed / files.length));
        }
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const durationMs = Math.round(performance.now() - startAll);
  const report: ShardReport = {
    version: 1,
    pool,
    shard: shardIndex,
    total: shardTotal,
    assignedFiles: assigned,
    executedFiles: [...executed].sort((a, b) => a.localeCompare(b)),
    timingsMs: measuredTimings,
    durationMs,
  };

  if (reportOut !== undefined) {
    mkdirSync(dirname(resolve(ROOT, reportOut)), { recursive: true });
    writeFileSync(resolve(ROOT, reportOut), `${JSON.stringify(report, null, 2)}\n`);
  }

  const completeness = verifyShardCompleteness(assigned, [report.executedFiles]);
  if (!completeness.ok) {
    console.error(
      `shard ${pool} ${shardIndex}/${shardTotal} coverage mismatch: missing=[${completeness.missing.join(", ")}] extra=[${completeness.extra.join(", ")}] duplicates=[${completeness.duplicates.join(", ")}]`,
    );
    return 1;
  }

  console.log(
    `shard ${pool} ${shardIndex}/${shardTotal}: completed ${report.executedFiles.length} files in ${(durationMs / 1000).toFixed(1)}s`,
  );
  return exitCode;
}

function checkCompleteness(unitShards: number, dbShards: number, timingsPath: string): number {
  const allFiles = discoverRunnableTestFiles(ROOT);
  const timings = loadTimings(ROOT, timingsPath);
  const sizes = readFileSizes(ROOT, allFiles);
  const unitFiles = allFiles.filter((file) => classifyPool(file) === "unit");
  const dbFiles = allFiles.filter((file) => classifyPool(file) === "db");
  const unitPlan = assignShards("unit", unitFiles, unitShards, timings.timingsMs, sizes);
  const dbPlan = assignShards("db", dbFiles, dbShards, timings.timingsMs, sizes);
  const verdict = verifyShardCompleteness(allFiles, [...unitPlan.shards, ...dbPlan.shards]);
  if (!verdict.ok) {
    console.error("shard completeness failed:", JSON.stringify(verdict));
    return 1;
  }
  console.log(
    `shard completeness ok: ${verdict.totalFiles} files (${unitFiles.length} unit across ${unitShards} shards, ${dbFiles.length} db across ${dbShards} shards)`,
  );
  console.log(
    `  unit estimated weights (s): ${unitPlan.weightsMs.map((w) => (w / 1000).toFixed(1)).join(", ")}`,
  );
  console.log(
    `  db   estimated weights (s): ${dbPlan.weightsMs.map((w) => (w / 1000).toFixed(1)).join(", ")}`,
  );
  return 0;
}

function verifyExecuted(reportsDir: string, planPath: string | undefined): number {
  const planFiles = loadPlanFiles(planPath);
  const expectedFiles =
    planFiles !== undefined
      ? [...planFiles.unitFiles, ...planFiles.dbFiles].sort((a, b) => a.localeCompare(b))
      : discoverRunnableTestFiles(ROOT);
  const reports = collectJsonReports(resolve(ROOT, reportsDir));
  if (expectedFiles.length === 0) {
    console.error("expected test file list is empty; refusing zero-test verification");
    return 1;
  }
  if (reports.length === 0) {
    console.error(`no shard reports found under ${reportsDir}`);
    return 1;
  }
  const verdict = verifyShardCompleteness(
    expectedFiles,
    reports.map((report) => report.executedFiles),
  );
  if (!verdict.ok) {
    console.error("executed shard coverage failed:", JSON.stringify(verdict));
    return 1;
  }
  for (const pool of ["unit", "db"] as const) {
    const poolReports = reports.filter((r) => r.pool === pool).sort((a, b) => a.shard - b.shard);
    if (poolReports.length === 0) continue;
    const durations = poolReports.map((r) => r.durationMs / 1000);
    const mean = durations.reduce((acc, v) => acc + v, 0) / durations.length;
    const max = Math.max(...durations);
    const pctOverMean = mean > 0 ? ((max - mean) / mean) * 100 : 0;
    console.log(
      `${pool} shards (${poolReports.length}): [${durations.map((d) => `${d.toFixed(1)}s`).join(", ")}] mean=${mean.toFixed(1)}s max=${max.toFixed(1)}s (+${pctOverMean.toFixed(1)}%)`,
    );
  }
  console.log(
    `verified every planned test file executed (${verdict.totalFiles}/${expectedFiles.length})`,
  );
  return 0;
}

function mergeReportsCli(reportsDir: string, timingsPath: string, write: boolean): number {
  const allFiles = discoverRunnableTestFiles(ROOT);
  const reports = collectJsonReports(resolve(ROOT, reportsDir));
  if (reports.length === 0) {
    console.error(`no shard reports found under ${reportsDir}`);
    return 1;
  }
  const measured: Record<string, number> = {};
  for (const report of reports) {
    for (const [file, ms] of Object.entries(report.timingsMs)) {
      measured[file] = ms;
    }
  }
  const previous = loadTimings(ROOT, timingsPath);
  const merged = mergeRunningAverage(previous.timingsMs, measured, allFiles);
  const nextDoc: TimingsFile = { version: 1, timingsMs: merged };
  const output = `${JSON.stringify(nextDoc, null, 2)}\n`;
  if (write) {
    const outPath = resolve(ROOT, timingsPath);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, output);
    console.log(`updated ${timingsPath} with ${Object.keys(merged).length} file timings`);
  } else {
    process.stdout.write(output);
  }
  return 0;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const timingsPath = parseFlag(args, "--timings") ?? DEFAULT_TIMINGS_PATH;

  if (args.includes("--check-completeness")) {
    const unitShards = Number(parseFlag(args, "--unit-shards") ?? DEFAULT_UNIT_SHARDS);
    const dbShards = Number(parseFlag(args, "--db-shards") ?? DEFAULT_DB_SHARDS);
    process.exit(checkCompleteness(unitShards, dbShards, timingsPath));
  }

  if (args.includes("--run")) {
    const pool = parseFlag(args, "--pool");
    const shardSpec = parseFlag(args, "--shard");
    const reportOut = parseFlag(args, "--report-out");
    const planPath = parseFlag(args, "--plan");
    if (pool !== "unit" && pool !== "db") {
      console.error("--pool must be unit or db");
      process.exit(2);
    }
    const match = /^(\d+)\/(\d+)$/.exec(shardSpec ?? "");
    if (match === null) {
      console.error("--shard must be <index>/<total>");
      process.exit(2);
    }
    process.exit(
      runShard(pool, Number(match[1]), Number(match[2]), timingsPath, reportOut, planPath),
    );
  }

  const verifyDir = parseFlag(args, "--verify-executed");
  if (verifyDir !== undefined) {
    const planPath = parseFlag(args, "--plan");
    process.exit(verifyExecuted(verifyDir, planPath));
  }

  const mergeDir = parseFlag(args, "--merge-reports");
  if (mergeDir !== undefined) {
    process.exit(mergeReportsCli(mergeDir, timingsPath, args.includes("--write")));
  }

  console.error(
    "usage: bun tooling/ci/shard-tests.ts [--check-completeness | --run --pool <unit|db> --shard N/M | --verify-executed <dir> | --merge-reports <dir> [--write]]",
  );
  process.exit(2);
}
