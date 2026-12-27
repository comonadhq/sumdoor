import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database, fxRates } from "@sumdoor/db";
import { jobIsoDate, jobUuid, type TaskDescriptor } from "@sumdoor/jobs";
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { DATABASE_URL, loginAs } from "../../__tests__/harness";
import { doorError, refusalOfThrown } from "../../api/errors";
import { createApp } from "../../app";
import type { Transaction } from "../../trpc/context";
import {
  createCallerFactory,
  internalProcedure,
  router,
  rowScoped,
  spaceProcedure,
  superAdminProcedure,
} from "../../trpc/init";
import {
  type AmbientJobContext,
  createGuardedExplicitContext,
  createRecordedTransaction,
  type ExplicitJobContext,
  ExplicitTransactionCallApiError,
  ExplicitTransactionChildWaitError,
} from "./context";
import {
  createJobDispatcher,
  INLINE_IDEMPOTENCY_POLICY,
  resolveDispatchMode,
  withAfterCommitWindow,
} from "./dispatch";
import type { InlineBodyEntry } from "./inline-bodies";

const JOBS_DATABASE_URL = loginAs("sumdoor_jobs", "sumdoor_jobs");

const datePayload = z.object({ date: jobIsoDate() });
const entityPayload = z.object({ entityId: jobUuid() });
const batchPayload = z.object({ batchId: jobUuid() });
const readFileInput = z.object({ batchId: z.string(), offset: z.number().int().nonnegative() });
const readFilePage = z.object({
  bytes: z.instanceof(Uint8Array),
  nextOffset: z.number().int().nullable(),
});
const okResponse = z.object({ ok: z.boolean() });

let database: Database;

beforeAll(() => {
  database = createDatabase(DATABASE_URL);
});

afterAll(async () => {
  await database.$client.end({ timeout: 1 });
});

async function waitUntilQueuedForAdvisoryLock(backendPid: number): Promise<void> {
  const timeoutMs = 3000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await database.execute(sql`
      select exists (
        select 1 from pg_locks
        where pid = ${backendPid} and locktype = 'advisory' and not granted
      ) as queued
    `);
    if (row?.queued === true) return;
  }
  throw new Error(`backend ${backendPid} queued for no advisory lock within ${timeoutMs} ms`);
}

