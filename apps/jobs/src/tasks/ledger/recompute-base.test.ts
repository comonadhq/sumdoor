import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { run as recomputeAccount } from "@sumdoor/api/jobs/recompute-base-account";
import {
  createDatabase,
  type Database,
  fxRateFromDriver,
  minorUnitsFromDriver,
  safeIntegerFromDriver,
} from "@sumdoor/db";
import { createAccount } from "@sumdoor/db/queries/accounts";
import { lifecycleHooks } from "@trigger.dev/core/v3";
import { parseError } from "@trigger.dev/core/v3/errors";
import { runInMockTaskContext } from "@trigger.dev/core/v3/test";
import { StandardLifecycleHooksManager } from "@trigger.dev/core/v3/workers";
import { sql } from "drizzle-orm";

import { runTriggerExplicitBody } from "../../trigger-context";

const CI_STACK_URL = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

function databaseUrlAs(login: string): URL {
  const configured = process.env.DATABASE_URL ?? "";
  if (configured.trim() === "" && process.env.CI !== "true") {
    throw new Error("DATABASE_URL is unset: run against a lane stack (`bun run stack:new <lane>`)");
  }
  const url = new URL(configured.trim() === "" ? CI_STACK_URL : configured);
  return Object.assign(url, { username: login, password: login });
}

const hooks = new StandardLifecycleHooksManager();
let owner: Database;

beforeAll(async () => {
  owner = createDatabase(databaseUrlAs("postgres").toString(), { max: 2 });
  lifecycleHooks.disable();
  lifecycleHooks.setGlobalLifecycleHooksManager(hooks);
  delete require.cache[Bun.resolveSync("./recompute-base", import.meta.dir)];
  await import("./recompute-base");
});

afterAll(async () => {
  lifecycleHooks.disable();
  await owner.$client.end({ timeout: 1 });
});

type OpenRun = { readonly runId: string; readonly spaceId: string; readonly accountId: string };

async function withOpenRun(work: (run: OpenRun) => Promise<void>): Promise<void> {
  const userId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  try {
    const { spaceId, accountId } = await owner.transaction(async (tx) => {
      await tx.execute(sql`insert into auth.users (id, email)
        values (${userId}, ${`${userId}@sumdoor.localhost`})`);
      const [space] = await tx.execute(sql`update public.spaces set base_currency = 'GBP'
        where owner_id = ${userId} returning id`);
      const id = String(space?.id);
      const { account } = await createAccount(tx, id, {
        name: "Recompute",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
      });
      await tx.execute(sql`insert into public.transactions
          (space_id, account_id, currency, booked_date, amount_minor, status)
        values (${id}, ${account.id}, 'GBP', '2026-10-30', -6382173, 'posted')`);
      await tx.execute(sql`insert into public.base_currency_runs
          (id, space_id, from_currency, to_currency) values (${runId}, ${id}, 'GBP', 'EUR')`);
      return { spaceId: id, accountId: account.id };
    });
    await work({ runId, spaceId, accountId });
  } finally {
    await owner.execute(sql`delete from auth.users where id = ${userId}`);
  }
}

const RUN_DATA_DEPS = {
  correlationId: "run_data",
  apiInternalUrl: "https://api.sumdoor.com",
  internalApiKey: "secret-internal-key",
  signal: new AbortController().signal,
} as const;

async function statusOf(runId: string): Promise<unknown> {
  const [row] = await owner.execute(
    sql`select status from public.base_currency_runs where id = ${runId}`,
  );
  return row?.status;
}

describe("ledger.recompute_base on Trigger (ADR 0005 D1, D2)", () => {
  test.each([
    ["onFailure", () => hooks.getTaskFailureHook("ledger.recompute_base")],
    ["onCancel", () => hooks.getTaskCancelHook("ledger.recompute_base")],
  ] as const)(
    "[control:B12-S3-FAILURE-HOOK] the registered %s hook ends an open run as failed, and a second call changes nothing",
    async (_name, registered) => {
      const before = process.env.DATABASE_URL;
      process.env.DATABASE_URL = databaseUrlAs("sumdoor_jobs").toString();
      try {
        await withOpenRun(async ({ runId, spaceId }) => {
          const payload = { runId, spaceId, from: "GBP", to: "EUR" };
          const callHook = () =>
            runInMockTaskContext(async ({ ctx }) => {
              const params = {
                ctx,
                payload,
                task: "ledger.recompute_base",
                error: new Error("the run stopped"),
                runPromise: Promise.resolve(),
                signal: new AbortController().signal,
              };
              await registered()?.(params);
            });
          await callHook();
          expect(await statusOf(runId)).toBe("failed");
          await callHook();
          expect(await statusOf(runId)).toBe("failed");
        });
      } finally {
        if (before === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = before;
      }
    },
  );
});

describe("[control:B12-S3-RUN-DATA] a failed recompute gives Trigger no SQL and no value of a row (ADR 0005 D2)", () => {
  test("a lock timeout on a snapshot reports only its SQLSTATE", async () => {
    await withOpenRun(async ({ runId, accountId }) => {
      const url = databaseUrlAs("sumdoor_jobs");
      url.searchParams.set("lock_timeout", "250");
      let raw: unknown;
      let reported: unknown;
      await owner.transaction(async (tx) => {
        await tx.execute(sql`select code from public.currencies where code = 'EUR' for update`);
        const deps = { ...RUN_DATA_DEPS, databaseUrl: url.toString() };
        await runTriggerExplicitBody(deps, async (ctx) => {
          try {
            await recomputeAccount({ runId, accountId }, ctx);
          } catch (error) {
            raw = error;
            throw error;
          }
        }).catch((error: unknown) => {
          reported = error;
        });
      });
      expect(JSON.stringify(parseError(raw))).toContain("-7654321");
      expect(String(reported)).toBe("DatabaseError: DatabaseError [55P03]");
      expect(reported).not.toHaveProperty("cause");
      expect(JSON.stringify(parseError(reported))).not.toMatch(
        /7654321|6382173|GBP|EUR|Failed query/,
      );
    });
  }, 20_000);

  test.each<[string, () => unknown, string]>([
    ["MinorUnitsError", () => minorUnitsFromDriver("9007199254740993"), "9007199254740993"],
    ["SafeIntegerError", () => safeIntegerFromDriver("9007199254740995"), "9007199254740995"],
    ["FxRateError", () => fxRateFromDriver(1.1993283761), "1.1993283761"],
  ])(
    "a %s, alone or below another error, reports its class and not its value",
    async (name, refuse, value) => {
      const deps = { ...RUN_DATA_DEPS, databaseUrl: databaseUrlAs("sumdoor_jobs").toString() };
      const thrownBy = (body: () => Promise<unknown>) =>
        body().then(
          () => null,
          (error: unknown) => error,
        );
      const raw = await thrownBy(async () => refuse());
      expect(JSON.stringify(parseError(raw))).toContain(value);
      for (const failure of [raw, new Error("step", { cause: raw })]) {
        const reported = await thrownBy(() =>
          runTriggerExplicitBody(deps, () => Promise.reject(failure)),
        );
        expect(JSON.stringify(parseError(reported))).not.toContain(value);
        expect(String(reported)).toBe(`RefusedValueError: RefusedValueError [${name}]`);
        expect(reported).not.toHaveProperty("cause");
      }
    },
  );
});
