import { describe, expect, spyOn, test } from "bun:test";

import {
  ExplicitTransactionCallApiError,
  ExplicitTransactionChildWaitError,
  type RecordEvents,
} from "@sumdoor/api/jobs/context";
import {
  run as retrySnapshotsSpace,
  UnconvertibleTransactionsError,
} from "@sumdoor/api/jobs/retry-snapshots-space";
import { run as rollup } from "@sumdoor/api/jobs/rollup";
import { createDatabase } from "@sumdoor/db";
import { createAccount } from "@sumdoor/db/queries/accounts";
import { TASK_PAYLOADS, type TriggerBatchWaiter } from "@sumdoor/jobs";
import { parseError } from "@trigger.dev/core/v3/errors";
import { logger } from "@trigger.dev/sdk";
import { DrizzleQueryError, type SQL, sql } from "drizzle-orm";

import { registerActivityConsumer } from "../../api/src/services/notifications/events";
import { runApplyMergeTask } from "./tasks/enrichment/apply-merge";
import { runReResolveTask } from "./tasks/enrichment/re-resolve";
import { runFxDailyTask } from "./tasks/fx/daily";
import {
  createTriggerExplicitContext,
  createTriggerJobLogger,
  type FetchLike,
  runTriggerAmbientBody,
  runTriggerExplicitBody,
  type TriggerTransaction,
} from "./trigger-context";

const CI_STACK_URL = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

function testDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL;
  if (configured !== undefined && configured.trim() !== "") return configured;
  if (process.env.CI === "true") return CI_STACK_URL;
  throw new Error(
    "DATABASE_URL is unset: outside CI run against a lane stack (`bun run stack:new <lane>`)",
  );
}

function databaseUrlAs(login: string, password: string): URL {
  return Object.assign(new URL(testDatabaseUrl()), { username: login, password });
}

const RUN_DEPS = {
  correlationId: "run_n1_run_data",
  apiInternalUrl: "https://api.sumdoor.com",
  internalApiKey: "secret-internal-key",
  signal: new AbortController().signal,
} as const;

async function thrownBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the run to fail");
}

test("[control:B18-RUN-LOG] a failed enrichment dispatch keeps the Space and dispatch key out of Trigger logs", () => {
  const logged = spyOn(logger, "error").mockImplementation(() => {});
  const spaceId = crypto.randomUUID();
  try {
    createTriggerJobLogger().error({
      event: "activity_consumer_failed",
      ids: {
        consumerId: "ledger.enrich",
        spaceId,
        idempotencyKey: "ledger.enrich:" + spaceId,
        correlationId: "run_1",
      },
    });
    expect(logged.mock.calls).toEqual([
      ["activity_consumer_failed", { consumerId: "ledger.enrich", correlationId: "run_1" }],
    ]);
  } finally {
    logged.mockRestore();
  }
});

type BlockedRetry = { readonly raw: unknown; readonly reported: unknown };

async function retryWhileLocked(lock: () => SQL): Promise<BlockedRetry> {
  const maintenance = createDatabase(databaseUrlAs("postgres", "postgres").toString(), { max: 1 });
  const jobsUrl = databaseUrlAs("sumdoor_jobs", "sumdoor_jobs");
  jobsUrl.searchParams.set("lock_timeout", "250");
  const userId = crypto.randomUUID();
  try {
    const spaceId = await maintenance.transaction(async (tx) => {
      await tx.execute(sql`insert into auth.users (id, email)
        values (${userId}, ${`${userId}@sumdoor.localhost`})`);
      const [space] = await tx.execute(sql`update public.spaces set base_currency = 'GBP'
        where owner_id = ${userId} returning id`);
      const id = String(space?.id);
      const { account } = await createAccount(tx, id, {
        name: "Run data",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
      });
      await tx.execute(sql`insert into public.transactions
          (space_id, account_id, currency, booked_date, amount_minor, status)
        values (${id}, ${account.id}, 'GBP', '2026-10-30', -6382173, 'posted')`);
      return id;
    });
    return await maintenance.transaction(async (tx) => {
      await tx.execute(lock());
      let raw: unknown;
      const reported = await thrownBy(() =>
        runTriggerExplicitBody({ ...RUN_DEPS, databaseUrl: jobsUrl.toString() }, async (ctx) => {
          try {
            return await retrySnapshotsSpace({ spaceId }, ctx);
          } catch (error) {
            raw = error;
            throw error;
          }
        }),
      );
      const snapshots = await tx.execute(
        sql`select base_amount_minor from public.transactions where space_id = ${spaceId}`,
      );
      expect([...snapshots]).toEqual([{ base_amount_minor: null }]);
      return { raw, reported };
    });
  } finally {
    await maintenance.execute(sql`delete from auth.users where id = ${userId}`);
    await maintenance.$client.end({ timeout: 1 });
  }
}

