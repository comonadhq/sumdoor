import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";

import { baseCurrencyRuns } from "../schema";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import {
  completeBaseCurrencyRun,
  failBaseCurrencyRun,
  failStaleBaseCurrencyRun,
  findBaseCurrencyRun,
  hasOpenBaseCurrencyRun,
  insertOpenBaseCurrencyRun,
  insertRefusedBaseCurrencyRun,
  latestBaseCurrencyRun,
  lockOpenBaseCurrencyRun,
  recordBaseCurrencyRunProgress,
  STALE_RUN_MINUTES,
} from "./base_currency_runs";
import type { Db } from "./db";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

async function asService(work: (tx: Db, spaceId: string) => Promise<void>): Promise<void> {
  await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
    work(tx, personas.owner.spaceId),
  );
}

async function openRun(tx: Db, spaceId: string, rowsTotal = 5): Promise<string> {
  const id = crypto.randomUUID();
  await insertOpenBaseCurrencyRun(tx, { id, spaceId, from: "GBP", to: "EUR", rowsTotal });
  return id;
}

async function lastProgressed(tx: Db, id: string, minutesAgo: number): Promise<void> {
  const at = sql`now() - make_interval(mins => ${minutesAgo})`;
  await tx
    .update(baseCurrencyRuns)
    .set({ startedAt: at, progressedAt: at })
    .where(eq(baseCurrencyRuns.id, id));
}

async function stored(tx: Db, id: string) {
  const [row] = await tx
    .select({
      status: baseCurrencyRuns.status,
      rowsTotal: baseCurrencyRuns.rowsTotal,
      rowsRecomputed: baseCurrencyRuns.rowsRecomputed,
      ended: sql<boolean>`${baseCurrencyRuns.finishedAt} is not null`,
    })
    .from(baseCurrencyRuns)
    .where(eq(baseCurrencyRuns.id, id));
  return row;
}

