import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database, transactions } from "@sumdoor/db";
import {
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import { transferPairs } from "@sumdoor/db/queries/transfers";
import { type ChildSpec, ChildWaitFailureError, TASK_PAYLOADS } from "@sumdoor/jobs";
import { and, eq, isNull, sql } from "drizzle-orm";

import { DATABASE_URL, loginAs } from "../../../__tests__/harness";
import type { Transaction } from "../../../trpc/context";
import { type FxStores, openFxStores } from "../../fx/__tests__/fx-store";
import {
  createGuardedExplicitContext,
  createRecordedTransaction,
  type ExplicitJobContext,
} from "../../jobs/context";
import { createJobDispatcher } from "../../jobs/dispatch";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { INLINE_BODIES } from "../../jobs/inline-bodies";
import { resnapshotTransactions, snapshotBase, snapshotBaseOfRows } from "../fx";
import { run as detect } from "../jobs/detect-transfers";
import { run as runRetry } from "../jobs/retry-snapshots";
import {
  run as runRetrySpace,
  UnconvertibleTransactionsError,
} from "../jobs/retry-snapshots-space";
import { reportRows } from "../read-contracts";
import { linkPair, setTransferFees } from "../transfers";
import {
  insertRow,
  mintAccount,
  mintSpace,
  NO_SNAPSHOT,
  retryRunIn,
  storedSnapshot,
} from "./snapshot-fixture";

// Source: https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip, seeded by seed/lanes/c.sql.
const EUR_IN_GBP = { "2026-10-29": "0.8357800000", "2026-10-30": "0.8338000000" } as const;

const inGbp = (baseAmountMinor: number, fxRateDate: keyof typeof EUR_IN_GBP) => ({
  baseAmountMinor,
  baseCurrency: "GBP",
  fxRate: EUR_IN_GBP[fxRateDate],
  fxRateDate,
});

const GBP_1000_IN_JPY = {
  baseAmountMinor: -2107,
  baseCurrency: "JPY",
  fxRate: "210.6980091149",
  fxRateDate: "2026-10-30",
} as const;

let stores: FxStores;
let owner: Database;
let jobs: Database;
let api: Database;

beforeAll(() => {
  stores = openFxStores();
  owner = createDatabase(loginAs("postgres", "postgres"), { max: 2 });
  jobs = createDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"), { max: 1 });
  api = createDatabase(DATABASE_URL);
});

afterAll(async () => {
  await stores.close();
  for (const database of [owner, jobs, api]) await database.$client.end({ timeout: 1 });
});

async function minted(tx: Transaction, baseCurrency: string | null) {
  const { spaceId } = await mintSpace(tx, baseCurrency);
  const accountId = await mintAccount(tx, spaceId, "EUR");
  return { spaceId, accountId, currency: "EUR" };
}

describe("ledger.retry_snapshots in one transaction that rolls back (I10)", () => {
  test("I10_missing_rate_blocks: fills each Space's blocked rows, keeps a row with no rate absent, and a second run changes nothing", async () => {
    await stores.withRolledBack(async (tx) => {
      const [first, second] = [await minted(tx, "GBP"), await minted(tx, "GBP")];
      const filled = await insertRow(tx, first);
      const early = await insertRow(tx, { ...first, bookedDate: "2026-11-01" });
      const other = await insertRow(tx, second);

      const healthy = [first.spaceId, second.spaceId];
      const retry = retryRunIn(tx, "sumdoor_jobs", { healthy });
      const output = await runRetry({ date: "2026-10-31" }, retry.ctx);
      expect(output.date).toBe("2026-10-31");
      expect(retry.childKeys).toHaveLength(output.spaces);
      expect(retry.childKeys).toContain(`ledger.retry_snapshots_space:${first.spaceId}:run_retry`);
      expect([
        await storedSnapshot(tx, filled),
        await storedSnapshot(tx, early),
        await storedSnapshot(tx, other),
      ]).toEqual([inGbp(-834, "2026-10-30"), NO_SNAPSHOT, inGbp(-834, "2026-10-30")]);

      const again = retryRunIn(tx, "sumdoor_jobs", { healthy });
      await runRetry({ date: "2026-10-31" }, again.ctx);
      expect(again.events).toEqual([]);
      expect(again.childKeys).toContain(`ledger.retry_snapshots_space:${first.spaceId}:run_retry`);
      expect(again.childKeys).not.toContain(
        `ledger.retry_snapshots_space:${second.spaceId}:run_retry`,
      );
    });
  });

  test("I10_missing_rate_blocks: fills a Space's rows once its Base currency is set", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await minted(tx, null);
      const id = await insertRow(tx, space);
      const { ctx } = retryRunIn(tx, "sumdoor_service", { healthy: [] });
      expect(await runRetrySpace({ spaceId: space.spaceId }, ctx)).toEqual({
        spaceId: space.spaceId,
        filled: 0,
      });
      await tx.execute(
        sql`update public.spaces set base_currency = 'EUR' where id = ${space.spaceId}`,
      );
      expect((await runRetrySpace({ spaceId: space.spaceId }, ctx)).filled).toBe(1);
      expect(await storedSnapshot(tx, id)).toEqual({
        baseAmountMinor: -1000,
        baseCurrency: "EUR",
        fxRate: "1.0000000000",
        fxRateDate: "2026-10-30",
      });
    });
  });

  describe("[control:B12-S2-HIDDEN-ROWS] a Space whose only blocked row is hidden", () => {
    const hiddenBy: ReadonlyArray<
      readonly [string, (keptId: string) => Partial<typeof transactions.$inferInsert>]
    > = [
      ["removed", () => ({ removedAt: "2026-10-31T00:00:00Z" })],
      ["merged into another row", (keptId) => ({ mergedIntoId: keptId })],
      ["superseded by another row", (keptId) => ({ supersededById: keptId })],
    ];

    test.each(hiddenBy)("a row that is %s takes its snapshot", async (_state, hide) => {
      await stores.withRolledBack(async (tx) => {
        const space = await minted(tx, "GBP");
        const kept = await insertRow(tx, { ...space, ...inGbp(-834, "2026-10-30") });
        const hidden = await insertRow(tx, { ...space, ...hide(kept) });
        const retry = retryRunIn(tx, "sumdoor_jobs", { healthy: [space.spaceId] });
        await runRetry({ date: "2026-10-31" }, retry.ctx);
        expect(retry.childKeys).toContain(
          `ledger.retry_snapshots_space:${space.spaceId}:run_retry`,
        );
        expect(await storedSnapshot(tx, hidden)).toEqual(inGbp(-834, "2026-10-30"));
        expect(retry.events.map(([, { payload }]) => payload.transactionId)).toEqual([hidden]);
      });
    });

    test.each([...TRANSACTION_FX_SNAPSHOT_COLUMNS])(
      "I5_locked_fields_survive: a lock on %s keeps all four columns of a hidden row",
      async (column) => {
        await stores.withRolledBack(async (tx) => {
          const space = await minted(tx, "GBP");
          const hidden = await insertRow(tx, {
            ...space,
            removedAt: "2026-10-31T00:00:00Z",
            lockedFields: [column],
          });
          const { ctx, events } = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
          expect(await runRetrySpace({ spaceId: space.spaceId }, ctx)).toEqual({
            spaceId: space.spaceId,
            filled: 0,
          });
          expect(await storedSnapshot(tx, hidden)).toEqual(NO_SNAPSHOT);
          expect(events).toEqual([]);
        });
      },
    );
  });

  test("[control:B12-S2-SPACE-ISOLATION] a Space that fails stops no other Space, and the run names it at the end", async () => {
    await stores.withRolledBack(async (tx) => {
      const [failing, healthy] = [await minted(tx, "GBP"), await minted(tx, "GBP")];
      const blocked = await insertRow(tx, failing);
      const filled = await insertRow(tx, healthy);
      const { ctx, logs } = retryRunIn(tx, "sumdoor_jobs", {
        healthy: [healthy.spaceId],
        failing: [failing.spaceId],
      });
      const error = await runRetry({ date: "2026-10-31" }, ctx).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ChildWaitFailureError);
      expect(String(error)).toBe(
        `ChildWaitFailureError: Child runs failed for entities: ${failing.spaceId}`,
      );
      expect(logs.at(-1)).toMatchObject({
        event: "ledger.retry_snapshots.failed",
        ids: { date: "2026-10-31", failed: [failing.spaceId] },
      });
      expect([await storedSnapshot(tx, blocked), await storedSnapshot(tx, filled)]).toEqual([
        NO_SNAPSHOT,
        inGbp(-834, "2026-10-30"),
      ]);
    });
  });

  test("more rows than one chunk holds each take their snapshot, with one event for each row", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await minted(tx, "GBP");
      await tx.execute(sql`insert into public.transactions
          (space_id, account_id, currency, booked_date, amount_minor, status)
        select ${space.spaceId}, ${space.accountId}, 'EUR', '2026-10-30', -n, 'posted'
        from generate_series(1, 201) n`);
      const { ctx, events } = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
      expect(await runRetrySpace({ spaceId: space.spaceId }, ctx)).toEqual({
        spaceId: space.spaceId,
        filled: 201,
      });
      expect(new Set(events.map(([, { payload }]) => payload.transactionId)).size).toBe(201);
      expect(new Set(events.map(([spaceId]) => spaceId))).toEqual(new Set([space.spaceId]));
    });
  }, 30_000);

  describe("[control:B12-S2-UNCONVERTIBLE-ROW] a row whose amount in the Base currency is out of range", () => {
    const unconvertible = {
      id: "00000000-0000-4000-8000-0000000b1252",
      amountMinor: -9_000_000_000_000_000,
    };

    async function mintedInJpy(tx: Transaction, lockedFields: string[] = []) {
      const { spaceId } = await mintSpace(tx, "JPY");
      const accountId = await mintAccount(tx, spaceId, "GBP");
      const space = { spaceId, accountId, currency: "GBP" };
      await insertRow(tx, { ...space, ...unconvertible, lockedFields });
      return space;
    }

    test("stays blocked and fails the run by its id, and the row beside it takes its snapshot", async () => {
      await stores.withRolledBack(async (tx) => {
        const space = await mintedInJpy(tx);
        const beside = await insertRow(tx, space);
        const { ctx, events, logs } = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
        const error = await runRetrySpace({ spaceId: space.spaceId }, ctx).catch(
          (caught: unknown) => caught,
        );
        expect(await storedSnapshot(tx, beside)).toEqual(GBP_1000_IN_JPY);
        expect(await storedSnapshot(tx, unconvertible.id)).toEqual(NO_SNAPSHOT);
        expect(events.map(([, { payload }]) => payload.transactionId)).toEqual([beside]);
        expect(error).toBeInstanceOf(UnconvertibleTransactionsError);
        expect(error).toMatchObject({ transactionIds: [unconvertible.id] });
        expect(logs).toEqual([
          {
            event: "ledger.retry_snapshots_space.failed",
            ids: { spaceId: space.spaceId, filled: 1, failed: [unconvertible.id] },
          },
        ]);
      });
    });

    test("I5_locked_fields_survive: does not fail the run while the User holds a lock on its snapshot", async () => {
      await stores.withRolledBack(async (tx) => {
        const { spaceId } = await mintedInJpy(tx, ["base_amount_minor"]);
        const { ctx, events } = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
        expect(await runRetrySpace({ spaceId }, ctx)).toEqual({ spaceId, filled: 0 });
        expect(await storedSnapshot(tx, unconvertible.id)).toEqual(NO_SNAPSHOT);
        expect(events).toEqual([]);
      });
    });

    test("stops no later chunk of the Space", async () => {
      await stores.withRolledBack(async (tx) => {
        const space = await mintedInJpy(tx);
        await tx.execute(sql`insert into public.transactions
            (space_id, account_id, currency, booked_date, amount_minor, status)
          select ${space.spaceId}, ${space.accountId}, 'GBP', '2026-10-30', -n, 'posted'
          from generate_series(1, 200) n`);
        const { ctx, events } = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
        await expect(runRetrySpace({ spaceId: space.spaceId }, ctx)).rejects.toThrow(
          unconvertible.id,
        );
        expect(new Set(events.map(([, { payload }]) => payload.transactionId)).size).toBe(200);
      });
    }, 30_000);
  });

  test("gives each seeded Transaction its four columns at its own date, and a second run changes nothing", async () => {
    await stores.withRolledBack(async (tx) => {
      const seeded = await tx
        .selectDistinct({ spaceId: transactions.spaceId })
        .from(transactions)
        .where(isNull(transactions.baseAmountMinor));
      const { ctx } = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
      const totals = async () => {
        let filled = 0;
        for (const { spaceId } of seeded) filled += (await runRetrySpace({ spaceId }, ctx)).filled;
        return filled;
      };
      const [before] = await tx.execute(sql`select count(*)::int as absent
        from public.transactions where base_amount_minor is null`);
      expect(await totals()).toBe(Number(before?.absent));
      expect(Number(before?.absent)).toBeGreaterThan(0);
      const [after] = await tx.execute(sql`select
          count(*) filter (where t.base_amount_minor is null)::int as absent,
          count(*) filter (where t.fx_rate_date <> t.effective_date)::int as wrong_date,
          count(*) filter (where t.base_currency <> s.base_currency)::int as wrong_currency,
          count(*) filter (where t.fx_rate <> r.rate)::int as wrong_rate,
          count(*) filter (where t.base_amount_minor <> round_half_even.amount)::int as wrong_amount,
          count(*) filter (where t.currency <> s.base_currency)::int as converted
        from public.transactions t
        join public.spaces s on s.id = t.space_id
        cross join lateral util.fx_rates_on(t.effective_date, t.currency, s.base_currency) f
        cross join lateral (select round(f.quote_rate / f.base_rate, 10) as rate) r
        cross join lateral (select t.amount_minor * r.rate as exact) e
        cross join lateral (select case when abs(e.exact - trunc(e.exact)) = 0.5
          then 2 * round(e.exact / 2) else round(e.exact) end as amount) round_half_even`);
      expect(after).toMatchObject({
        absent: 0,
        wrong_date: 0,
        wrong_currency: 0,
        wrong_rate: 0,
        wrong_amount: 0,
      });
      expect(Number(after?.converted)).toBeGreaterThan(0);
      expect(await totals()).toBe(0);
    });
  }, 30_000);
});

