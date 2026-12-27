import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database, transactions } from "@sumdoor/db";
import {
  lockOpenBaseCurrencyRun,
  recordBaseCurrencyRunProgress,
} from "@sumdoor/db/queries/base_currency_runs";
import type { Db } from "@sumdoor/db/queries/db";
import { updateTransactions, updateTransactionSnapshot } from "@sumdoor/db/queries/transactions";
import { eq, sql } from "drizzle-orm";

import { DATABASE_URL } from "../../../__tests__/harness";
import type { Transaction } from "../../../trpc/context";
import { createJobDispatcher } from "../../jobs/dispatch";
import { holdBaseCurrency, resnapshotTransactions, snapshotBase } from "../fx";
import { endUnfinishedRun, run as runRecompute } from "../jobs/recompute-base";
import { run as runRetrySpace } from "../jobs/retry-snapshots-space";
import { openRecomputeStores, type RecomputeStores, type Transact } from "./recompute-commits";
import {
  atParity,
  baseCurrencyOf,
  type ChildBody,
  insertInBase,
  type MintedAccount,
  storedRun,
  switchOf,
} from "./recompute-fixture";
import { insertRow, storedSnapshot } from "./snapshot-fixture";

const GBP_TO_EUR = { from: "GBP", to: "EUR" } as const;

// Source: https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip, seeded by seed/lanes/c.sql.
const EUR_1000_ON_30 = {
  baseAmountMinor: -1199,
  baseCurrency: "EUR",
  fxRate: "1.1993283761",
  fxRateDate: "2026-10-30",
};
const EUR_2000_ON_29 = {
  baseAmountMinor: -2393,
  baseCurrency: "EUR",
  fxRate: "1.1964871138",
  fxRateDate: "2026-10-29",
};

let stores: RecomputeStores;
let owner: Database;
let jobs: Database;
let api: Database;
let jobContext: RecomputeStores["jobContext"];
let withCommittedSpace: RecomputeStores["withCommittedSpace"];

beforeAll(() => {
  stores = openRecomputeStores(5);
  ({ owner, jobs, jobContext, withCommittedSpace } = stores);
  api = createDatabase(DATABASE_URL);
});

afterAll(async () => {
  await stores.close();
  await api.$client.end({ timeout: 1 });
});

async function backendOf(db: Db): Promise<number> {
  const [row] = await db.execute(sql`select pg_backend_pid() as pid`);
  return Number(row?.pid);
}

async function untilWaitsFor(holder: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const [row] = await owner.execute(sql`select exists (
      select 1 from pg_stat_activity where ${holder}::int = any(pg_blocking_pids(pid))) as found`);
    if (row?.found === true) return;
    await Bun.sleep(5);
  }
  throw new Error(`no transaction waited for the lock of backend ${holder}`);
}