describe("packages/db/src/queries/base_currency_runs.ts", () => {
  test("a run opens, counts its progress up to its total, and completes with its final count", async () => {
    await asService(async (tx, spaceId) => {
      expect(await hasOpenBaseCurrencyRun(tx, spaceId)).toBe(false);
      const id = await openRun(tx, spaceId);
      expect(await hasOpenBaseCurrencyRun(tx, spaceId)).toBe(true);
      expect(await findBaseCurrencyRun(tx, id)).toEqual({ spaceId, status: "running" });
      expect(await lockOpenBaseCurrencyRun(tx, id, "key share")).toEqual({ spaceId, to: "EUR" });
      await recordBaseCurrencyRunProgress(tx, id, 3);
      expect(await stored(tx, id)).toMatchObject({ rowsRecomputed: 3, status: "running" });
      await recordBaseCurrencyRunProgress(tx, id, 3);
      expect(await stored(tx, id)).toMatchObject({ rowsRecomputed: 5, status: "running" });
      await completeBaseCurrencyRun(tx, id, 7);
      const completed = {
        status: "completed",
        rowsTotal: 5,
        rowsRecomputed: 7,
        ended: true,
      } as const;
      expect(await stored(tx, id)).toEqual(completed);

      await recordBaseCurrencyRunProgress(tx, id, 1);
      expect(await failBaseCurrencyRun(tx, id)).toBe(false);
      expect(await lockOpenBaseCurrencyRun(tx, id, "update")).toBeNull();
      expect(await stored(tx, id)).toEqual(completed);
    });
  });

  test("a run that must not start is failed, with its end at its start and both counts 0", async () => {
    await asService(async (tx, spaceId) => {
      const id = crypto.randomUUID();
      await insertRefusedBaseCurrencyRun(tx, { id, spaceId, from: "GBP", to: "EUR" });
      expect(await stored(tx, id)).toEqual({
        status: "failed",
        rowsTotal: 0,
        rowsRecomputed: 0,
        ended: true,
      });
      const [times] = await tx
        .select({
          same: sql<boolean>`${baseCurrencyRuns.finishedAt} = ${baseCurrencyRuns.startedAt}`,
        })
        .from(baseCurrencyRuns)
        .where(eq(baseCurrencyRuns.id, id));
      expect(times?.same).toBe(true);
    });
  });

  test("only an open run past the stale age reads as failed and ends as failed", async () => {
    await asService(async (tx, spaceId) => {
      const id = await openRun(tx, spaceId);
      await lastProgressed(tx, id, STALE_RUN_MINUTES - 1);
      await failStaleBaseCurrencyRun(tx, spaceId);
      expect(await latestBaseCurrencyRun(tx, spaceId)).toMatchObject({ id, status: "running" });

      await lastProgressed(tx, id, STALE_RUN_MINUTES + 1);
      expect(await latestBaseCurrencyRun(tx, spaceId)).toMatchObject({ id, status: "failed" });
      expect((await stored(tx, id))?.status).toBe("running");
      await failStaleBaseCurrencyRun(tx, personas.other.spaceId);
      expect((await stored(tx, id))?.status).toBe("running");
      await failStaleBaseCurrencyRun(tx, spaceId);
      expect(await stored(tx, id)).toMatchObject({ status: "failed", ended: true });
    });
  });

  test("progress moves the time of the last progress of an open run to now", async () => {
    await asService(async (tx, spaceId) => {
      const id = await openRun(tx, spaceId);
      const minutesSinceProgress = async () => {
        const [row] = await tx
          .select({
            minutes: sql<number>`(extract(epoch from now() - ${baseCurrencyRuns.progressedAt}) / 60)::int`,
          })
          .from(baseCurrencyRuns)
          .where(eq(baseCurrencyRuns.id, id));
        return row?.minutes;
      };
      await lastProgressed(tx, id, 5);
      expect(await minutesSinceProgress()).toBe(5);
      await recordBaseCurrencyRunProgress(tx, id, 1);
      expect(await minutesSinceProgress()).toBe(0);
    });
  });

  test("no lock and no progress reopens a run past the stale age", async () => {
    await asService(async (tx, spaceId) => {
      const id = await openRun(tx, spaceId);
      await lastProgressed(tx, id, STALE_RUN_MINUTES + 1);
      await recordBaseCurrencyRunProgress(tx, id, 1);
      expect(await latestBaseCurrencyRun(tx, spaceId)).toMatchObject({ id, status: "failed" });
      expect(await stored(tx, id)).toMatchObject({ status: "running", rowsRecomputed: 0 });
      expect(await lockOpenBaseCurrencyRun(tx, id, "key share")).toBeNull();
      expect(await lockOpenBaseCurrencyRun(tx, id, "update")).toBeNull();
      expect(await failBaseCurrencyRun(tx, id)).toBe(true);
    });
  });

  test("the latest run is the open one, else the one that started last", async () => {
    await asService(async (tx, spaceId) => {
      expect(await latestBaseCurrencyRun(tx, spaceId)).toBeNull();
      const open = await openRun(tx, spaceId);
      await lastProgressed(tx, open, 2);
      const refused = crypto.randomUUID();
      await insertRefusedBaseCurrencyRun(tx, { id: refused, spaceId, from: "GBP", to: "USD" });
      expect(await latestBaseCurrencyRun(tx, spaceId)).toMatchObject({ id: open, to: "EUR" });
      await completeBaseCurrencyRun(tx, open, 5);
      expect(await latestBaseCurrencyRun(tx, spaceId)).toMatchObject({ id: refused, to: "USD" });
    });
  });

  test("space_isolation_base_currency_runs: a User reads the run of their Space and none of another", async () => {
    await asService(async (tx, spaceId) => {
      const id = await openRun(tx, spaceId);
      const readAs = (userId: string) =>
        inRole(tx, { role: "authenticated", userId }, async (db) => [
          (await latestBaseCurrencyRun(db, spaceId))?.id,
          await hasOpenBaseCurrencyRun(db, spaceId),
        ]);
      expect(await readAs(personas.owner.userId)).toEqual([id, true]);
      expect(await readAs(personas.other.userId)).toEqual([undefined, false]);
    });
  });
});
