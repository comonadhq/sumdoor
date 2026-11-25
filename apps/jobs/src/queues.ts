import { concurrencyLimit } from "@trigger.dev/sdk";

// Source: ADR 0005 D4, docs/DEPLOYMENT.md §1.1 (shared db limit total 10 x per-run pool max 1).
export const DB_CONCURRENCY_LIMIT_NAME = "db" as const;
export const DB_CONCURRENCY_LIMIT_TOTAL = 10 as const;

export const dbConcurrencyLimit = concurrencyLimit({
  name: DB_CONCURRENCY_LIMIT_NAME,
  total: DB_CONCURRENCY_LIMIT_TOTAL,
});

const TASK_DEFINITION = /\b(?:schemaTask|schedules\.task|task)\s*\(/;
const DB_LIMIT_ATTACHED =
  /\bconcurrency\s*:\s*(?:\[[^\]]*\bdbConcurrencyLimit\b[^\]]*\]|\bdbConcurrencyLimit\b)/;

/** Verifies every task file in apps/jobs/src/tasks attaches the shared db concurrency limit (ADR 0005 D4). */
export function checkDbConcurrencyFiles(
  files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
): string[] {
  const problems: string[] = [];
  for (const file of files) {
    if (!TASK_DEFINITION.test(file.source)) continue;
    if (!DB_LIMIT_ATTACHED.test(file.source)) {
      problems.push(
        `${file.path}: DB-touching task must attach shared dbConcurrencyLimit (ADR 0005 D4)`,
      );
    }
  }
  return problems;
}