describe("[control:B12-S2-RUN-DATA] a failed run gives Trigger no SQL and no value of a row (ADR 0005 D2)", () => {
  test.each(["ambient", "explicit"] as const)(
    "an %s run reports only IDs for a failed child and a throwing inline consumer",
    async (mode) => {
      const maintenance = createDatabase(databaseUrlAs("postgres", "postgres").toString(), {
        max: 1,
      });
      const userId = crypto.randomUUID();
      const calls: string[] = [];
      const privateText =
        "Failed query: update transactions set amount_minor = -6382173 for user@example.com";
      const batchWaiter: TriggerBatchWaiter = async (taskIdentifier) => {
        calls.push(taskIdentifier);
        if (
          taskIdentifier === "ledger.enrich" ||
          taskIdentifier === "ledger.detect_transfers" ||
          taskIdentifier === "ledger.detect_duplicates"
        )
          return { id: "batch", runs: [{ ok: true, id: "child", taskIdentifier, output: null }] };
        return {
          id: "batch",
          runs: [{ ok: false, id: "child", taskIdentifier, error: privateText }],
        };
      };
      const deps = {
        ...RUN_DEPS,
        databaseUrl: databaseUrlAs("sumdoor_jobs", "sumdoor_jobs").toString(),
        batchWaiter,
      };
      const logged = spyOn(logger, "error").mockImplementation(() => {});
      const task = registerActivityConsumer({
        event: "profile.home_country_changed",
        id: "ledger.snapshot_balances",
        kind: "task",
        payload: ({ envelope }) => ({ spaceId: envelope.spaceId, date: "2026-10-31" }),
      });
      const inline = registerActivityConsumer({
        event: "profile.home_country_changed",
        id: "inline.failure",
        kind: "inline",
        run: async () => {
          calls.push("inline.failure");
          throw Object.assign(new Error(privateText), { name: "PostgresError", code: "22003" });
        },
      });
      const broadcast = registerActivityConsumer({
        event: "transaction.posted",
        id: "broadcast",
        kind: "inline",
        run: async () => {
          calls.push("broadcast");
        },
      });
      try {
        await maintenance.execute(sql`insert into auth.users (id, email)
          values (${userId}, ${`${userId}@sumdoor.localhost`})`);
        const [space] = await maintenance.execute(
          sql`select id from public.spaces where owner_id = ${userId}`,
        );
        const spaceId = String(space?.id);
        const work = async (_db: TriggerTransaction, recordEvents: RecordEvents) => {
          recordEvents(spaceId, [
            { event: "profile.home_country_changed", keyParts: ["first"], payload: {} },
          ]);
          recordEvents(spaceId, [
            {
              event: "transaction.posted",
              keyParts: ["second"],
              payload: { transactionId: crypto.randomUUID() },
            },
          ]);
        };
        const reported = await thrownBy(() =>
          mode === "ambient"
            ? runTriggerAmbientBody(deps, (ctx) => work(ctx.db, ctx.recordEvents))
            : runTriggerExplicitBody(deps, (ctx) => ctx.withTransaction(work)),
        );
        expect(calls).toEqual([
          "ledger.snapshot_balances",
          "inline.failure",
          "ledger.enrich",
          "ledger.detect_transfers",
          "ledger.detect_duplicates",
          "recurring.detect",
        ]);
        const failures = [
          { event: "profile.home_country_changed", consumerId: "ledger.snapshot_balances" },
          { event: "profile.home_country_changed", consumerId: "inline.failure" },
          { event: "transaction.posted", consumerId: "recurring.detect" },
        ].map(({ event, consumerId }) => ({
          event,
          consumerId,
          spaceId,
          correlationId: deps.correlationId,
          idempotencyKey: expect.stringMatching(
            new RegExp(`^${consumerId}:${spaceId}:[a-f0-9]{64}$`),
          ),
        }));
        expect(reported).toMatchObject({ name: "ActivityConsumerFailureError", failures });
        expect(reported).not.toHaveProperty("cause");
        expect(logged.mock.calls).toEqual(
          failures.map(({ event, ...ids }) => [
            "activity_consumer_failed",
            { eventName: event, ...ids },
          ]),
        );
        expect(JSON.stringify([reported, parseError(reported), logged.mock.calls])).not.toMatch(
          /6382173|22003|Failed query|update transactions|amount_minor|user@example.com/i,
        );
      } finally {
        broadcast();
        inline();
        task();
        logged.mockRestore();
        await maintenance.execute(sql`delete from auth.users where id = ${userId}`);
        await maintenance.$client.end({ timeout: 1 });
      }
    },
  );

  const lockTimeout = {
    type: "BUILT_IN_ERROR",
    name: "DatabaseError",
    message: "DatabaseError [55P03]",
    stackTrace: expect.stringContaining("DatabaseError [55P03]"),
  };

  test.each([
    [
      "the UPDATE of a snapshot",
      () => sql`select code from public.currencies where code = 'GBP' for update`,
      ['update "transactions"', "-6382173", "GBP"],
    ],
    [
      "the INSERT of the snapshot's audit Activity",
      () => sql`lock table public.activities in share mode`,
      ['insert into "activities"', "-6382173", "base_amount_minor"],
    ],
  ])(
    "a lock timeout on %s reports only its SQLSTATE",
    async (_statement, lock, leaked) => {
      const { raw, reported } = await retryWhileLocked(lock);
      const unscrubbed = JSON.stringify(parseError(raw));
      for (const text of ["Failed query:", "params:", ...leaked]) {
        expect(unscrubbed).toContain(JSON.stringify(text).slice(1, -1));
      }

      const runData = parseError(reported);
      expect<unknown>(runData).toEqual(lockTimeout);
      expect(JSON.stringify(runData)).not.toMatch(
        /6382173|GBP|base_amount_minor|Failed query|params|update "|insert into|canceling statement/i,
      );
      expect(reported).not.toHaveProperty("cause");
    },
    20_000,
  );

  const query = new DrizzleQueryError("update transactions", [-6382173], new Error("lost"));
  const postgresError = Object.assign(new Error("value -6382173"), {
    name: "PostgresError",
    code: "22003",
  });

  test.each<[string, unknown, string]>([
    ["a query with no SQLSTATE", query, "unknown"],
    ["a server error with no query", postgresError, "22003"],
    [
      "a server error below two other errors",
      new Error("step", { cause: new Error("inner", { cause: postgresError }) }),
      "22003",
    ],
    ["a cause that is no Error", new Error("step", { cause: { code: "23505" } }), "23505"],
    ["the text of a query in another error", new Error(`step: ${query.message}`), "unknown"],
  ])("%s becomes a new error with no cause", async (_case, failure, sqlstate) => {
    const deps = {
      ...RUN_DEPS,
      databaseUrl: databaseUrlAs("sumdoor_jobs", "sumdoor_jobs").toString(),
    };
    const fail = async () => {
      throw failure;
    };
    for (const run of [
      () => runTriggerExplicitBody(deps, fail),
      () => runTriggerAmbientBody(deps, fail),
    ]) {
      const reported = await thrownBy(run);
      expect(String(reported)).toBe(`DatabaseError: DatabaseError [${sqlstate}]`);
      expect(reported).not.toHaveProperty("cause");
      expect(JSON.stringify(parseError(reported))).not.toMatch(/6382173|update transactions/);
    }
  });

  const cycle = new Error("cycle");
  cycle.cause = cycle;

  test.each<[string, unknown]>([
    ["the ids of rows that do not convert", new UnconvertibleTransactionsError(["t1", "t2"])],
    ["a cause from outside the database", new Error("step", { cause: new Error("status 503") })],
    ["a broken socket", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })],
    ["a cause that is the error itself", cycle],
  ])("an error with %s stays the same error", async (_case, failure) => {
    const reported = await thrownBy(() =>
      runTriggerExplicitBody(
        { ...RUN_DEPS, databaseUrl: databaseUrlAs("sumdoor_jobs", "sumdoor_jobs").toString() },
        async () => {
          throw failure;
        },
      ),
    );
    expect(reported).toBe(failure);
  });
});