function pausedBeforeWrite(db: Transaction, pause: () => Promise<void>): Transaction {
  return new Proxy(db, {
    get: (target, key) => {
      if (key === "transaction") {
        return async (...args: Parameters<Transaction["transaction"]>) => {
          await pause();
          return target.transaction(...args);
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function changeAndResnapshot(tx: Transaction, spaceId: string, id: string): Promise<void> {
  await holdBaseCurrency(tx, spaceId);
  await updateTransactions(tx, spaceId, {
    ids: [id],
    actor: "system",
    fingerprint: null,
    patch: { amountMinor: -2000, bookedDate: "2026-10-29" },
  });
  await resnapshotTransactions(tx, spaceId, [id]);
}

async function activityTypes(spaceId: string) {
  const rows = await owner.execute(sql`select type, band, priority, actor_kind, door, payload
    from public.activities where space_id = ${spaceId} order by created_at`);
  return [...rows];
}

async function amountOf(id: string) {
  const [row] = await owner
    .select({ amountMinor: transactions.amountMinor, effectiveDate: transactions.effectiveDate })
    .from(transactions)
    .where(eq(transactions.id, id));
  return row;
}

describe("[control:B12-S3-ROW-LOCK] a writer changes the amount and the date between the read and the write of a child", () => {
  const changed = { amountMinor: -2000, effectiveDate: "2026-10-29" };

  test("the child keeps its row lock, so the writer waits and the last transaction converts the new values", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const id = await insertInBase(owner, space);
      let writer: Promise<void> = Promise.resolve();
      const ctx = jobContext("run_row_lock", {
        child: {
          transact: (work) =>
            jobs.transaction(async (db) => {
              const child = await backendOf(db);
              const pause = async () => {
                writer = owner.transaction((tx) => changeAndResnapshot(tx, space.spaceId, id));
                await untilWaitsFor(child);
              };
              return work(pausedBeforeWrite(db, pause));
            }),
        },
      });
      await runRecompute(switchOf(space.spaceId, GBP_TO_EUR), ctx);
      await writer;
      expect(await amountOf(id)).toEqual(changed);
      expect(await storedSnapshot(owner, id)).toEqual(EUR_2000_ON_29);
    });
  });

  test("a planted child that reads with no lock leaves the snapshot of the earlier amount and date", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const id = await insertInBase(owner, space);
      const unlockedChild: ChildBody = async ({ runId, accountId }, ctx) => {
        await ctx.withTransaction(async (db) => {
          await lockOpenBaseCurrencyRun(db, runId, "key share");
          await db.select().from(transactions).where(eq(transactions.id, id));
          await owner.transaction((tx) => changeAndResnapshot(tx, space.spaceId, id));
          await updateTransactionSnapshot(db, space.spaceId, id, EUR_1000_ON_30);
        });
        return { runId, accountId, recomputed: 1 };
      };
      const ctx = jobContext("run_no_row_lock", { child: { body: unlockedChild } });
      await runRecompute(switchOf(space.spaceId, GBP_TO_EUR), ctx);
      expect(await amountOf(id)).toEqual(changed);
      expect(await storedSnapshot(owner, id)).toEqual(EUR_1000_ON_30);
    });
  });
});

describe("[control:B12-S3-SPACE-LOCK] a writer that commits beside the last transaction", () => {
  function pausedBeforeSwitchCommits(
    spaceId: string,
    pause: (holder: number) => Promise<void>,
  ): Transact {
    let paused = false;
    return (work) =>
      jobs.transaction(async (db) => {
        const result = await work(db);
        if (!paused && (await baseCurrencyOf(db, spaceId)) === "EUR") {
          paused = true;
          await pause(await backendOf(db));
        }
        return result;
      });
  }

  const inGbp = atParity("GBP", -1000, "2026-10-30");
  const newRow = {
    amountMinor: -1000,
    currency: "GBP",
    bookedDate: "2026-10-30",
    authorizedDate: null,
  };

  test("a writer that starts before it and commits after it waits for it, and its row takes the new currency", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const { spaceId } = space;
      let writer: Promise<string> = Promise.resolve("");
      const ctx = jobContext("run_last_transaction", {
        transact: pausedBeforeSwitchCommits(spaceId, async (holder) => {
          writer = owner.transaction(async (tx) =>
            insertRow(tx, { ...space, ...(await snapshotBase(tx, spaceId, newRow)) }),
          );
          await untilWaitsFor(holder);
        }),
      });
      await runRecompute(switchOf(spaceId, GBP_TO_EUR), ctx);
      expect(await storedSnapshot(owner, await writer)).toEqual(EUR_1000_ON_30);
      expect(await baseCurrencyOf(owner, spaceId)).toBe("EUR");
    });
  });

  test("a planted writer that reads the Base currency with no lock leaves its row in the earlier currency", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const { spaceId } = space;
      const switchHasEnded = Promise.withResolvers<void>();
      const writerHasRead = Promise.withResolvers<void>();
      let writer: Promise<string> = Promise.resolve("");
      const ctx = jobContext("run_no_space_lock", {
        transact: pausedBeforeSwitchCommits(spaceId, async () => {
          writer = owner.transaction(async (tx) => {
            const read = await baseCurrencyOf(tx, spaceId);
            writerHasRead.resolve();
            await switchHasEnded.promise;
            return insertRow(tx, { ...space, ...(read === "GBP" ? inGbp : {}) });
          });
          await writerHasRead.promise;
        }),
      });
      await runRecompute(switchOf(spaceId, GBP_TO_EUR), ctx);
      switchHasEnded.resolve();
      expect(await storedSnapshot(owner, await writer)).toEqual(inGbp);
      expect(await baseCurrencyOf(owner, spaceId)).toBe("EUR");
    });
  });

  test("a writer that holds the earlier currency first makes it wait, and its row is converted", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const { spaceId } = space;
      const childrenHaveEnded = Promise.withResolvers<void>();
      const writerHolds = Promise.withResolvers<void>();
      let id = "";
      const writer = owner.transaction(async (tx) => {
        await childrenHaveEnded.promise;
        const snapshot = await snapshotBase(tx, spaceId, newRow);
        expect(snapshot).toEqual(inGbp);
        id = await insertRow(tx, { ...space, ...snapshot });
        writerHolds.resolve();
        await untilWaitsFor(await backendOf(tx));
      });
      let transactionsDone = 0;
      const ctx = jobContext("run_waits", {
        transact: async (work) => {
          if (transactionsDone === 1) {
            childrenHaveEnded.resolve();
            await writerHolds.promise;
          }
          transactionsDone += 1;
          return jobs.transaction(work);
        },
      });
      expect(await runRecompute(switchOf(spaceId, GBP_TO_EUR), ctx)).toMatchObject({
        rowsRecomputed: 1,
      });
      await writer;
      expect(await storedSnapshot(owner, id)).toEqual(EUR_1000_ON_30);
    });
  });
});

