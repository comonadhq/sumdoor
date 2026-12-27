import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { checkScheduledTaskFiles, gatedCron, isCronEnabled } from "./gated-cron";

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

describe("[control:B04-JOBS-CRON] gatedCron (ADR 0005 D4)", () => {
  const task = { id: "fx.daily", run: async () => {} };
  const pattern = "15 0 * * *";

  test.each([
    { pattern, timezone: "UTC" },
    { pattern, timezone: "Europe/Berlin" },
    { pattern },
    pattern,
  ])("preserves %p at schedule registration", (cron) => {
    expect(gatedCron({ ...task, cron }).cron).toEqual(cron);
  });

  test("accepts a task without a cron", () => {
    expect(gatedCron(task)).not.toHaveProperty("cron");
  });

  test.each([
    "Etc/UTC",
    "Etc/GMT",
    "Etc/GMT+0",
    "Etc/GMT+1",
    "Etc/Universal",
    "etc/utc",
    "utc",
    " UTC ",
    " Etc/UTC",
    "",
    "   ",
    "GMT",
    "GMT0",
    "CET",
    "US/Eastern",
    "Europe/Berln",
    "Invalid/Zone",
  ])('rejects "%s" at schedule registration', (timezone) => {
    expect(() => gatedCron({ ...task, cron: { pattern, timezone } })).toThrow(
      `fx.daily uses an unsupported Trigger timezone "${timezone}". Use UTC or a supported region.`,
    );
  });

  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["false", "false"],
    ["uppercase TRUE", "TRUE"],
    ["title True", "True"],
    ["numeric 1", "1"],
    ["yes", "yes"],
    ["padded true", " true "],
  ])("skips when SUMDOOR_CRONS_ENABLED is %s", async (_label, value) => {
    const env: Record<string, string | undefined> =
      value === undefined ? {} : { SUMDOOR_CRONS_ENABLED: value };
    expect(isCronEnabled(env)).toBe(false);
    let ran = 0;
    const logged: Array<{ message: string; data?: Record<string, unknown> }> = [];
    const wrapped = gatedCron(
      {
        id: "fx.daily",
        cron: { pattern: "30 17 * * *", timezone: "Europe/Berlin" },
        run: async () => {
          ran += 1;
          return { written: 5 };
        },
      },
      {
        readEnv: () => env,
        logSkip: (message, data) => logged.push({ message, data }),
      },
    );
    const result = await wrapped.run(
      {
        timestamp: new Date("2026-10-08T15:30:00Z"),
        timezone: "Europe/Berlin",
        scheduleId: "sched_1",
        upcoming: [],
      },
      { ctx: {} },
    );
    expect(result).toEqual({ event: "fx.daily.skipped" });
    expect(ran).toBe(0);
    expect(logged).toEqual([{ message: "fx.daily.skipped", data: { event: "fx.daily.skipped" } }]);
  });

  test("runs when SUMDOOR_CRONS_ENABLED is exactly 'true' and reads the flag per run", async () => {
    let flag: string | undefined = "false";
    let ran = 0;
    const wrapped = gatedCron(
      {
        id: "fx.daily",
        cron: { pattern: "30 17 * * *", timezone: "Europe/Berlin" },
        run: async () => {
          ran += 1;
          return { written: 2 };
        },
      },
      {
        readEnv: () => ({ SUMDOOR_CRONS_ENABLED: flag }),
        logSkip: () => {},
      },
    );
    const payload = {
      timestamp: new Date("2026-10-08T15:30:00Z"),
      timezone: "Europe/Berlin",
      scheduleId: "sched_1",
      upcoming: [],
    };
    expect(await wrapped.run(payload, { ctx: {} })).toEqual({ event: "fx.daily.skipped" });
    flag = "true";
    expect(await wrapped.run(payload, { ctx: {} })).toEqual({ written: 2 });
    expect(ran).toBe(1);
  });

  test("every schedules.task in apps/jobs/src/tasks wraps gatedCron and planted unguarded task fails", () => {
    const files = listTsFiles(TASKS_DIR).map((path) => ({
      path,
      source: readFileSync(path, "utf8"),
    }));
    expect(files.length).toBeGreaterThan(0);
    expect(checkScheduledTaskFiles(files)).toEqual([]);

    const planted = checkScheduledTaskFiles([
      {
        path: "src/tasks/planted.ts",
        source: `export const bad = schedules.task({ id: "bad.cron", cron: "0 * * * *", run: async () => {} });`,
      },
    ]);
    expect(planted).toEqual([
      "src/tasks/planted.ts: schedules.task must wrap gatedCron(...) (ADR 0005 D4)",
    ]);
  });
});