describe("apps/jobs Trigger explicit-transaction adapter (ADR 0005 D1, T30)", () => {
  test("provides no ambient db, calls internal API over HTTP with x-internal-key, and rejects planted callApi inside withTransaction before fetch starts", async () => {
    const requests: Array<{ url: string; key: string | null; body: unknown }> = [];
    const mockFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        key: headers.get("x-internal-key"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ result: { data: { json: { ok: true } } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    type StubTx = { readonly kind: "stub" };
    const stubTx: StubTx = { kind: "stub" };
    let txStarts = 0;
    let txReleased = 0;
    const ctx = createTriggerExplicitContext<StubTx>({
      correlationId: "run_stub",
      runTransaction: async (work) => {
        txStarts += 1;
        try {
          return await work(stubTx, () => {});
        } finally {
          txReleased += 1;
        }
      },
      apiInternalUrl: "https://api.sumdoor.com",
      internalApiKey: "secret-internal-key",
      fetch: mockFetch,
      signal: new AbortController().signal,
    });

    expect("db" in ctx).toBe(false);
    expect(txStarts).toBe(0);

    const out = await ctx.callApi("imports.readFile", { id: "batch-1" });
    expect(out).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.sumdoor.com/trpc/imports.readFile");
    expect(requests[0]?.key).toBe("secret-internal-key");

    await expect(
      ctx.withTransaction(async () => {
        await ctx.callApi("imports.readFile", { id: "batch-1" });
      }),
    ).rejects.toThrow(ExplicitTransactionCallApiError);
    expect(requests).toHaveLength(1);
    expect(txStarts).toBe(1);
    expect(txReleased).toBe(1);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.triggerChildrenAndWait([]);
      }),
    ).rejects.toThrow(ExplicitTransactionChildWaitError);
    expect(txStarts).toBe(2);
    expect(txReleased).toBe(2);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.withTransaction(async () => {});
      }),
    ).rejects.toThrow(/nested/i);
    expect(txStarts).toBe(3);
    expect(txReleased).toBe(3);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.triggerTask("fx.daily", {});
      }),
    ).rejects.toThrow(/triggerTask/i);
    expect(txStarts).toBe(4);
    expect(txReleased).toBe(4);
  });

  test("runTriggerExplicitBody manages a per-run sumdoor_jobs max:1 pool and releases connections between callbacks", async () => {
    const url = new URL(testDatabaseUrl());
    url.username = "sumdoor_jobs";
    url.password = "sumdoor_jobs";

    const roles: string[] = [];
    const output = await runTriggerExplicitBody(
      {
        databaseUrl: url.toString(),
        correlationId: "run_t30_explicit",
        apiInternalUrl: "https://api.sumdoor.com",
        internalApiKey: "secret-internal-key",
        signal: new AbortController().signal,
      },
      async (ctx) => {
        await ctx.withTransaction(async (tx) => {
          const [row] = await tx.execute(sql`select current_user as role`);
          roles.push(String(row?.role ?? ""));
        });
        await ctx.withTransaction(async (tx) => {
          const [row] = await tx.execute(sql`select current_user as role`);
          roles.push(String(row?.role ?? ""));
        });
        return { phases: roles.length };
      },
    );
    expect(roles).toEqual(["sumdoor_jobs", "sumdoor_jobs"]);
    expect(output).toEqual({ phases: 2 });
  });

  test.each([
    ["ambient", "run_t27_ambient"],
    ["explicit", "run_t27_explicit"],
  ] as const)(
    "a Trigger %s run commits its audit rows as sumdoor_jobs once across two attempts, with none on rollback (T27)",
    async (mode, correlationId) => {
      const url = new URL(testDatabaseUrl());
      const maintenance = createDatabase(
        Object.assign(new URL(url), { username: "postgres", password: "postgres" }).toString(),
        { max: 1 },
      );
      url.username = "sumdoor_jobs";
      url.password = "sumdoor_jobs";
      const userId = crypto.randomUUID();
      const children: unknown[] = [];
      const batchWaiter: TriggerBatchWaiter = async (id, items) => {
        children.push(...items);
        return {
          id: "batch",
          runs: items.map(() => ({
            ok: true as const,
            id: "child",
            taskIdentifier: id,
            output: {},
          })),
        };
      };
      const unregister = registerActivityConsumer({
        event: "profile.home_country_changed",
        id: "ledger.snapshot_balances",
        kind: "task",
        payload: ({ envelope }) => ({ spaceId: envelope.spaceId, date: "2026-10-31" }),
      });
      const info = spyOn(logger, "info").mockImplementation(() => {});
      const unregisterInline = registerActivityConsumer({
        event: "profile.home_country_changed",
        id: "test.trigger_role",
        kind: "inline",
        run: async ({ envelope }, runtime) => {
          const [row] = await runtime.transact((db) =>
            db.execute(sql`select current_user as role`),
          );
          runtime.log.info({
            event: "test.trigger_role",
            ids: { role: String(row?.role), correlationId: envelope.correlationId },
          });
        },
      });
      const attempt = (spaceId: string, name: string, fail: boolean) => {
        const deps = {
          databaseUrl: url.toString(),
          correlationId,
          apiInternalUrl: "https://api.sumdoor.com",
          internalApiKey: "secret-internal-key",
          signal: new AbortController().signal,
        };
        const work = async (db: TriggerTransaction, recordEvents: RecordEvents) => {
          await db.execute(sql`update public.spaces set name = ${name} where id = ${spaceId}`);
          recordEvents(spaceId, [
            { event: "profile.home_country_changed", keyParts: [name], payload: { to: name } },
          ]);
          if (fail) throw new Error("attempt failed");
        };
        return mode === "ambient"
          ? runTriggerAmbientBody({ ...deps, batchWaiter }, (ctx) => work(ctx.db, ctx.recordEvents))
          : runTriggerExplicitBody({ ...deps, batchWaiter }, (ctx) => ctx.withTransaction(work));
      };
      try {
        await maintenance.execute(sql`insert into auth.users (id, email)
          values (${userId}, ${`${userId}@sumdoor.localhost`})`);
        const [space] = await maintenance.execute(
          sql`select id from public.spaces where owner_id = ${userId}`,
        );
        const spaceId = String(space?.id);
        await expect(attempt(spaceId, "failed", true)).rejects.toThrow("attempt failed");
        expect(children).toEqual([]);
        await attempt(spaceId, "kept", false);
        await attempt(spaceId, "kept", false);
        expect(children).toHaveLength(2);
        expect(children[0]).toEqual({
          payload: { spaceId, date: "2026-10-31" },
          options: {
            idempotencyKey: expect.stringMatching(
              new RegExp(`^ledger\\.snapshot_balances:${spaceId}:[a-f0-9]{64}$`),
            ),
          },
        });
        expect(children[1]).toEqual(children[0]);
        expect(info.mock.calls).toEqual([
          ["test.trigger_role", { role: "sumdoor_jobs", correlationId }],
          ["test.trigger_role", { role: "sumdoor_jobs", correlationId }],
        ]);
        const rows = await maintenance.execute(sql`select type, actor_kind, actor_id, door,
            correlation_id, payload from public.activities
          where space_id = ${spaceId} and type <> 'space_created'`);
        expect([...rows]).toEqual([
          {
            type: "home_country_changed",
            actor_kind: "system",
            actor_id: null,
            door: "job",
            correlation_id: correlationId,
            payload: { to: "kept" },
          },
        ]);
      } finally {
        unregisterInline();
        info.mockRestore();
        unregister();
        await maintenance.execute(sql`delete from auth.users where id = ${userId}`);
        await maintenance.$client.end({ timeout: 1 });
      }
    },
  );

  test.each([
    ["the pinned day, not the date of its cron timestamp", {}, "2026-10-31"],
    ["the date that a manual run names", { date: "2026-10-08" }, "2026-10-08"],
  ])("[control:T31-CRON-DAY] an fx.daily run takes %s", async (_label, manual, day) => {
    const url = new URL(testDatabaseUrl());
    url.username = "sumdoor_jobs";
    url.password = "sumdoor_jobs";
    const before = process.env.SUMDOOR_TODAY;
    process.env.SUMDOOR_TODAY = "2026-10-31";
    try {
      const requestedDates: Array<string | null> = [];
      const run = runTriggerExplicitBody(
        {
          databaseUrl: url.toString(),
          correlationId: "run_t31_cron_day",
          apiInternalUrl: "https://api.sumdoor.com",
          internalApiKey: "secret-internal-key",
          signal: new AbortController().signal,
        },
        (ctx) =>
          runFxDailyTask({ timestamp: new Date("2026-11-24T16:30:00Z"), ...manual }, ctx, {
            fetch: async (input) => {
              requestedDates.push(new URL(String(input)).searchParams.get("date"));
              return new Response("gone", { status: 503 });
            },
          }),
      );
      await expect(run).rejects.toThrow("fx.daily failed for the ECB history, the daily load");
      expect(requestedDates).toEqual([null, day]);
    } finally {
      if (before === undefined) delete process.env.SUMDOOR_TODAY;
      else process.env.SUMDOOR_TODAY = before;
    }
  });

  test("Trigger follow-on triggerTask and triggerChildrenAndWait reject unknown task ids and invalid payloads before SDK dispatch", async () => {
    let sdkCalls = 0;
    const ctx = createTriggerExplicitContext<{ readonly kind: "stub" }>({
      correlationId: "run_stub",
      runTransaction: async (work) => work({ kind: "stub" }, () => {}),
      apiInternalUrl: "https://api.sumdoor.com",
      internalApiKey: "secret-internal-key",
      signal: new AbortController().signal,
      triggerSender: async (id) => {
        sdkCalls += 1;
        return { mode: "trigger", runId: "r_1", taskId: id };
      },
      batchWaiter: async (id, items) => {
        sdkCalls += 1;
        return {
          id: "b_1",
          runs: items.map(() => ({ ok: true as const, id: "r_1", taskIdentifier: id, output: {} })),
        };
      },
    });

    await expect(ctx.triggerTask("unknown.task", {})).rejects.toThrow(/Unknown task id/i);
    await expect(ctx.triggerTask("fx.daily", { date: "not-a-date" })).rejects.toThrow();
    await expect(
      ctx.triggerChildrenAndWait([{ entityId: "e1", id: "unknown.task", payload: {} }]),
    ).rejects.toThrow(/Unknown task id/i);
    await expect(
      ctx.triggerChildrenAndWait([{ entityId: "e1", id: "fx.daily", payload: { date: "bad" } }]),
    ).rejects.toThrow();
    expect(sdkCalls).toBe(0);

    const receipt = await ctx.triggerTask("fx.daily", { date: "2026-10-08" });
    expect(receipt).toEqual({ mode: "trigger", runId: "r_1", taskId: "fx.daily" });
    expect(sdkCalls).toBe(1);
  });
});

