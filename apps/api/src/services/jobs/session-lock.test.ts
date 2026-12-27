import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import { DATABASE_URL, loginAs } from "../../__tests__/harness";
import { createInlineExplicitContext, jobSessionLock, type LockedDb } from "./context";

let owner: Database;
let api: Database;

beforeAll(() => {
  owner = createDatabase(loginAs("postgres", "postgres"), { max: 1 });
  api = createDatabase(DATABASE_URL, { max: 1 });
});

afterAll(async () => {
  await Promise.all([owner.$client.end({ timeout: 0 }), api.$client.end({ timeout: 0 })]);
});

async function backend(db: LockedDb) {
  const [row] = await db.execute(sql`select pg_backend_pid() as pid`);
  if (typeof row?.pid !== "number") throw new Error("Missing job PID");
  return row.pid;
}

async function terminate(pid: number) {
  const [row] = await owner.execute(sql`select pg_terminate_backend(${pid}, 1000) as terminated`);
  expect(row?.terminated).toBe(true);
}

async function expectHealthyPool() {
  const [row] = await api.execute(sql`select current_user as role`);
  expect(row?.role).toBe("sumdoor_api");
}

describe("job lock session", () => {
  test("a disconnect between commits rejects the next transaction and leaves the pool usable", async () => {
    const run = inline(api).withSessionLock(crypto.randomUUID(), async (transact) => {
      await terminate(await transact(backend));
      await transact(backend);
    });
    await expect(run).rejects.toMatchObject({ name: "JobSessionLockLostError" });
    await expectHealthyPool();
  });

  test("a disconnect during a query preserves the step failure across rollback and release", async () => {
    const primary = new Error("step interrupted");
    const run = inline(api).withSessionLock(crypto.randomUUID(), (transact) =>
      transact(async (db) => {
        const pid = await backend(db);
        const query = db.execute(sql`select pg_sleep(3)`).then(
          () => false,
          () => true,
        );
        const deadline = Date.now() + 1500;
        for (;;) {
          const [row] = await owner.execute(
            sql`select wait_event from pg_stat_activity where pid = ${pid}`,
          );
          if (row?.wait_event === "PgSleep") break;
          if (Date.now() >= deadline) throw new Error("Job query never started");
          await Bun.sleep(5);
        }
        await terminate(pid);
        expect(await query).toBe(true);
        throw primary;
      }),
    );
    await expect(run).rejects.toBe(primary);
    await expectHealthyPool();
  });

  test("a lost lock cannot commit a sibling authenticated transaction on a one-slot pool", async () => {
    const run = inline(api).withSessionLock(crypto.randomUUID(), async (transact) => {
      const pid = await transact(backend);
      const disconnected = Promise.withResolvers<void>();
      const sibling = api.transaction(async (tx) => {
        await tx.execute(sql`set local role authenticated`);
        const state = () => tx.execute(sql`select current_user as role, txid_current() as xid`);
        const [before] = await state();
        await disconnected.promise;
        const result = await transact(backend).catch((error: unknown) => error);
        const [after] = await state();
        expect(after).toEqual(before);
        expect(result).toMatchObject({ name: "JobSessionLockLostError" });
      });
      await terminate(pid);
      disconnected.resolve();
      await sibling;
    });
    await expect(run).rejects.toMatchObject({ name: "JobSessionLockLostError" });
    await expectHealthyPool();
  });

  test("a step failure survives an unsuccessful unlock", async () => {
    const primary = new Error("work interrupted");
    const run = inline(api).withSessionLock(crypto.randomUUID(), async (transact) => {
      await transact((db) => db.execute(sql`select pg_advisory_unlock_all()`));
      throw primary;
    });
    await expect(run).rejects.toBe(primary);
    await expectHealthyPool();
  });

  test("the job namespace is exclusive and an unexpected unlock is reported", async () => {
    const key = crypto.randomUUID();
    const run = inline(api).withSessionLock(key, async (transact) => {
      const [row] = await owner.execute(sql`select
        pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as bare,
        pg_try_advisory_xact_lock(hashtextextended(${`job:${key}`}, 0)) as job`);
      expect(row).toEqual({ bare: true, job: false });
      await transact((db) => db.execute(sql`select pg_advisory_unlock_all()`));
    });
    await expect(run).rejects.toMatchObject({ name: "JobSessionLockLostError" });
    await expectHealthyPool();
  });
});

function inline(database: Database, signal = new AbortController().signal) {
  return createInlineExplicitContext({
    database,
    correlationId: crypto.randomUUID(),
    signal,
    log: { info: () => {}, error: () => {} },
    callApi: async () => null,
    triggerTask: async (taskId) => ({ taskId, mode: "inline", runId: "unused" }),
    triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
  });
}

