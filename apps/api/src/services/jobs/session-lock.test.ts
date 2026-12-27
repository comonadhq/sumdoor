import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import { DATABASE_URL, loginAs } from "../../__tests__/harness";
import { jobSessionLock, type LockedDb } from "./context";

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
    const run = jobSessionLock(api, "sumdoor_service")(crypto.randomUUID(), async (transact) => {
      await terminate(await transact(backend));
      await transact(backend);
    });
    await expect(run).rejects.toMatchObject({ name: "JobSessionLockLostError" });
    await expectHealthyPool();
  });

  test("a disconnect during a query preserves the step failure across rollback and release", async () => {
    const primary = new Error("step interrupted");
    const run = jobSessionLock(api, "sumdoor_service")(crypto.randomUUID(), (transact) =>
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
    const run = jobSessionLock(api, "sumdoor_service")(crypto.randomUUID(), async (transact) => {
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
    const run = jobSessionLock(api, "sumdoor_service")(crypto.randomUUID(), async (transact) => {
      await transact((db) => db.execute(sql`select pg_advisory_unlock_all()`));
      throw primary;
    });
    await expect(run).rejects.toBe(primary);
    await expectHealthyPool();
  });

  test("the job namespace is exclusive and an unexpected unlock is reported", async () => {
    const key = crypto.randomUUID();
    const run = jobSessionLock(api, "sumdoor_service")(key, async (transact) => {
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