test("[control:B18-TRIGGER] Fly reads decisions by ID and the jobs role refreshes 501 followers in two pages", async () => {
  const maintenance = createDatabase(databaseUrlAs("postgres", "postgres").toString(), { max: 1 });
  const userId = crypto.randomUUID();
  const merchantId = crypto.randomUUID();
  const submissionId = crypto.randomUUID();
  const requests: unknown[] = [];
  try {
    await maintenance.execute(
      sql`insert into auth.users (id,email) values (${userId},${userId} || '@sumdoor.localhost')`,
    );
    const [space] = await maintenance.execute(sql`update public.spaces set base_currency='EUR'
      where owner_id=${userId} returning id`);
    const spaceId = String(space?.id);
    const { account } = await createAccount(maintenance, spaceId, {
      name: "Maple",
      kind: "checking",
      classification: "asset",
      currency: "EUR",
    });
    await maintenance.execute(sql`insert into public.merchants(id,slug,canonical_name,status)
      values (${merchantId},${merchantId},'Maple Mill','approved')`);
    await maintenance.execute(sql`insert into public.transactions
      (space_id,account_id,currency,booked_date,amount_minor,status,merchant_id,merchant_source,display_name)
      select ${spaceId},${account.id},'EUR','2026-10-20',-300,'posted',${merchantId},'exact','Maple'
      from generate_series(1,501)`);
    const run = (input: unknown) =>
      runTriggerExplicitBody(
        {
          ...RUN_DEPS,
          batchWaiter: async (taskIdentifier, items) => {
            expect(taskIdentifier).toBe("analytics.rollup");
            const runs = await Promise.all(
              items.map(async ({ payload }) => {
                const input = TASK_PAYLOADS["analytics.rollup"].parse(payload);
                expect(input).toEqual({ spaceId });
                const output = await runTriggerAmbientBody(
                  {
                    ...RUN_DEPS,
                    databaseUrl: databaseUrlAs("sumdoor_jobs", "sumdoor_jobs").toString(),
                  },
                  (ctx) => rollup(input, ctx),
                );
                expect(output).toEqual({ spaceId });
                return { id: crypto.randomUUID(), ok: true as const, taskIdentifier, output };
              }),
            );
            return { id: crypto.randomUUID(), runs };
          },
          databaseUrl: databaseUrlAs("sumdoor_jobs", "sumdoor_jobs").toString(),
          fetch: async (url, init) => {
            const body: unknown = JSON.parse(String(init?.body));
            requests.push({
              url: String(url),
              key: new Headers(init?.headers).get("x-internal-key"),
              body,
            });
            const json = { kind: "updated", merchantId, canonicalName: "Maple Mill" };
            return Response.json({ result: { data: { json } } });
          },
        },
        (ctx) => runReResolveTask(input, ctx),
      );
    for (const input of [{ submissionId }, { merchantId }]) {
      requests.length = 0;
      await run(input);
      const decision = {
        url: RUN_DEPS.apiInternalUrl + "/trpc/merchants.resolutionSource",
        key: RUN_DEPS.internalApiKey,
        body: { json: input },
      };
      expect(requests).toEqual([decision, decision, decision]);
    }
    const [count] = await maintenance.execute(sql`select count(*)::int as n from public.transactions
      where space_id=${spaceId} and display_name='Maple Mill'`);
    expect(count?.n).toBe(501);
    const changes =
      await maintenance.execute(sql`select (payload->>'count')::int as n from public.activities
      where space_id=${spaceId} and type='transactions_enriched' order by n`);
    expect(changes.map((r) => r.n)).toEqual([1, 500]);
  } finally {
    await maintenance.execute(sql`delete from auth.users where id=${userId}`);
    await maintenance.execute(sql`delete from public.merchants where id=${merchantId}`);
    await maintenance.$client.end({ timeout: 1 });
  }
}, 30000);