describe("waiting for a job lock", () => {
  test("an aborted Trigger waiter stops before the other database session releases its lock", async () => {
    const jobs = createDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"), { max: 1 });
    const controller = new AbortController();
    const reason = new Error("Trigger run cancelled");
    const key = crypto.randomUUID();
    let result: Promise<unknown> | undefined;
    try {
      await owner.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`job:${key}`}, 0))`);
        result = jobSessionLock(
          jobs,
          "sumdoor_jobs",
          controller.signal,
        )(key, async () => "entered").catch((error: unknown) => error);
        await Bun.sleep(100);
        controller.abort(reason);
        expect(await Promise.race([result, Bun.sleep(500).then(() => "still waiting")])).toBe(
          reason,
        );
      });
    } finally {
      await result;
      await jobs.$client.end({ timeout: 0 });
    }
  });

  test("ten inline callers share one waiter, respect cancellation and survive the statement timeout in FIFO order", async () => {
    const url = new URL(DATABASE_URL);
    const app = crypto.randomUUID();
    url.searchParams.set("application_name", app);
    url.searchParams.set("statement_timeout", "250");
    const database = createDatabase(url.toString(), { max: 1 });
    const key = crypto.randomUUID();
    const controllers = Array.from({ length: 10 }, () => new AbortController());
    const order: number[] = [];
    const runs: Promise<unknown>[] = [];
    const reason = new Error("queued run cancelled");
    try {
      const observation = await owner.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`job:${key}`}, 0))`);
        for (const [index, controller] of controllers.entries()) {
          const ctx = inline(database, controller.signal);
          runs.push(
            ctx
              .withSessionLock(key, async () => {
                order.push(index);
              })
              .catch((error: unknown) => error),
          );
        }
        const normal = await Promise.race([
          backend(database),
          Bun.sleep(500).then(() => "starved"),
        ]);
        expect(normal).toBeNumber();
        await Bun.sleep(120);
        const [row] = await tx.execute(sql`select count(*)::int as connections from pg_stat_activity
          where application_name = ${app} and pid <> ${normal}::int`);
        controllers[3]?.abort(reason);
        await Bun.sleep(300);
        expect(order).toEqual([]);
        return {
          connections: row?.connections,
          normal,
          cancelled: await Promise.race([runs[3], Bun.sleep(100).then(() => "still queued")]),
        };
      });
      const results = await Promise.all(runs);
      expect({ ...observation, results, order }).toEqual({
        connections: 1,
        normal: expect.any(Number),
        cancelled: reason,
        results: controllers.map((_, index) => (index === 3 ? reason : undefined)),
        order: [0, 1, 2, 4, 5, 6, 7, 8, 9],
      });
    } finally {
      await Promise.all(runs);
      await database.$client.end({ timeout: 0 });
    }
  });
});

describe("explicit context inside a session lock", () => {
  test.each([
    "withTransaction",
    "withSessionLock",
    "triggerTask",
    "triggerChildrenAndWait",
  ] as const)("rejects ctx.%s before it starts any other work", async (method) => {
    const ctx = inline(api);
    await ctx.withSessionLock(crypto.randomUUID(), async (transact) => {
      const attempts = {
        withTransaction: () => ctx.withTransaction(backend),
        withSessionLock: () => ctx.withSessionLock(crypto.randomUUID(), async () => "nested"),
        triggerTask: () => ctx.triggerTask("fx.daily", {}),
        triggerChildrenAndWait: () => ctx.triggerChildrenAndWait([]),
      };
      await expect(attempts[method]()).rejects.toMatchObject({ name: "ExplicitSessionLockError" });
      expect(await transact(backend)).toBeNumber();
    });
    expect(await ctx.withTransaction(backend)).toBeNumber();
  });

  test("a concurrent sibling transaction cannot enter the first transaction", async () => {
    const ctx = inline(api);
    await ctx.withSessionLock(crypto.randomUUID(), async (transact) => {
      const release = Promise.withResolvers<void>();
      const first = transact(async (db) => {
        const pid = await backend(db);
        await release.promise;
        return pid;
      });
      let entered = false;
      const both = Promise.all([
        first,
        transact(async (db) => {
          entered = true;
          return backend(db);
        }),
      ]);
      try {
        const result = await Promise.race([
          both.catch((error: unknown) => error),
          Bun.sleep(300).then(() => "no rejection"),
        ]);
        expect({ result, entered }).toMatchObject({
          result: { name: "ExplicitTransactionNestedError" },
          entered: false,
        });
      } finally {
        release.resolve();
        await Promise.allSettled([first, both]);
      }
      expect(await transact(backend)).toBe(await first);
    });
  });
});