type Committed = Awaited<ReturnType<typeof minted>> & { readonly id: string };

async function withCommittedRow(run: (row: Committed) => Promise<void>): Promise<void> {
  const row = await owner.transaction(async (tx) => {
    const space = await minted(tx, "GBP");
    return { ...space, id: await insertRow(tx, { ...space, bookedDate: "2026-10-29" }) };
  });
  try {
    await run(row);
  } finally {
    await owner.execute(sql`delete from auth.users
      where id = (select owner_id from public.spaces where id = ${row.spaceId})`);
  }
}

function jobContext(
  correlationId: string,
  transact: <R>(work: (db: Transaction) => Promise<R>) => Promise<R> = (work) =>
    jobs.transaction(work),
): ExplicitJobContext {
  return createGuardedExplicitContext<Transaction>({
    correlationId,
    runTransaction: createRecordedTransaction({
      correlationId,
      transact,
      triggerChildrenAndWait: jobDispatcherOf(api).triggerChildrenAndWait,
    }),
    callApi: async () => null,
    log: { info: () => {}, error: () => {} },
    signal: new AbortController().signal,
    triggerTask: async (taskId) => ({ mode: "trigger", runId: "unused", taskId }),
    triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
  });
}

function betweenReadAndWrite(write: () => Promise<void>): ExplicitJobContext {
  let transactionsDone = 0;
  return jobContext("run_race", async (work) => {
    if (transactionsDone === 1) await write();
    transactionsDone += 1;
    return jobs.transaction(work);
  });
}

