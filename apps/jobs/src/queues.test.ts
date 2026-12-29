import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  checkDbConcurrencyFiles,
  DB_CONCURRENCY_LIMIT_NAME,
  DB_CONCURRENCY_LIMIT_TOTAL,
  dbConcurrencyLimit,
} from "./queues";

const TASKS_DIR = resolve(import.meta.dir, "tasks");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out.sort();
}

describe("[control:B04-JOBS-LIMIT] shared db concurrency limit (ADR 0005 D4)", () => {
  test("dbConcurrencyLimit uses name 'db' and total <= 10", () => {
    expect(DB_CONCURRENCY_LIMIT_NAME).toBe("db");
    expect(DB_CONCURRENCY_LIMIT_TOTAL).toBeLessThanOrEqual(10);
    expect(dbConcurrencyLimit.name).toBe("db");
    expect(dbConcurrencyLimit.total).toBe(10);
  });

  test("every DB-touching task under apps/jobs/src/tasks attaches dbConcurrencyLimit and planted unguarded task fails", () => {
    const files = listTsFiles(TASKS_DIR).map((path) => ({
      path,
      source: readFileSync(path, "utf8"),
    }));
    expect(files.some(({ path }) => path.endsWith("inbox/ingest.ts"))).toBe(true);
    expect(files.some(({ path }) => path.endsWith("inbox/match.ts"))).toBe(true);
    expect(files.some(({ path }) => path.endsWith("inbox/no-match-sweep.ts"))).toBe(true);
    expect(checkDbConcurrencyFiles(files)).toEqual([]);

    const planted = checkDbConcurrencyFiles([
      {
        path: "src/tasks/planted.ts",
        source: `export const bad = schemaTask({ id: "bad.task", schema, run: async () => {} });`,
      },
    ]);
    expect(planted).toEqual([
      "src/tasks/planted.ts: DB-touching task must attach shared dbConcurrencyLimit (ADR 0005 D4)",
    ]);
  });
});