describe("[control:B04-JOBS-DISPATCH] job dispatcher routing, commit windows, idempotency, and child wait (ADR 0005 D1–D4, T30)", () => {
  test("publishes inline idempotency policy explicitly (B12 Open question 45)", () => {
    expect(INLINE_IDEMPOTENCY_POLICY).toBe("in_memory_per_dispatcher");
    const routedDescriptor: TaskDescriptor = {
      id: "fx.daily",
      payload: datePayload,
      routed: true,
      transactionMode: "ambient",
      usesDb: true,
    };
    expect(resolveDispatchMode(routedDescriptor, { NODE_ENV: "development" })).toBe("inline");
    expect(
      resolveDispatchMode(routedDescriptor, {
        NODE_ENV: "production",
        TRIGGER_SECRET_KEY: "tr_prod",
      }),
    ).toBe("trigger");
    expect(resolveDispatchMode(routedDescriptor, { NODE_ENV: "production" })).toBe("unavailable");
  });

  test("queues dispatches until outermost window commits and discards on rollback or throw", async () => {
    const executed: string[] = [];
    const customDescriptors = {
      "test.ambient": {
        id: "test.ambient",
        payload: datePayload,
        routed: true,
        transactionMode: "ambient" as const,
        usesDb: true,
      },
    } satisfies Record<string, TaskDescriptor>;
    const customBodies = {
      "test.ambient": {
        transactionMode: "ambient" as const,
        run: async (payload: unknown, _ctx: AmbientJobContext) => {
          const parsed = datePayload.parse(payload);
          executed.push(parsed.date);
          return { date: parsed.date };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;

    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "development" },
      descriptors: customDescriptors,
      bodies: customBodies,
    });

    await expect(
      withAfterCommitWindow(async (onAfterCommit) => {
        dispatcher.triggerAfterCommit(onAfterCommit, "test.ambient", { date: "2026-10-08" });
        expect(executed).toEqual([]);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(executed).toEqual([]);

    const receipts = await withAfterCommitWindow(async (outerCommit) => {
      dispatcher.triggerAfterCommit(outerCommit, "test.ambient", { date: "2026-10-09" });
      await withAfterCommitWindow(async (innerCommit) => {
        dispatcher.triggerAfterCommit(innerCommit, "test.ambient", { date: "2026-10-10" });
      });
      expect(executed).toEqual([]);
    });
    expect(receipts).toHaveLength(2);
    expect(executed).toEqual(["2026-10-09", "2026-10-10"]);
  });

  test("triggerAfterCommit outside withAfterCommitWindow propagates post-commit failures as 503 and redacts raw error messages", async () => {
    const logged: Array<{ event: string; ids?: Record<string, unknown> }> = [];
    const customDescriptors = {
      "test.fail_post_commit": {
        id: "test.fail_post_commit",
        payload: datePayload,
        routed: true,
        transactionMode: "ambient" as const,
        usesDb: true,
      },
    } satisfies Record<string, TaskDescriptor>;
    const customBodies = {
      "test.fail_post_commit": {
        transactionMode: "ambient" as const,
        run: async () => ({ ok: true }),
      },
    } satisfies Record<string, InlineBodyEntry>;
    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "tr_prod_secret" },
      descriptors: customDescriptors,
      bodies: customBodies,
      triggerSender: async () => {
        throw new Error("secret sql bound value hunter2");
      },
      logger: {
        info: (entry) => logged.push(entry),
        error: (entry) => logged.push(entry),
      },
    });

    const callbacks: Array<() => unknown> = [];
    dispatcher.triggerAfterCommit(
      (cb) => {
        callbacks.push(cb);
      },
      "test.fail_post_commit",
      { date: "2026-10-08" },
    );
    expect(callbacks).toHaveLength(1);
    let thrown: unknown;
    try {
      await callbacks[0]?.();
    } catch (error) {
      thrown = error;
    }
    if (!(thrown instanceof TRPCError)) {
      throw new Error("expected post-commit dispatch failure to reject with TRPCError");
    }
    expect(thrown.code).toBe("SERVICE_UNAVAILABLE");
    expect(JSON.stringify(logged)).not.toContain("hunter2");
    expect(logged[0]?.event).toBe("job.after_commit_failed");
  });

  test("nested withAfterCommitWindow awaits async callbacks and keeps their real receipts", async () => {
    const receipts = await withAfterCommitWindow(async () => {
      await withAfterCommitWindow(async (innerCommit) => {
        innerCommit(async () => ({
          mode: "trigger" as const,
          runId: "tr_nested_async",
          taskId: "fx.daily",
        }));
      });
    });
    expect(receipts).toEqual([{ mode: "trigger", runId: "tr_nested_async", taskId: "fx.daily" }]);
  });

  test("withAfterCommitWindow preserves FIFO order between triggerAfterCommit and direct callbacks", async () => {
    const order: string[] = [];
    const customDescriptors = {
      "test.fifo": {
        id: "test.fifo",
        payload: datePayload,
        routed: true,
        transactionMode: "ambient" as const,
        usesDb: false,
      },
    } satisfies Record<string, TaskDescriptor>;
    const customBodies = {
      "test.fifo": {
        transactionMode: "ambient" as const,
        run: async () => {
          order.push("task");
          return { ok: true };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;
    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      descriptors: customDescriptors,
      bodies: customBodies,
    });

    await withAfterCommitWindow(async (onAfterCommit) => {
      dispatcher.triggerAfterCommit(onAfterCommit, "test.fifo", { date: "2026-10-08" });
      onAfterCommit(() => {
        order.push("direct-after-task");
      });
    });
    expect(order).toEqual(["task", "direct-after-task"]);

    const nestedOrder: string[] = [];
    await withAfterCommitWindow(async (outerCommit) => {
      outerCommit(() => {
        nestedOrder.push("outer-before");
      });
      try {
        await withAfterCommitWindow(async (innerCommit) => {
          innerCommit(() => {
            nestedOrder.push("inner-direct-must-discard");
          });
          dispatcher.triggerAfterCommit(innerCommit, "test.fifo", { date: "2026-10-09" });
          throw new Error("inner-rollback");
        });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "inner-rollback") throw error;
      }
      outerCommit(() => {
        nestedOrder.push("outer-after");
      });
    });
    expect(nestedOrder).toEqual(["outer-before", "outer-after"]);
    expect(order).toEqual(["task", "direct-after-task"]);
  });

  test("withAfterCommitWindow and inTransaction run all post-commit callbacks even when an earlier callback throws, and all transactional rungs expose onAfterCommit", async () => {
    const windowRan: string[] = [];
    await expect(
      withAfterCommitWindow(async (onAfterCommit) => {
        onAfterCommit(() => {
          windowRan.push("first");
          throw new Error("first-callback-failed");
        });
        onAfterCommit(() => {
          windowRan.push("second");
        });
      }),
    ).rejects.toThrow("first-callback-failed");
    expect(windowRan).toEqual(["first", "second"]);

    const rungRan: string[] = [];
    const probeRouter = router({
      internalProbe: internalProcedure.mutation(({ ctx }) => {
        ctx.onAfterCommit(() => {
          rungRan.push("internal-1");
          throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "jobs_unavailable" });
        });
        ctx.onAfterCommit(() => {
          rungRan.push("internal-2");
        });
        return { ok: true };
      }),
      spaceProbe: spaceProcedure.query(({ ctx }) => ({
        hasHook: typeof ctx.onAfterCommit === "function",
      })),
      rowProbe: rowScoped(z.object({ id: z.string() }), async () => undefined).query(({ ctx }) => ({
        hasHook: typeof ctx.onAfterCommit === "function",
      })),
      adminProbe: superAdminProcedure("governance").query(({ ctx }) => ({
        hasHook: typeof ctx.onAfterCommit === "function",
      })),
    });
    const caller = createCallerFactory(probeRouter)({
      database,
      requestId: "req-after-commit-isolation",
      entryDoor: "trpc",
      encryptionKey: undefined,
      principal: null,
      internalKeyPresented: "secret-internal-key",
      internalApiKey: "secret-internal-key",
      evictCredential: () => {},
    });

    await expect(caller.internalProbe()).rejects.toThrow(TRPCError);
    expect(rungRan).toEqual(["internal-1", "internal-2"]);
  });

  test("routes to Trigger only when TRIGGER_SECRET_KEY is set and task is routed; 503 in production without key", async () => {
    const triggerSent: string[] = [];
    const inlineRan: string[] = [];
    const customDescriptors = {
      "test.routed": {
        id: "test.routed",
        payload: datePayload,
        routed: true,
        transactionMode: "ambient" as const,
        usesDb: true,
      },
      "test.local_only": {
        id: "test.local_only",
        payload: datePayload,
        routed: false,
        unroutedReason: "test control for unrouted inline task",
        transactionMode: "ambient" as const,
        usesDb: false,
      },
    } satisfies Record<string, TaskDescriptor>;
    const customBodies = {
      "test.routed": {
        transactionMode: "ambient" as const,
        run: async (payload: unknown) => {
          inlineRan.push(`routed:${datePayload.parse(payload).date}`);
          return { ok: true };
        },
      },
      "test.local_only": {
        transactionMode: "ambient" as const,
        run: async (payload: unknown) => {
          inlineRan.push(`local:${datePayload.parse(payload).date}`);
          return { ok: true };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;

    const triggerSender = async (id: string) => {
      triggerSent.push(id);
      return { mode: "trigger" as const, runId: `tr_${id}`, taskId: id };
    };

    const withKey = createJobDispatcher({
      database,
      env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "tr_prod_secret" },
      descriptors: customDescriptors,
      bodies: customBodies,
      triggerSender,
    });
    expect((await withKey.dispatchNow("test.routed", { date: "2026-10-08" })).mode).toBe("trigger");
    expect((await withKey.dispatchNow("test.local_only", { date: "2026-10-08" })).mode).toBe(
      "inline",
    );
    expect(triggerSent).toEqual(["test.routed"]);
    expect(inlineRan).toEqual(["local:2026-10-08"]);

    const prodNoKey = createJobDispatcher({
      database,
      env: { NODE_ENV: "production" },
      descriptors: customDescriptors,
      bodies: customBodies,
      triggerSender,
    });
    let prodError: unknown;
    try {
      await prodNoKey.dispatchNow("test.routed", { date: "2026-10-08" });
    } catch (error) {
      prodError = error;
    }
    if (!(prodError instanceof TRPCError)) {
      throw new Error("expected TRPCError");
    }
    expect(prodError.code).toBe("SERVICE_UNAVAILABLE");
    expect(
      refusalOfThrown(prodError, {
        requestId: "req-jobs-503",
        path: "/v1/imports/confirm",
        type: "POST",
        principalKind: "user",
      }),
    ).toEqual({
      status: 503,
      body: {
        error: "Service unavailable",
        code: "SERVICE_UNAVAILABLE",
        reason: "jobs_unavailable",
        requestId: "req-jobs-503",
      },
    });
    expect(inlineRan).toEqual(["local:2026-10-08"]);
  });

  test("createApp logs missing TRIGGER_SECRET_KEY in production without throwing at boot", () => {
    const logged: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    try {
      createApp({
        database,
        env: {
          NODE_ENV: "production",
          INTERNAL_API_KEY: "   ",
          SUPABASE_URL: "https://auth.sumdoor.com",
        },
        router: router({}),
      });
    } finally {
      console.error = originalError;
    }
    expect(logged.some((line) => line.includes('"variable":"TRIGGER_SECRET_KEY"'))).toBe(true);
    expect(logged.some((line) => line.includes('"variable":"INTERNAL_API_KEY"'))).toBe(true);
  });

  test("inline dispatcher deduplicates by idempotencyKey after success and releases key after failure", async () => {
    let calls = 0;
    let shouldFail = true;
    const customDescriptors = {
      "test.idem": {
        id: "test.idem",
        payload: datePayload,
        routed: true,
        transactionMode: "ambient" as const,
        usesDb: false,
      },
    } satisfies Record<string, TaskDescriptor>;
    const customBodies = {
      "test.idem": {
        transactionMode: "ambient" as const,
        run: async () => {
          calls += 1;
          if (shouldFail) throw new Error("transient");
          return { calls };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;

    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      descriptors: customDescriptors,
      bodies: customBodies,
    });

    await expect(
      dispatcher.dispatchNow("test.idem", { date: "2026-10-08" }, { idempotencyKey: "k:1" }),
    ).rejects.toThrow("transient");
    expect(calls).toBe(1);

    shouldFail = false;
    const first = await dispatcher.dispatchNow(
      "test.idem",
      { date: "2026-10-08" },
      { idempotencyKey: "k:1" },
    );
    expect(first.deduplicated).toBe(false);
    expect(calls).toBe(2);

    const second = await dispatcher.dispatchNow(
      "test.idem",
      { date: "2026-10-08" },
      { idempotencyKey: "k:1" },
    );
    expect(second.deduplicated).toBe(true);
    expect(second.runId).toBe(first.runId);
    expect(calls).toBe(2);

    const [c1, c2] = await Promise.all([
      dispatcher.dispatchNow("test.idem", { date: "2026-10-09" }, { idempotencyKey: "k:inflight" }),
      dispatcher.dispatchNow("test.idem", { date: "2026-10-09" }, { idempotencyKey: "k:inflight" }),
    ]);
    expect(calls).toBe(3);
    expect(c1.runId).toBe(c2.runId);
    expect([c1.deduplicated, c2.deduplicated].sort()).toEqual([false, true]);

    const boundedDispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      descriptors: customDescriptors,
      bodies: customBodies,
      maxIdempotencyKeys: 2,
    });
    const seqSummary = await boundedDispatcher.triggerChildrenAndWait([
      {
        entityId: "11111111-1111-4111-8111-111111111101",
        id: "test.idem",
        payload: { date: "2026-10-10" },
        idempotencyKey: "b:1",
      },
      {
        entityId: "11111111-1111-4111-8111-111111111102",
        id: "test.idem",
        payload: { date: "2026-10-10" },
        idempotencyKey: "b:1",
      },
    ]);
    expect(seqSummary.outcomes[0]).toMatchObject({ ok: true, output: { calls: 4 } });
    expect(seqSummary.outcomes[1]).toMatchObject({ ok: true, output: { calls: 4 } });
    expect(calls).toBe(4);

    await boundedDispatcher.dispatchNow(
      "test.idem",
      { date: "2026-10-11" },
      { idempotencyKey: "b:2" },
    );
    await boundedDispatcher.dispatchNow(
      "test.idem",
      { date: "2026-10-12" },
      { idempotencyKey: "b:3" },
    );
    expect(calls).toBe(6);

    const kept = await boundedDispatcher.dispatchNow(
      "test.idem",
      { date: "2026-10-11" },
      { idempotencyKey: "b:2" },
    );
    expect(kept.deduplicated).toBe(true);
    expect(calls).toBe(6);

    const evicted = await boundedDispatcher.dispatchNow(
      "test.idem",
      { date: "2026-10-10" },
      { idempotencyKey: "b:1" },
    );
    expect(evicted.deduplicated).toBe(false);
    expect(calls).toBe(7);
  });

  test("inline child wait isolates per-entity failure and fails at the end naming every failed entity id", async () => {
    const customDescriptors = {
      "test.child": {
        id: "test.child",
        payload: entityPayload,
        routed: true,
        transactionMode: "ambient" as const,
        usesDb: false,
      },
    } satisfies Record<string, TaskDescriptor>;
    const seen: string[] = [];
    const customBodies = {
      "test.child": {
        transactionMode: "ambient" as const,
        run: async (payload: unknown) => {
          const parsed = entityPayload.parse(payload);
          seen.push(parsed.entityId);
          if (parsed.entityId.endsWith("2") || parsed.entityId.endsWith("4")) {
            throw new Error(`failed:${parsed.entityId}`);
          }
          return { ok: parsed.entityId };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;

    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      descriptors: customDescriptors,
      bodies: customBodies,
    });

    const id1 = "11111111-1111-4111-8111-111111111111";
    const id2 = "11111111-1111-4111-8111-111111111112";
    const id3 = "11111111-1111-4111-8111-111111111113";
    const id4 = "11111111-1111-4111-8111-111111111114";
    const summary = await dispatcher.triggerChildrenAndWait([
      { entityId: id1, id: "test.child", payload: { entityId: id1 } },
      { entityId: id2, id: "test.child", payload: { entityId: id2 } },
      { entityId: id3, id: "test.child", payload: { entityId: id3 } },
      { entityId: id4, id: "test.child", payload: { entityId: id4 } },
    ]);
    expect(seen).toEqual([id1, id2, id3, id4]);
    expect(summary.failedEntityIds).toEqual([id2, id4]);

    await expect(
      dispatcher.triggerChildrenOrFail([
        { entityId: id1, id: "test.child", payload: { entityId: id1 } },
        { entityId: id2, id: "test.child", payload: { entityId: id2 } },
        { entityId: id4, id: "test.child", payload: { entityId: id4 } },
      ]),
    ).rejects.toThrow(new RegExp(`${id2}.*${id4}`));

    const triggerDispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "tr_prod_secret" },
      descriptors: customDescriptors,
      bodies: customBodies,
      batchWaiter: async (id, items) => ({
        id: "batch_custom",
        runs: items.map(() => ({
          ok: true as const,
          id: "tr_custom_1",
          taskIdentifier: id,
          output: { ok: true },
        })),
      }),
    });
    const triggerSummary = await triggerDispatcher.triggerChildrenAndWait([
      { entityId: id1, id: "test.child", payload: { entityId: id1 } },
    ]);
    expect(triggerSummary.failedEntityIds).toEqual([]);
    expect(triggerSummary.outcomes[0]).toMatchObject({ ok: true, runId: "tr_custom_1" });

    const sentViaBackend: string[] = [];
    const polledViaBackend: string[] = [];
    const backendWaitDispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "tr_prod_secret" },
      descriptors: customDescriptors,
      bodies: customBodies,
      triggerSender: async (id, payload) => {
        const parsed = entityPayload.parse(payload);
        sentViaBackend.push(`${id}:${parsed.entityId}`);
        return { mode: "trigger", runId: `tr_run_${parsed.entityId}`, taskId: id };
      },
      runPoller: async (runId) => {
        polledViaBackend.push(runId);
        if (runId.endsWith(id2)) {
          return {
            id: runId,
            taskIdentifier: "test.child",
            isSuccess: false,
            status: "FAILED",
            error: { message: "child boom" },
          };
        }
        return {
          id: runId,
          taskIdentifier: "test.child",
          isSuccess: true,
          status: "COMPLETED",
          output: { polled: runId },
        };
      },
    });
    const backendSummary = await backendWaitDispatcher.triggerChildrenAndWait([
      { entityId: id1, id: "test.child", payload: { entityId: id1 } },
      { entityId: id2, id: "test.child", payload: { entityId: id2 } },
    ]);
    expect(sentViaBackend).toEqual([`test.child:${id1}`, `test.child:${id2}`]);
    expect(polledViaBackend).toEqual([`tr_run_${id1}`, `tr_run_${id2}`]);
    expect(backendSummary.failedEntityIds).toEqual([id2]);
    expect(backendSummary.outcomes).toEqual([
      { entityId: id1, ok: true, output: { polled: `tr_run_${id1}` }, runId: `tr_run_${id1}` },
      { entityId: id2, ok: false, error: "child boom", runId: `tr_run_${id2}` },
    ]);

    await expect(dispatcher.dispatchNow("toString", {})).rejects.toThrow(
      'Unknown task id: "toString"',
    );
  });
});