type SpaceRetry = typeof runRetrySpace;

const staleReadRetry: SpaceRetry = async ({ spaceId }, ctx) => {
  const absent = and(eq(transactions.spaceId, spaceId), isNull(transactions.baseAmountMinor));
  const { rows, snapshots } = await ctx.withTransaction(async (db) => {
    const read = await db.select().from(transactions).where(absent);
    return { rows: read, snapshots: await snapshotBaseOfRows(db, spaceId, read) };
  });
  await ctx.withTransaction(async (db) => {
    for (const [index, { id }] of rows.entries()) {
      const patch = snapshots[index];
      if (patch !== undefined)
        await updateTransactions(db, spaceId, { ids: [id], actor: "system", patch });
    }
  });
  return { spaceId, filled: rows.length };
};

async function untilBlockedBy(writer: Transaction): Promise<void> {
  for (let poll = 0; poll < 1000; poll += 1) {
    const [waiting] = await writer.execute(sql`select exists (select 1 from pg_stat_activity
      where usename = 'sumdoor_jobs' and pg_backend_pid() = any(pg_blocking_pids(pid))) as found`);
    if (waiting?.found === true) return;
  }
  throw new Error("the retry never waited for the row lock of the writer");
}

async function changeRow(
  tx: Transaction,
  { spaceId, id }: Committed,
  bookedDate: string,
): Promise<void> {
  await updateTransactions(tx, spaceId, {
    ids: [id],
    actor: "system",
    fingerprint: null,
    patch: { amountMinor: -2000, bookedDate },
  });
}