describe("[control:B12-S3-RUN-LOCK] an open chunk holds its run", () => {
  async function whileChunkIsOpen(
    work: (run: { spaceId: string; runId: string }, holder: number) => Promise<void>,
  ) {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      await insertInBase(owner, space);
      const payload = switchOf(space.spaceId, GBP_TO_EUR);
      let paused = false;
      const ctx = jobContext("run_open_chunk", {
        child: {
          transact: (transactionWork) =>
            jobs.transaction(async (db) => {
              const result = await transactionWork(db);
              if (!paused) {
                paused = true;
                await work(payload, await backendOf(db));
              }
              return result;
            }),
        },
      });
      await runRecompute(payload, ctx).catch(() => null);
    });
  }

  test("the end of a failed run waits for the chunk, so no chunk commits after the end", async () => {
    let end: Promise<void> = Promise.resolve();
    await whileChunkIsOpen(async (run, holder) => {
      end = endUnfinishedRun(run, jobContext("run_hook"));
      await untilWaitsFor(holder);
    });
    await end;
  });

  test("the progress of another child does not wait for the chunk", async () => {
    let recorded = 0;
    await whileChunkIsOpen(async ({ runId }) => {
      await jobs.transaction(async (db) => {
        await db.execute(sql`set local lock_timeout = '2s'`);
        await recordBaseCurrencyRunProgress(db, runId, 1);
      });
      recorded = (await storedRun(owner, runId))?.rowsRecomputed ?? 0;
    });
    expect(recorded).toBe(1);
  });
});

