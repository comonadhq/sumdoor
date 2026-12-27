import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

import { createDatabase, type Database } from "@sumdoor/db";
import * as sdk from "@trigger.dev/sdk";
import { sql } from "drizzle-orm";

const CI_STACK_URL = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

function databaseUrlAs(login: string): string {
  const configured = process.env.DATABASE_URL?.trim() ?? "";
  if (configured === "" && process.env.CI !== "true") {
    throw new Error("DATABASE_URL is unset: run against a lane stack (`bun run stack:new <lane>`)");
  }
  const url = new URL(configured === "" ? CI_STACK_URL : configured);
  return Object.assign(url, { username: login, password: login }).toString();
}

type Config = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly run: (payload: unknown, params: unknown) => Promise<unknown>;
};

const configs = new Map<string, Config>();
const register = (config: Config) => {
  configs.set(config.id, config);
  return config;
};

function configOf(id: string): Config {
  const config = configs.get(id);
  if (config === undefined) throw new Error(`no task registered ${id}`);
  return config;
}

const params = (runId: string) => ({
  signal: new AbortController().signal,
  ctx: { run: { id: runId } },
});

let owner: Database;
const before = { url: process.env.DATABASE_URL, crons: process.env.SUMDOOR_CRONS_ENABLED };
const originalSdk = { ...sdk };

function clearTaskCache() {
  delete require.cache[Bun.resolveSync("./snapshot-balances", import.meta.dir)];
  delete require.cache[Bun.resolveSync("./snapshot-balances-daily", import.meta.dir)];
}

beforeAll(async () => {
  owner = createDatabase(databaseUrlAs("postgres"), { max: 1 });
  await mock.module("@trigger.dev/sdk", () => ({
    ...originalSdk,
    schemaTask: register,
    schedules: { ...originalSdk.schedules, task: register },
    logger: { info: () => {}, error: () => {} },
  }));
  clearTaskCache();
  await import("./snapshot-balances");
  await import("./snapshot-balances-daily");
  process.env.DATABASE_URL = databaseUrlAs("sumdoor_jobs");
});
afterAll(async () => {
  clearTaskCache();
  await mock.module("@trigger.dev/sdk", () => originalSdk);
  for (const [name, value] of [
    ["DATABASE_URL", before.url],
    ["SUMDOOR_CRONS_ENABLED", before.crons],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await owner.$client.end({ timeout: 1 });
});

describe("ledger.snapshot_balances on Trigger (ADR 0005 D1, D4)", () => {
  test("[control:B08-S3-WRAPPER] each task shares the db limit, names no concurrencyKey and tries once", () => {
    for (const id of ["ledger.snapshot_balances", "ledger.snapshot_balances_daily"]) {
      const config = configOf(id);
      expect(config.concurrency).toMatchObject({ name: "db", total: 10 });
      expect(config.retry).toEqual({ maxAttempts: 1 });
      expect(Object.keys(config)).not.toContain("concurrencyKey");
    }
    expect(configOf("ledger.snapshot_balances_daily").cron).toEqual({
      pattern: "15 0 * * *",
      timezone: "Etc/UTC",
    });
  });

  test("[control:B08-S3-TRIGGER-RUN] a run writes as sumdoor_jobs and leaves its event once across two attempts, and its output holds ids and counts", async () => {
    const userId = crypto.randomUUID();
    try {
      await owner.execute(sql`insert into auth.users (id, email)
        values (${userId}, ${`${userId}@sumdoor.localhost`})`);
      const [space] = await owner.execute(
        sql`select id from public.spaces where owner_id = ${userId}`,
      );
      const spaceId = String(space?.id);
      const accountId = crypto.randomUUID();
      await owner.execute(sql`insert into public.accounts
          (id, space_id, name, kind, classification, currency, current_minor, manual, history_complete_from)
        values (${accountId}, ${spaceId}, 'Kept', 'savings', 'asset', 'GBP', 7654321, true, '2026-10-30')`);
      const { run } = configOf("ledger.snapshot_balances");
      const payload = { spaceId, date: "2026-10-31" };
      expect(await run(payload, params("run_s3"))).toEqual({
        ...payload,
        accounts: 1,
        failed: 0,
        written: 2,
        deleted: 0,
      });
      expect(await run(payload, params("run_s3"))).toEqual({
        ...payload,
        accounts: 0,
        failed: 0,
        written: 0,
        deleted: 0,
      });
      const rows = await owner.execute(sql`select actor_kind, door, correlation_id, payload
        from public.activities where space_id = ${spaceId} and type = 'balances_snapshotted'`);
      expect([...rows]).toEqual([
        {
          actor_kind: "system",
          door: "job",
          correlation_id: "run_s3",
          payload: { accountIds: [accountId], date: "2026-10-31", adjustments: [] },
        },
      ]);
    } finally {
      await owner.execute(sql`delete from auth.users where id = ${userId}`);
    }
  });

  test("[control:B08-S3-CRON-GATE] the daily cron answers skipped and starts nothing while SUMDOOR_CRONS_ENABLED is not true", async () => {
    const { run } = configOf("ledger.snapshot_balances_daily");
    process.env.DATABASE_URL = "postgresql://nobody@127.0.0.1:1/postgres";
    try {
      for (const flag of [undefined, "false", "TRUE"]) {
        if (flag === undefined) delete process.env.SUMDOOR_CRONS_ENABLED;
        else process.env.SUMDOOR_CRONS_ENABLED = flag;
        expect(await run({}, params("run_cron"))).toEqual({
          event: "ledger.snapshot_balances_daily.skipped",
        });
      }
      process.env.SUMDOOR_CRONS_ENABLED = "true";
      await expect(run({}, params("run_cron"))).rejects.toThrow();
    } finally {
      process.env.DATABASE_URL = databaseUrlAs("sumdoor_jobs");
    }
  });
});