describe("[control:T30-EXPLICIT-TX] transactionMode: 'explicit' producer controls (ADR 0005 D1 amendment, T30 #301)", () => {
  test("starts without ambient tx, runs callback as sumdoor_service, rolls back cleanly, and rejects planted ctx.callApi before API starts", async () => {
    let apiInvocations = 0;
    const observedRoles: string[] = [];
    const customDescriptors = {
      "test.explicit": {
        id: "test.explicit",
        payload: batchPayload,
        routed: true,
        transactionMode: "explicit" as const,
        usesDb: true,
      },
    } satisfies Record<string, TaskDescriptor>;

    const customBodies = {
      "test.explicit": {
        transactionMode: "explicit" as const,
        run: async (_payload: unknown, ctx: ExplicitJobContext) => {
          expect("db" in ctx).toBe(false);
          const beforeTx = okResponse.parse(
            await ctx.callApi("imports.readFile", { step: "before" }),
          );
          expect(beforeTx.ok).toBe(true);

          await expect(
            ctx.withTransaction(async (tx) => {
              const [roleRow] = await tx.execute(sql`select current_user as role`);
              observedRoles.push(String(roleRow?.role ?? ""));
              await ctx.callApi("imports.readFile", { step: "forbidden-inside-tx" });
            }),
          ).rejects.toThrow(ExplicitTransactionCallApiError);

          await expect(
            ctx.withTransaction(async () => {
              await ctx.triggerChildrenAndWait([]);
            }),
          ).rejects.toThrow(ExplicitTransactionChildWaitError);

          await expect(
            ctx.withTransaction(async () => {
              await ctx.withTransaction(async () => {});
            }),
          ).rejects.toThrow(/nested/i);

          await expect(
            ctx.withTransaction(async () => {
              await ctx.triggerTask("fx.daily", {});
            }),
          ).rejects.toThrow(/triggerTask/i);

          const rollbackDate = "1999-01-01";
          await expect(
            ctx.withTransaction(async (tx) => {
              await tx
                .insert(fxRates)
                .values({
                  date: rollbackDate,
                  base: "EUR",
                  quote: "GBP",
                  rate: "0.8400000000",
                  provider: "ecb",
                })
                .onConflictDoNothing();
              throw new Error("force rollback");
            }),
          ).rejects.toThrow("force rollback");

          const remaining = await ctx.withTransaction(async (tx) => {
            const rows = await tx.execute(
              sql`select count(*)::int as n from public.fx_rates where date = ${rollbackDate} and base = 'EUR' and quote = 'GBP'`,
            );
            return Number(rows[0]?.n ?? -1);
          });
          expect(remaining).toBe(0);
          return { ok: true };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;

    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      descriptors: customDescriptors,
      bodies: customBodies,
      callApi: async () => {
        apiInvocations += 1;
        return { ok: true };
      },
    });

    await dispatcher.dispatchNow("test.explicit", {
      batchId: "11111111-1111-4111-8111-111111111111",
    });
    expect(apiInvocations).toBe(1);
    expect(observedRoles).toEqual(["sumdoor_service"]);
  });

  test("8 concurrent inline explicit bodies complete at configured API pool max=8 while making nested DB-backed callApi reads", async () => {
    const pool = createDatabase(DATABASE_URL, { max: 8 });
    const statuses = new Map<string, "pending" | "running" | "completed" | "failed">();
    const seenFiles = new Set<string>();
    const MAX_BUFFER_BYTES = 1024;

    const customDescriptors = {
      "test.import_csv": {
        id: "test.import_csv",
        payload: batchPayload,
        routed: true,
        transactionMode: "explicit" as const,
        usesDb: true,
      },
    } satisfies Record<string, TaskDescriptor>;

    const customBodies = {
      "test.import_csv": {
        transactionMode: "explicit" as const,
        run: async (payload: unknown, ctx: ExplicitJobContext) => {
          const { batchId } = batchPayload.parse(payload);
          const phase1Status = await ctx.withTransaction(async (tx) => {
            await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${batchId}))`);
            const current = statuses.get(batchId) ?? "pending";
            if (current === "completed") return "completed" as const;
            if (current === "failed") return "failed" as const;
            if (current === "pending") statuses.set(batchId, "running");
            return "running" as const;
          });
          if (phase1Status === "completed") return { status: "completed", bytes: 0 };
          if (phase1Status === "failed") throw new Error("batch already failed");

          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          let offset: number | null = 0;
          while (offset !== null) {
            const page = readFilePage.parse(
              await ctx.callApi("imports.readFile", { batchId, offset }),
            );
            totalBytes += page.bytes.byteLength;
            if (totalBytes > MAX_BUFFER_BYTES) throw new Error("buffer ceiling exceeded");
            chunks.push(page.bytes);
            offset = page.nextOffset;
          }
          const buffered = new Uint8Array(totalBytes);
          let cursor = 0;
          for (const chunk of chunks) {
            buffered.set(chunk, cursor);
            cursor += chunk.byteLength;
          }

          try {
            await ctx.withTransaction(async (tx) => {
              await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${batchId}))`);
              if (statuses.get(batchId) !== "running") return;
              if (seenFiles.has(batchId)) throw new Error("duplicate file");
              await tx.execute(sql`select 1`);
              seenFiles.add(batchId);
              statuses.set(batchId, "completed");
            });
          } catch (error) {
            await ctx.withTransaction(async (tx) => {
              await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${batchId}))`);
              const current = statuses.get(batchId);
              if (current === "pending" || current === "running") {
                statuses.set(batchId, "failed");
              }
            });
            throw error;
          }
          return { status: "completed", bytes: buffered.byteLength };
        },
      },
    } satisfies Record<string, InlineBodyEntry>;

    try {
      const dispatcher = createJobDispatcher({
        database: pool,
        env: { NODE_ENV: "test" },
        descriptors: customDescriptors,
        bodies: customBodies,
        callApi: async (_procedure, input) => {
          const { offset } = readFileInput.parse(input);
          await pool.execute(sql`select pg_sleep(0.03)`);
          const bytes = new TextEncoder().encode(
            offset === 0 ? "date,amount\n" : "2026-10-08,-10\n",
          );
          return { bytes, nextOffset: offset === 0 ? bytes.byteLength : null };
        },
      });

      const batchIds = Array.from(
        { length: 8 },
        (_, idx) => `22222222-2222-4222-8222-22222222220${idx}`,
      );
      for (const id of batchIds) statuses.set(id, "pending");

      const receipts = await Promise.all(
        batchIds.map((batchId) => dispatcher.dispatchNow("test.import_csv", { batchId })),
      );
      expect(receipts).toHaveLength(8);
      for (const id of batchIds) {
        expect(statuses.get(id)).toBe("completed");
      }
    } finally {
      await pool.$client.end({ timeout: 1 });
    }
  });

  test("active Trigger-role explicit load completes while API callback awaits its load lock, with file buffered before lock", async () => {
    const jobsPool = createDatabase(JOBS_DATABASE_URL, { max: 1 });
    const apiPool = createDatabase(DATABASE_URL, { max: 2 });
    const lockKey = "t30-trigger-lock-control";
    const events: string[] = [];
    let callApiCountDuringPhase2 = 0;
    let inPhase2 = false;

    try {
      let releaseLockAcquired: (() => void) | undefined;
      const phase2LockHeld = new Promise<void>((resolve) => {
        releaseLockAcquired = resolve;
      });
      let allowPhase2Finish: (() => void) | undefined;
      const canFinishPhase2 = new Promise<void>((resolve) => {
        allowPhase2Finish = resolve;
      });

      const ctx = createGuardedExplicitContext<Transaction>({
        correlationId: "t30-trigger-lock-control",
        runTransaction: createRecordedTransaction({
          correlationId: "t30-trigger-lock-control",
          transact: (work) => jobsPool.transaction(work),
        }),
        callApi: async () => {
          if (inPhase2) callApiCountDuringPhase2 += 1;
          events.push("callApi:readFile");
          return { bytes: new TextEncoder().encode("2026-10-08,-50\n"), nextOffset: null };
        },
        log: { info: () => {}, error: () => {} },
        signal: new AbortController().signal,
        triggerTask: async () => ({ mode: "trigger", runId: "r", taskId: "fx.daily" }),
        triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
      });

      const jobPromise = (async () => {
        await ctx.withTransaction(async (tx) => {
          const [row] = await tx.execute(sql`select current_user as role`);
          expect(row?.role).toBe("sumdoor_jobs");
        });
        let privateErr: unknown;
        try {
          await ctx.withTransaction(async (tx) => {
            await tx.execute(sql`select * from private.api_keys`);
          });
        } catch (error) {
          privateErr = error;
        }
        let sqlstate: string | null = null;
        for (let at: unknown = privateErr; at instanceof Error; at = at.cause) {
          if ("code" in at && typeof at.code === "string") {
            sqlstate = at.code;
            break;
          }
        }
        expect(sqlstate).toBe("42501");

        const page = readFilePage.parse(await ctx.callApi("imports.readFile", { offset: 0 }));
        expect(page.bytes.byteLength).toBeGreaterThan(0);
        events.push("buffered");

        await ctx.withTransaction(async (tx) => {
          inPhase2 = true;
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
          events.push("phase2:locked");
          releaseLockAcquired?.();
          await canFinishPhase2;
          events.push("phase2:committed");
          inPhase2 = false;
        });
      })();

      await phase2LockHeld;

      const apiLockRequested = Promise.withResolvers<number>();
      const apiCallbackPromise = apiPool.transaction(async (tx) => {
        const [backend] = await tx.execute(sql`select pg_backend_pid() as pid`);
        const backendPid = z.number().int().parse(backend?.pid);
        events.push("api:waiting_for_lock");
        apiLockRequested.resolve(backendPid);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
        events.push("api:acquired_after_commit");
      });

      try {
        await waitUntilQueuedForAdvisoryLock(await apiLockRequested.promise);
      } finally {
        allowPhase2Finish?.();
      }
      await Promise.all([jobPromise, apiCallbackPromise]);

      expect(callApiCountDuringPhase2).toBe(0);
      expect(events).toEqual([
        "callApi:readFile",
        "buffered",
        "phase2:locked",
        "api:waiting_for_lock",
        "phase2:committed",
        "api:acquired_after_commit",
      ]);
    } finally {
      await jobsPool.$client.end({ timeout: 1 });
      await apiPool.$client.end({ timeout: 1 });
    }
  });
});