test("[control:B18-MERGE-WORKER] the jobs role follows a verified pair once and sends no Space to the lookup", async () => {
  const maintenance = createDatabase(databaseUrlAs("postgres", "postgres").toString(), { max: 1 });
  const userId = crypto.randomUUID();
  const loserId = crypto.randomUUID();
  const winnerId = crypto.randomUUID();
  const payload = { loserId, winnerId };
  try {
    await maintenance.execute(
      sql`insert into auth.users(id,email) values(${userId},${userId} || '@sumdoor.localhost')`,
    );
    const [space] = await maintenance.execute(sql`update public.spaces set base_currency='EUR'
      where owner_id=${userId} returning id`);
    const spaceId = String(space?.id);
    const { account } = await createAccount(maintenance, spaceId, {
      name: "Orchard",
      kind: "checking",
      classification: "asset",
      currency: "EUR",
    });
    await maintenance.execute(sql`insert into public.merchants(id,slug,canonical_name,status,merged_into)
      values (${winnerId},${winnerId},'Orchard','approved',null),
      (${loserId},${loserId},'Old Orchard','retired',${winnerId})`);
    await maintenance.execute(sql`insert into public.transactions
      (space_id,account_id,currency,booked_date,amount_minor,status,merchant_id,merchant_source,locked_fields)
      values (${spaceId},${account.id},'EUR','2026-10-20',-300,'posted',${loserId},'exact',array['display_name']),
      (${spaceId},${account.id},'EUR','2026-10-21',-400,'posted',${loserId},'exact',array['merchant_confidence'])`);
    const lookup = {
      url: RUN_DEPS.apiInternalUrl + "/trpc/merchants.mergeSource",
      body: { json: payload },
    };
    const rollups: unknown[] = [];
    for (let run = 0; run < 2; run++) {
      const requests: unknown[] = [];
      await runTriggerExplicitBody(
        {
          ...RUN_DEPS,
          correlationId: crypto.randomUUID(),
          databaseUrl: databaseUrlAs("sumdoor_jobs", "sumdoor_jobs").toString(),
          fetch: async (url, init) => {
            requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            return Response.json({ result: { data: { json: { canonicalName: "Orchard" } } } });
          },
          batchWaiter: async (taskIdentifier, items) => {
            rollups.push(...items.map(({ payload }) => ({ taskIdentifier, payload })));
            return {
              id: crypto.randomUUID(),
              runs: items.map(() => ({
                id: crypto.randomUUID(),
                ok: true as const,
                taskIdentifier,
                output: { spaceId },
              })),
            };
          },
        },
        (ctx) => runApplyMergeTask(payload, ctx),
      );
      expect(requests).toEqual([lookup, lookup, lookup]);
    }
    expect(rollups).toEqual([{ taskIdentifier: "analytics.rollup", payload: { spaceId } }]);
    const rows =
      await maintenance.execute(sql`select merchant_id, display_name from public.transactions
      where space_id=${spaceId} order by booked_date`);
    expect([...rows]).toEqual([
      { merchant_id: winnerId, display_name: null },
      { merchant_id: loserId, display_name: null },
    ]);
  } finally {
    await maintenance.execute(sql`delete from auth.users where id=${userId}`);
    await maintenance.execute(
      sql`delete from public.merchants where id in (${loserId},${winnerId})`,
    );
    await maintenance.$client.end({ timeout: 1 });
  }
});