describe("[control:B12-S3-RETRY-BESIDE] a retry of blocked rows and a recompute on the same rows", () => {
  const blockedRows = async (space: MintedAccount) => [
    await insertRow(owner, space),
    await insertRow(owner, { ...space, bookedDate: "2026-10-29" }),
  ];
  const inEuroAccount = [
    atParity("EUR", -1000, "2026-10-30"),
    atParity("EUR", -1000, "2026-10-29"),
  ];

  test("a child that holds the rows makes the retry wait, and both end with the new snapshots", async () => {
    await withCommittedSpace("GBP", "EUR", async (space) => {
      const ids = await blockedRows(space);
      let retry: Promise<unknown> = Promise.resolve();
      let paused = false;
      const ctx = jobContext("run_child_first", {
        child: {
          transact: (work) =>
            jobs.transaction(async (db) => {
              const result = await work(db);
              if (!paused) {
                paused = true;
                retry = runRetrySpace({ spaceId: space.spaceId }, jobContext("run_retry"));
                await untilWaitsFor(await backendOf(db));
              }
              return result;
            }),
        },
      });
      expect((await runRecompute(switchOf(space.spaceId, GBP_TO_EUR), ctx)).outcome).toBe(
        "completed",
      );
      expect(await retry).toEqual({ spaceId: space.spaceId, filled: 0 });
      expect([
        await storedSnapshot(owner, ids[0] ?? ""),
        await storedSnapshot(owner, ids[1] ?? ""),
      ]).toEqual(inEuroAccount);
    });
  });

  test("a retry that holds the rows makes the recompute wait, and the recompute converts what it filled", async () => {
    await withCommittedSpace("GBP", "EUR", async (space) => {
      const ids = await blockedRows(space);
      let recompute: Promise<unknown> = Promise.resolve();
      let transactionsDone = 0;
      const retryContext = jobContext("run_retry", {
        transact: (work) =>
          jobs.transaction(async (db) => {
            const result = await work(db);
            transactionsDone += 1;
            if (transactionsDone === 2) {
              recompute = runRecompute(
                switchOf(space.spaceId, GBP_TO_EUR),
                jobContext("run_retry_first"),
              );
              await untilWaitsFor(await backendOf(db));
            }
            return result;
          }),
      });
      expect(await runRetrySpace({ spaceId: space.spaceId }, retryContext)).toEqual({
        spaceId: space.spaceId,
        filled: 2,
      });
      expect(await recompute).toMatchObject({ outcome: "completed", rowsRecomputed: 2 });
      expect([
        await storedSnapshot(owner, ids[0] ?? ""),
        await storedSnapshot(owner, ids[1] ?? ""),
      ]).toEqual(inEuroAccount);
    });
  });
});

describe("[control:B12-S3-ONE-ACTIVITY] the Activity of a run (ADR 0019 D3)", () => {
  const recomputed = (to: string) => ({
    type: "base_currency_recomputed",
    band: "notify",
    priority: 2,
    actor_kind: "system",
    door: "job",
    payload: { to, rowsRecomputed: 2, rowsLocked: 0 },
  });

  test("each switch leaves one, also back to an earlier currency, a redelivery leaves none, and no row leaves one", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const { spaceId } = space;
      await insertInBase(owner, space);
      await insertInBase(owner, space, { bookedDate: "2026-10-29" });
      const before = (await activityTypes(spaceId)).length;
      const written = async () => (await activityTypes(spaceId)).slice(before);
      const first = switchOf(spaceId, GBP_TO_EUR);
      await runRecompute(first, jobContext("run_1"));
      expect(await written()).toEqual([recomputed("EUR")]);
      await runRecompute(first, jobContext("run_1"));
      await runRecompute(first, jobContext("run_1_again"));
      expect(await written()).toEqual([recomputed("EUR")]);
      await runRecompute(switchOf(spaceId, { from: "EUR", to: "GBP" }), jobContext("run_2"));
      await runRecompute(switchOf(spaceId, GBP_TO_EUR), jobContext("run_3"));
      expect(await written()).toEqual([recomputed("EUR"), recomputed("GBP"), recomputed("EUR")]);
    });
  });

  test("through the dispatcher the run is inline, and a second dispatch with the same key starts no run", async () => {
    await withCommittedSpace("GBP", "GBP", async (space) => {
      const id = await insertInBase(owner, space);
      const before = (await activityTypes(space.spaceId)).length;
      const dispatcher = createJobDispatcher({
        database: api,
        env: { NODE_ENV: "test" },
        logger: { info: () => {}, error: () => {} },
      });
      const payload = switchOf(space.spaceId, GBP_TO_EUR);
      const idempotencyKey = `ledger.recompute_base:${payload.runId}:EUR`;
      const dispatch = () =>
        dispatcher.dispatchNow("ledger.recompute_base", payload, { idempotencyKey });
      const first = await dispatch();
      expect(await dispatch()).toEqual({ ...first, deduplicated: true });
      expect(await storedSnapshot(owner, id)).toEqual(EUR_1000_ON_30);
      expect((await storedRun(owner, payload.runId))?.status).toBe("completed");
      expect(await activityTypes(space.spaceId)).toHaveLength(before + 1);
    });
  });
});