describe("[control:B12-S2-STALE-READ] I10_missing_rate_blocks: a retry beside another writer, with commits", () => {
  const completed = inGbp(-1668, "2026-10-30");

  test.each<[string, SpaceRetry, ReturnType<typeof inGbp>]>([
    ["the retry leaves the newer snapshot", runRetrySpace, completed],
    ["a planted stale read overwrites it", staleReadRetry, inGbp(-836, "2026-10-29")],
  ])(
    "a writer completes the row after the retry read its id: %s",
    async (_case, retry, expected) => {
      await withCommittedRow(async (row) => {
        const ctx = betweenReadAndWrite(() =>
          owner.transaction(async (tx) => {
            await changeRow(tx, row, "2026-10-30");
            await resnapshotTransactions(tx, row.spaceId, [row.id]);
          }),
        );
        await retry({ spaceId: row.spaceId }, ctx);
        expect(await storedSnapshot(owner, row.id)).toEqual(expected);
      });
    },
  );

  test("the retry leaves a refund that a writer completed at the rate of its purchase", async () => {
    await withCommittedRow(async (row) => {
      const purchase = { currency: "EUR", ...inGbp(-5003, "2026-10-30") };
      const ctx = betweenReadAndWrite(() =>
        owner.transaction(async (tx) => {
          const [refund] = await tx.select().from(transactions).where(eq(transactions.id, row.id));
          if (refund === undefined) throw new Error("expected the refund");
          const patch = await snapshotBase(tx, row.spaceId, { ...refund, purchase });
          await updateTransactions(tx, row.spaceId, { ids: [row.id], actor: "system", patch });
        }),
      );
      expect((await runRetrySpace({ spaceId: row.spaceId }, ctx)).filled).toBe(0);
      expect(await storedSnapshot(owner, row.id)).toEqual(inGbp(-834, "2026-10-30"));
    });
  });

  test.each([
    ["takes the current amount and date", "2026-10-30", completed],
    ["stays absent where the new date has no rate", "2026-11-02", NO_SNAPSHOT],
  ])("a row that is still absent %s", async (_case, bookedDate, expected) => {
    await withCommittedRow(async (row) => {
      const ctx = betweenReadAndWrite(() =>
        owner.transaction((tx) => changeRow(tx, row, bookedDate)),
      );
      await runRetrySpace({ spaceId: row.spaceId }, ctx);
      expect(await storedSnapshot(owner, row.id)).toEqual(expected);
    });
  });

  test("the retry waits for the lock of an open writer, then reads what that writer committed", async () => {
    await withCommittedRow(async (row) => {
      let retry: Promise<unknown> = Promise.resolve();
      await owner.transaction(async (tx) => {
        await changeRow(tx, row, "2026-10-30");
        retry = runRetrySpace({ spaceId: row.spaceId }, jobContext("run_waits"));
        await untilBlockedBy(tx);
      });
      await retry;
      expect(await storedSnapshot(owner, row.id)).toEqual(completed);
    });
  });

  test("I5_locked_fields_survive: a lock that commits between the read and the write keeps all four columns", async () => {
    await withCommittedRow(async (row) => {
      const ctx = betweenReadAndWrite(async () => {
        await owner
          .update(transactions)
          .set({ lockedFields: ["base_amount_minor"] })
          .where(eq(transactions.id, row.id));
      });
      expect((await runRetrySpace({ spaceId: row.spaceId }, ctx)).filled).toBe(0);
      expect(await storedSnapshot(owner, row.id)).toEqual(NO_SNAPSHOT);
    });
  });

  test("a failed audit write followed by a snapshot retry leaves exactly one Activity", async () => {
    await withCommittedRow(async ({ spaceId, id }) => {
      const correlationId = crypto.randomUUID();
      const audit = sql`select space_id, payload->>'transactionId' as transaction_id
        from public.activities where correlation_id = ${correlationId} and band = 'audit'`;
      const first = jobContext(correlationId, (work) =>
        jobs.transaction(async (tx) => {
          const result = await work(tx);
          if ((await tx.execute(audit)).length > 0) throw new Error("audit write failed");
          return result;
        }),
      );
      await expect(runRetrySpace({ spaceId }, first)).rejects.toThrow("audit write failed");
      expect(await owner.execute(audit)).toHaveLength(0);
      const afterFailure = await storedSnapshot(owner, id);

      await runRetrySpace({ spaceId }, jobContext(correlationId));
      const written = await owner.execute(audit);
      expect(written).toHaveLength(1);
      expect(written[0]).toEqual({ space_id: spaceId, transaction_id: id });
      expect(afterFailure).toEqual(NO_SNAPSHOT);
      expect(await storedSnapshot(owner, id)).toEqual(inGbp(-836, "2026-10-29"));
    });
  });

  test("[control:B12-S2-JOB-EVENTS] with no other writer the retry fills the row, and two runs leave one audit Activity as system", async () => {
    await withCommittedRow(async (row) => {
      for (const attempt of [1, 0]) {
        const output = await runRetrySpace({ spaceId: row.spaceId }, jobContext("run_serial"));
        expect(output.filled).toBe(attempt);
      }
      expect(await storedSnapshot(owner, row.id)).toEqual(inGbp(-836, "2026-10-29"));
      const written = await owner.execute(sql`select type, band, actor_kind, door, correlation_id,
          payload->>'transactionId' as transaction_id
        from public.activities where space_id = ${row.spaceId} and type = 'transaction_updated'`);
      expect([...written]).toEqual([
        {
          type: "transaction_updated",
          band: "audit",
          actor_kind: "system",
          door: "job",
          correlation_id: "run_serial",
          transaction_id: row.id,
        },
      ]);
    });
  });
});

describe("ledger.retry_snapshots through the dispatcher (ADR 0005 D1)", () => {
  test("starts its children inline, and a second dispatch with the same key starts no run", async () => {
    await withCommittedRow(async (row) => {
      const childRuns: string[] = [];
      const dispatcher = createJobDispatcher({
        database: api,
        env: { NODE_ENV: "test" },
        bodies: {
          ...INLINE_BODIES,
          "ledger.retry_snapshots_space": {
            transactionMode: "explicit",
            run: async (payload, ctx) => {
              const { spaceId } = TASK_PAYLOADS["ledger.retry_snapshots_space"].parse(payload);
              if (spaceId !== row.spaceId) return { spaceId, filled: 0 };
              childRuns.push(ctx.correlationId);
              return runRetrySpace({ spaceId }, ctx);
            },
          },
        },
        logger: { info: () => {}, error: () => {} },
      });
      const idempotencyKey = "ledger.retry_snapshots:2026-10-31:run_fx_daily";
      const dispatch = () =>
        dispatcher.dispatchNow(
          "ledger.retry_snapshots",
          { date: "2026-10-31" },
          { idempotencyKey },
        );
      const first = await dispatch();
      expect(await dispatch()).toEqual({ ...first, deduplicated: true });
      expect(childRuns).toEqual([
        `inline:ledger.retry_snapshots_space:${row.spaceId}:inline:${idempotencyKey}`,
      ]);
      expect(await storedSnapshot(owner, row.id)).toEqual(inGbp(-836, "2026-10-29"));
    });
  });
});

test("I10 [control:B14-RATES] backfill and outflow-date correction each change a current spread once with complete snapshots", async () => {
  await stores.withRolledBack(async (tx) => {
    const { spaceId } = await mintSpace(tx, "GBP");
    const accountId = await mintAccount(tx, spaceId, "GBP");
    const target = await mintAccount(tx, spaceId, "EUR");
    const effective = "2027-01-03";
    const load = (day: string, rate: string) =>
      tx.execute(sql`insert into public.fx_rates(date,base,quote,rate,provider)
      values(${day},'EUR','GBP',${rate},'ecb') on conflict (date,base,quote) do update set rate=excluded.rate`);
    await load("2027-01-01", "0.8500000000");
    const money = {
      spaceId,
      accountId,
      currency: "GBP",
      bookedDate: "2027-01-04",
      baseCurrency: "GBP",
      fxRate: "1.0000000000",
      fxRateDate: effective,
    };
    const outflowId = await insertRow(tx, {
      ...money,
      authorizedDate: effective,
      amountMinor: -9000,
      baseAmountMinor: -9000,
      originalCurrency: "GBP",
      originalAmountMinor: -9000,
    });
    const inflowId = await insertRow(tx, {
      ...money,
      accountId: target,
      currency: "EUR",
      amountMinor: 10000,
      baseAmountMinor: 8500,
      fxRate: "0.8500000000",
      fxRateDate: "2027-01-01",
      originalAmountMinor: 10000,
      originalCurrency: "EUR",
    });
    await linkPair(tx, spaceId, { outflowId, inflowId });
    const [pair] = await transferPairs(tx, spaceId);
    if (!pair) throw new Error("Missing conversion");
    expect(pair).toMatchObject({
      fxRateDate: effective,
      fxSpreadMinor: 500,
      fxSpreadCurrency: "GBP",
    });
    const version = async () => {
      const [row] =
        await tx.execute(sql`select ctid::text as version,fx_spread_minor::int as amount,fx_spread_currency as currency
      from public.transfers where id=${pair.id}`);
      return row;
    };
    const retry = retryRunIn(tx, "sumdoor_jobs", { healthy: [] });
    const children: ChildSpec[] = [];
    const ctx: ExplicitJobContext = {
      ...retry.ctx,
      triggerChildrenAndWait: async (list) => {
        for (const child of list.filter((child) => child.entityId === spaceId)) {
          children.push(child);
          expect(child.id).toBe("ledger.detect_transfers");
          await detect(TASK_PAYLOADS["ledger.detect_transfers"].parse(child.payload), retry.ctx);
        }
        return { outcomes: [], failedEntityIds: [] };
      },
    };
    const later = { date: "2027-01-04" };
    await runRetry(later, ctx);
    expect(children).toEqual([]);
    for (const [day, rate, amount] of [
      ["2027-01-02", "0.8600000000", 400],
      [effective, "0.8700000000", 300],
      [effective, "0.8800000000", 200],
    ] as const) {
      await load(day, rate);
      children.length = 0;
      const before = await version();
      await runRetry({ date: day }, ctx);
      expect(children).toEqual([
        {
          entityId: spaceId,
          id: "ledger.detect_transfers",
          payload: { spaceId, to: "GBP" },
          idempotencyKey: `ledger.detect_transfers:${spaceId}:${day}:run_retry`,
        },
      ]);
      const changed = await version();
      expect(changed).toMatchObject({ amount, currency: "GBP" });
      expect(changed?.version).not.toEqual(before?.version);
      await runRetry({ date: day }, ctx);
      expect(await version()).toEqual(changed);
    }
    const fee = await insertRow(tx, {
      ...money,
      method: "fee",
      providerTxnId: "real-fee",
      flowType: "fees_interest",
      amountMinor: -30,
      baseAmountMinor: -30,
    });
    await setTransferFees(tx, spaceId, pair.id, [fee]);
    expect(await version()).toMatchObject({ amount: 170 });
    await tx.execute(sql`update public.spaces set base_currency='EUR' where id=${spaceId}`);
    const report = await reportRows(tx, spaceId, {
      from: effective,
      to: effective,
      basis: "accrual",
    });
    expect(report).toMatchObject({
      state: "partial",
      reason: "missing_rate",
      data: {
        transfers: [
          {
            fxSpreadMinor: 170,
            fxSpreadCurrency: "GBP",
            estimate: { state: "not_available", reason: "missing_rate" },
            feeTxnIds: [fee],
          },
        ],
      },
    });
    expect(await detect({ spaceId, to: "GBP" }, ctx)).toMatchObject({ rebuilt: 0 });
    await runRetry(later, ctx);
    expect(await version()).toMatchObject({ amount: 193, currency: "EUR" });
    expect(await detect({ spaceId, to: "EUR" }, ctx)).toMatchObject({ rebuilt: 0 });
    await tx.execute(sql`update public.spaces set base_currency='GBP' where id=${spaceId}`);
    expect(await detect({ spaceId, to: "GBP" }, ctx)).toMatchObject({ rebuilt: 1 });
    expect(await version()).toMatchObject({ amount: 170, currency: "GBP" });
    await tx.execute(
      sql`delete from public.fx_rates where (base, quote) in (('GBP','EUR'), ('EUR','GBP'))`,
    );
    expect(await detect({ spaceId, to: "GBP" }, ctx)).toMatchObject({ rebuilt: 1 });
    expect(await version()).toMatchObject({ amount: null, currency: null });
    expect(
      await reportRows(tx, spaceId, { from: effective, to: effective, basis: "cash" }),
    ).toMatchObject({ state: "partial", reason: "missing_rate" });
    await load(effective, "0.8800000000");
    await expect(
      runRetry(later, {
        ...ctx,
        triggerChildrenAndWait: async (list) => ({
          outcomes: [],
          failedEntityIds: list
            .filter((child) => child.entityId === spaceId)
            .map((child) => child.entityId),
        }),
      }),
    ).rejects.toThrow(ChildWaitFailureError);
    await runRetry(later, ctx);
    expect(await version()).toMatchObject({ amount: 170 });
    await tx
      .update(transactions)
      .set({ originalAmountMinor: null, originalCurrency: null })
      .where(eq(transactions.id, inflowId));
    await detect({ spaceId, to: "GBP" }, ctx);
    expect(await version()).toMatchObject({ amount: null, currency: null });
    expect(
      await reportRows(tx, spaceId, { from: effective, to: effective, basis: "cash" }),
    ).toMatchObject({ state: "partial", reason: "no_original_amount" });
    await tx.execute(sql`update public.spaces set base_currency=null where id=${spaceId}`);
    children.length = 0;
    await runRetry(later, ctx);
    expect(children).toEqual([]);
    expect(retry.events).toEqual([]);
  });
}, 30000);
