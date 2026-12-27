import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { baseCurrencyRuns, transactions } from "@sumdoor/db";
import {
  insertOpenBaseCurrencyRun,
  STALE_RUN_MINUTES,
} from "@sumdoor/db/queries/base_currency_runs";
import { TRANSACTION_FX_SNAPSHOT_COLUMNS } from "@sumdoor/db/queries/transactions";
import { ChildWaitFailureError } from "@sumdoor/jobs";
import { eq, sql } from "drizzle-orm";

import type { Transaction } from "../../../trpc/context";
import { type FxStores, openFxStores } from "../../fx/__tests__/fx-store";
import { baseCurrencyRun } from "../../fx/read-contracts";
import type { ExplicitJobContext } from "../../jobs/context";
import { endUnfinishedRun, run as runRecompute } from "../jobs/recompute-base";
import { RecomputeRunEndedError, run as runRecomputeAccount } from "../jobs/recompute-base-account";
import {
  atParity,
  baseCurrencyOf,
  insertInBase,
  mintSpaceWithAccount,
  recomputeRunIn,
  storedRun,
  switchOf,
} from "./recompute-fixture";
import { insertRow, mintAccount, NO_SNAPSHOT, storedSnapshot } from "./snapshot-fixture";

const GBP_TO_EUR = { from: "GBP", to: "EUR" } as const;

// Source: https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip, seeded by seed/lanes/c.sql.
const GBP_IN_EUR = { "2026-10-29": "1.1964871138", "2026-10-30": "1.1993283761" } as const;

const inEur = (baseAmountMinor: number, fxRateDate: keyof typeof GBP_IN_EUR) => ({
  baseAmountMinor,
  baseCurrency: "EUR",
  fxRate: GBP_IN_EUR[fxRateDate],
  fxRateDate,
});

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterAll(async () => {
  await stores.close();
});

async function lastProgressed(tx: Transaction, runId: string, minutesAgo: number): Promise<void> {
  const at = sql`now() - make_interval(mins => ${minutesAgo})`;
  await tx
    .update(baseCurrencyRuns)
    .set({ startedAt: at, progressedAt: at })
    .where(eq(baseCurrencyRuns.id, runId));
}

async function snapshotsOf(tx: Transaction, ids: readonly string[]) {
  const stored = [];
  for (const id of ids) stored.push(await storedSnapshot(tx, id));
  return stored;
}

describe("ledger.recompute_base: the result (ADR 0012 D2)", () => {
  test("[control:B12-S3-OWN-DATE] I10_missing_rate_blocks: each row takes the rate of its own Effective date, a row with no rate ends absent, and two runs are one result", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { spaceId } = space;
      const euroAccount = await mintAccount(tx, spaceId, "EUR");
      const ids = [
        await insertInBase(tx, space, { bookedDate: "2026-10-29" }),
        await insertInBase(tx, space),
        await insertInBase(tx, space, { authorizedDate: "2026-10-29" }),
        await insertRow(tx, { spaceId, accountId: euroAccount, currency: "EUR" }),
        await insertInBase(tx, space, { bookedDate: "2026-11-01" }),
      ];
      const expected = [
        inEur(-1196, "2026-10-29"),
        inEur(-1199, "2026-10-30"),
        inEur(-1196, "2026-10-29"),
        atParity("EUR", -1000, "2026-10-30"),
        NO_SNAPSHOT,
      ];
      const payload = switchOf(spaceId, GBP_TO_EUR);
      const first = recomputeRunIn(tx, "sumdoor_jobs", {
        beforeEnd: async () => {
          expect(await baseCurrencyOf(tx, spaceId)).toBe("GBP");
        },
      });
      expect(await runRecompute(payload, first.ctx)).toEqual({
        runId: payload.runId,
        spaceId,
        outcome: "completed",
        to: "EUR",
        rowsRecomputed: 5,
        rowsLocked: 0,
        lockedIds: [],
      });
      expect(await snapshotsOf(tx, ids)).toEqual(expected);
      expect(await baseCurrencyOf(tx, spaceId)).toBe("EUR");
      const completed = {
        ...GBP_TO_EUR,
        status: "completed",
        rowsTotal: 5,
        rowsRecomputed: 5,
      } as const;
      expect(await storedRun(tx, payload.runId)).toEqual(completed);
      expect(first.childKeys.sort()).toEqual(
        [space.accountId, euroAccount]
          .map((id) => `ledger.recompute_base_account:${id}:${payload.runId}`)
          .sort(),
      );
      expect(first.events).toEqual([
        [
          spaceId,
          {
            event: "base_currency.recomputed",
            keyParts: [spaceId, "EUR"],
            payload: { to: "EUR", rowsRecomputed: 5, rowsLocked: 0 },
          },
        ],
      ]);

      const again = recomputeRunIn(tx, "sumdoor_jobs");
      expect(await runRecompute(payload, again.ctx)).toEqual({
        runId: payload.runId,
        spaceId,
        outcome: "redelivered",
        status: "completed",
      });
      expect([again.events, again.childKeys]).toEqual([[], []]);
      expect(await storedRun(tx, payload.runId)).toEqual(completed);

      const repair = switchOf(spaceId, { from: "EUR", to: "EUR" });
      expect(await runRecompute(repair, recomputeRunIn(tx, "sumdoor_service").ctx)).toMatchObject({
        outcome: "completed",
        rowsRecomputed: 5,
      });
      expect(await snapshotsOf(tx, ids)).toEqual(expected);
    });
  });

  test("[control:B12-S3-HIDDEN-ROWS] a removed, a merged and a superseded row each end in the new Base currency", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const kept = await insertInBase(tx, space);
      const hidden = [
        await insertInBase(tx, space, { removedAt: "2026-10-31T00:00:00Z" }),
        await insertInBase(tx, space, { mergedIntoId: kept }),
        await insertInBase(tx, space, { supersededById: kept }),
      ];
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      expect(await runRecompute(switchOf(space.spaceId, GBP_TO_EUR), ctx)).toMatchObject({
        rowsRecomputed: 4,
      });
      expect(await snapshotsOf(tx, hidden)).toEqual(hidden.map(() => inEur(-1199, "2026-10-30")));
    });
  });

  test("[control:B12-S3-LOCKED-ROWS] I5_locked_fields_survive: a lock on each of the four snapshot columns keeps the row, and the output names each such row", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const locked: string[] = [];
      for (const column of TRANSACTION_FX_SNAPSHOT_COLUMNS) {
        locked.push(await insertInBase(tx, space, { lockedFields: [column] }));
      }
      const removedAt = "2026-10-31T00:00:00Z";
      locked.push(await insertInBase(tx, space, { removedAt, lockedFields: ["fx_rate_date"] }));
      const otherLock = await insertInBase(tx, space, { lockedFields: ["notes", "amount_minor"] });
      const { ctx, events } = recomputeRunIn(tx, "sumdoor_jobs");
      expect(await runRecompute(switchOf(space.spaceId, GBP_TO_EUR), ctx)).toMatchObject({
        rowsRecomputed: 1,
        rowsLocked: 5,
        lockedIds: [...locked].sort(),
      });
      expect(await snapshotsOf(tx, locked)).toEqual(
        locked.map(() => atParity("GBP", -1000, "2026-10-30")),
      );
      expect(await storedSnapshot(tx, otherLock)).toEqual(inEur(-1199, "2026-10-30"));
      expect(events.map(([, { payload }]) => payload)).toEqual([
        { to: "EUR", rowsRecomputed: 1, rowsLocked: 5 },
      ]);
    });
  });

  test.each([...TRANSACTION_FX_SNAPSHOT_COLUMNS])(
    "I5_locked_fields_survive: a row that does not convert fails no run while the User holds a lock on %s",
    async (column) => {
      await stores.withRolledBack(async (tx) => {
        const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
        const amountMinor = -9_000_000_000_000_000;
        const id = await insertInBase(tx, space, { amountMinor, lockedFields: [column] });
        const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
        const payload = switchOf(space.spaceId, { from: "GBP", to: "JPY" });
        expect(await runRecompute(payload, ctx)).toMatchObject({
          outcome: "completed",
          rowsRecomputed: 0,
          lockedIds: [id],
        });
        expect(await storedSnapshot(tx, id)).toEqual(atParity("GBP", amountMinor, "2026-10-30"));
      });
    },
  );

  test("changes no Daily balance and no row of another Space, and a Space with no Transaction switches too", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const other = await mintSpaceWithAccount(tx, "GBP", "GBP");
      await insertInBase(tx, space);
      const foreign = await insertInBase(tx, other);
      await tx.execute(sql`insert into public.account_balances_daily
          (space_id, account_id, date, balance_minor, currency, source)
        values (${space.spaceId}, ${space.accountId}, '2026-10-30', 5000, 'GBP', 'adjustment')`);
      const balances = async () => {
        const [row] = await tx.execute(sql`select count(*)::int as rows,
          md5(string_agg(to_jsonb(b)::text, '|' order by to_jsonb(b)::text)) as hash
          from public.account_balances_daily b`);
        return row;
      };
      const before = await balances();
      expect(Number(before?.rows)).toBeGreaterThan(0);
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      await runRecompute(switchOf(space.spaceId, GBP_TO_EUR), ctx);
      expect(await balances()).toEqual(before);
      expect(await storedSnapshot(tx, foreign)).toEqual(atParity("GBP", -1000, "2026-10-30"));
      expect(await baseCurrencyOf(tx, other.spaceId)).toBe("GBP");

      const empty = await mintSpaceWithAccount(tx, "GBP", "GBP");
      expect(await runRecompute(switchOf(empty.spaceId, GBP_TO_EUR), ctx)).toMatchObject({
        outcome: "completed",
        rowsRecomputed: 0,
      });
      expect(await baseCurrencyOf(tx, empty.spaceId)).toBe("EUR");
    });
  });
});

describe("[control:B12-S3-START-RULE] ledger.recompute_base: a start that must not go on (DS-171)", () => {
  test("a second run beside an open one is failed and writes nothing else", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { spaceId } = space;
      const id = await insertInBase(tx, space);
      const second = switchOf(spaceId, { from: "GBP", to: "USD" });
      const late = recomputeRunIn(tx, "sumdoor_jobs");
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs", {
        beforeEnd: async () => {
          expect(await runRecompute(second, late.ctx)).toEqual({
            runId: second.runId,
            spaceId,
            outcome: "refused",
            reason: "recompute_open",
          });
        },
      });
      expect((await runRecompute(switchOf(spaceId, GBP_TO_EUR), ctx)).outcome).toBe("completed");
      expect([late.events, late.childKeys]).toEqual([[], []]);
      expect(await storedRun(tx, second.runId)).toEqual({
        from: "GBP",
        to: "USD",
        status: "failed",
        rowsTotal: 0,
        rowsRecomputed: 0,
      });
      expect(await storedSnapshot(tx, id)).toEqual(inEur(-1199, "2026-10-30"));
      expect(await baseCurrencyOf(tx, spaceId)).toBe("EUR");
    });
  });

  test("a switch from a currency that is no longer the Base currency is failed and writes nothing else", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const id = await insertInBase(tx, space);
      const payload = switchOf(space.spaceId, { from: "USD", to: "EUR" });
      const { ctx, events, childKeys } = recomputeRunIn(tx, "sumdoor_jobs");
      expect(await runRecompute(payload, ctx)).toMatchObject({
        outcome: "refused",
        reason: "base_currency_changed",
      });
      expect([events, childKeys]).toEqual([[], []]);
      expect(await storedRun(tx, payload.runId)).toMatchObject({ from: "GBP", status: "failed" });
      expect(await storedSnapshot(tx, id)).toEqual(atParity("GBP", -1000, "2026-10-30"));
      expect(await baseCurrencyOf(tx, space.spaceId)).toBe("GBP");
      expect(await runRecompute(payload, ctx)).toMatchObject({
        outcome: "redelivered",
        status: "failed",
      });
    });
  });

  test("an unknown Space, a Space with no Base currency and the run id of another Space each fail with no new row", async () => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const other = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const taken = switchOf(other.spaceId, GBP_TO_EUR);
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      await runRecompute(taken, ctx);
      await tx.execute(sql`update public.spaces set base_currency = null where id = ${spaceId}`);
      const before = await tx.$count(baseCurrencyRuns);
      const unknown = crypto.randomUUID();
      for (const [payload, message] of [
        [switchOf(unknown, GBP_TO_EUR), `There is no Space ${unknown}`],
        [switchOf(spaceId, GBP_TO_EUR), `Space ${spaceId} has no Base currency`],
        [switchOf(spaceId, GBP_TO_EUR, taken.runId), `Run ${taken.runId} belongs to another Space`],
      ] as const) {
        await expect(runRecompute(payload, ctx)).rejects.toThrow(message);
      }
      expect(await tx.$count(baseCurrencyRuns)).toBe(before);
    });
  });
});

describe("[control:B12-S3-FAILED-RUN] ledger.recompute_base: a run that stops part-way", () => {
  test("names each Account that failed, leaves the Base currency, and a repair run takes every row back", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const secondAccount = await mintAccount(tx, space.spaceId, "GBP");
      const ids = [
        await insertInBase(tx, space),
        await insertInBase(tx, { ...space, accountId: secondAccount }),
      ];
      const payload = switchOf(space.spaceId, GBP_TO_EUR);
      const failing = recomputeRunIn(tx, "sumdoor_jobs", { failing: [secondAccount] });
      const error = await runRecompute(payload, failing.ctx).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ChildWaitFailureError);
      expect(String(error)).toBe(
        `ChildWaitFailureError: Child runs failed for entities: ${secondAccount}`,
      );
      expect(failing.events).toEqual([]);
      expect(failing.logs.at(-1)?.event).toBe("ledger.recompute_base.failed");
      expect(await storedRun(tx, payload.runId)).toEqual({
        ...GBP_TO_EUR,
        status: "failed",
        rowsTotal: 2,
        rowsRecomputed: 1,
      });
      expect(await baseCurrencyOf(tx, space.spaceId)).toBe("GBP");
      const unchanged = atParity("GBP", -1000, "2026-10-30");
      expect(await snapshotsOf(tx, ids)).toEqual([inEur(-1199, "2026-10-30"), unchanged]);

      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      expect(await runRecompute(payload, ctx)).toMatchObject({
        outcome: "redelivered",
        status: "failed",
      });
      const repair = switchOf(space.spaceId, { from: "GBP", to: "GBP" });
      expect((await runRecompute(repair, ctx)).outcome).toBe("completed");
      expect(await snapshotsOf(tx, ids)).toEqual([unchanged, unchanged]);
    });
  });

  test("a row whose amount does not convert fails the run and keeps its snapshot", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const amountMinor = -9_000_000_000_000_000;
      const id = await insertInBase(tx, space, { amountMinor });
      const beside = await insertInBase(tx, space);
      const { ctx, logs } = recomputeRunIn(tx, "sumdoor_jobs");
      const payload = switchOf(space.spaceId, { from: "GBP", to: "JPY" });
      await expect(runRecompute(payload, ctx)).rejects.toThrow(ChildWaitFailureError);
      expect(logs[0]).toEqual({
        event: "ledger.recompute_base_account.failed",
        ids: { runId: payload.runId, accountId: space.accountId, recomputed: 1, failed: [id] },
      });
      expect(await storedSnapshot(tx, id)).toEqual(atParity("GBP", amountMinor, "2026-10-30"));
      expect((await storedSnapshot(tx, beside))?.baseCurrency).toBe("JPY");
      expect(await baseCurrencyOf(tx, space.spaceId)).toBe("GBP");
    });
  });

  test("a run that a crash left open ends as failed when the next switch starts, and its late child stops", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const id = await insertInBase(tx, space);
      const crashed = crypto.randomUUID();
      const at = sql`now() - make_interval(mins => ${STALE_RUN_MINUTES + 1})`;
      await tx.insert(baseCurrencyRuns).values({
        id: crashed,
        spaceId: space.spaceId,
        fromCurrency: "GBP",
        toCurrency: "USD",
        startedAt: at,
        progressedAt: at,
      });
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      const next = switchOf(space.spaceId, GBP_TO_EUR);
      expect((await runRecompute(next, ctx)).outcome).toBe("completed");
      expect((await storedRun(tx, crashed))?.status).toBe("failed");
      await expect(
        runRecomputeAccount({ runId: crashed, accountId: space.accountId }, ctx),
      ).rejects.toThrow(RecomputeRunEndedError);
      expect(await storedSnapshot(tx, id)).toEqual(inEur(-1199, "2026-10-30"));
    });
  });

  test("a run that the failure hook ended before its last transaction does not switch the Space", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const id = await insertInBase(tx, space);
      const payload = switchOf(space.spaceId, GBP_TO_EUR);
      const hook = recomputeRunIn(tx, "sumdoor_jobs");
      const { ctx, events } = recomputeRunIn(tx, "sumdoor_jobs", {
        beforeEnd: () => endUnfinishedRun(payload, hook.ctx),
      });
      await expect(runRecompute(payload, ctx)).rejects.toThrow(RecomputeRunEndedError);
      expect(events).toEqual([]);
      expect((await storedRun(tx, payload.runId))?.status).toBe("failed");
      expect(await baseCurrencyOf(tx, space.spaceId)).toBe("GBP");

      const repair = switchOf(space.spaceId, { from: "GBP", to: "GBP" });
      await runRecompute(repair, hook.ctx);
      await endUnfinishedRun(repair, hook.ctx);
      expect((await storedRun(tx, repair.runId))?.status).toBe("completed");
      expect(await storedSnapshot(tx, id)).toEqual(atParity("GBP", -1000, "2026-10-30"));
    });
  });

  test("[control:B12-S3-PROGRESS] a second attempt of one child counts no row twice", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { spaceId, accountId } = space;
      const ids = [
        await insertInBase(tx, space),
        await insertInBase(tx, space, { bookedDate: "2026-10-29" }),
        await insertInBase(tx, space, { authorizedDate: "2026-10-29" }),
        await insertInBase(tx, space, { removedAt: "2026-10-31T00:00:00Z" }),
        await insertInBase(tx, space, { bookedDate: "2026-11-01" }),
      ];
      const locked = await insertInBase(tx, space, { lockedFields: ["fx_rate"] });
      const runId = crypto.randomUUID();
      await insertOpenBaseCurrencyRun(tx, { id: runId, spaceId, ...GBP_TO_EUR, rowsTotal: 10 });
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      for (const attempt of [1, 2]) {
        expect(await runRecomputeAccount({ runId, accountId }, ctx)).toEqual({
          runId,
          accountId,
          recomputed: 5,
        });
        expect([attempt, (await storedRun(tx, runId))?.rowsRecomputed]).toEqual([attempt, 5]);
      }
      expect(await snapshotsOf(tx, [...ids, locked])).toEqual([
        inEur(-1199, "2026-10-30"),
        inEur(-1196, "2026-10-29"),
        inEur(-1196, "2026-10-29"),
        inEur(-1199, "2026-10-30"),
        NO_SNAPSHOT,
        atParity("GBP", -1000, "2026-10-30"),
      ]);
    });
  });

  test("a cancelled run stops before its next chunk and ends as failed", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { accountId, spaceId } = space;
      const id = await insertInBase(tx, space);
      const payload = switchOf(spaceId, GBP_TO_EUR);
      const cancelled: ExplicitJobContext = {
        ...recomputeRunIn(tx, "sumdoor_jobs").ctx,
        signal: AbortSignal.abort(new Error("cancelled")),
        triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
      };
      await expect(runRecompute(payload, cancelled)).rejects.toThrow("cancelled");
      expect((await storedRun(tx, payload.runId))?.status).toBe("failed");
      await expect(
        runRecomputeAccount({ runId: payload.runId, accountId }, cancelled),
      ).rejects.toThrow("cancelled");
      expect(await storedSnapshot(tx, id)).toEqual(atParity("GBP", -1000, "2026-10-30"));
    });
  });

  test("keeps the first error when the end of the run cannot be written", async () => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const payload = switchOf(spaceId, GBP_TO_EUR);
      const { ctx, logs } = recomputeRunIn(tx, "sumdoor_jobs");
      let lost = false;
      const losing: ExplicitJobContext = {
        ...ctx,
        withTransaction: async (work) => {
          if (lost) throw new Error("the connection is gone");
          return ctx.withTransaction(work);
        },
        triggerChildrenAndWait: async () => {
          lost = true;
          throw new Error("the first error");
        },
      };
      await expect(runRecompute(payload, losing)).rejects.toThrow("the first error");
      expect(logs.at(-1)).toEqual({
        event: "ledger.recompute_base.end_not_written",
        ids: { runId: payload.runId, spaceId },
      });
      expect((await storedRun(tx, payload.runId))?.status).toBe("running");
    });
  });

  test("rows that arrive after the children are converted in the last transaction", async () => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId, accountId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs", {
        beforeEnd: async () => {
          await tx.execute(sql`insert into public.transactions (space_id, account_id, currency,
              booked_date, amount_minor, status, base_amount_minor, base_currency, fx_rate, fx_rate_date)
            select ${spaceId}, ${accountId}, 'GBP', '2026-10-30', -1000, 'posted',
              -1000, 'GBP', 1, '2026-10-30' from generate_series(1, 201)`);
        },
      });
      const payload = switchOf(spaceId, GBP_TO_EUR);
      expect(await runRecompute(payload, ctx)).toMatchObject({ rowsRecomputed: 201 });
      expect(await storedRun(tx, payload.runId)).toMatchObject({
        rowsTotal: 0,
        rowsRecomputed: 201,
      });
      const rows = await tx
        .select({
          baseAmountMinor: transactions.baseAmountMinor,
          baseCurrency: transactions.baseCurrency,
          fxRate: transactions.fxRate,
          fxRateDate: transactions.fxRateDate,
        })
        .from(transactions)
        .where(eq(transactions.spaceId, spaceId));
      expect(rows).toEqual(Array.from({ length: 201 }, () => inEur(-1199, "2026-10-30")));
    });
  }, 30_000);
});

describe("[control:B12-S3-STALE-RUN] ledger.recompute_base: a run with no progress for 30 minutes", () => {
  test("a run that reads as failed before its last transaction does not switch the Space", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { spaceId } = space;
      await insertInBase(tx, space);
      const payload = switchOf(spaceId, GBP_TO_EUR);
      const { ctx, events } = recomputeRunIn(tx, "sumdoor_jobs", {
        beforeEnd: async () => {
          expect((await baseCurrencyRun(tx, spaceId))?.status).toBe("running");
          await lastProgressed(tx, payload.runId, STALE_RUN_MINUTES + 1);
          expect((await baseCurrencyRun(tx, spaceId))?.status).toBe("failed");
        },
      });
      const outcome = await runRecompute(payload, ctx).catch((error: unknown) => error);
      expect(await baseCurrencyOf(tx, spaceId)).toBe("GBP");
      expect((await storedRun(tx, payload.runId))?.status).toBe("failed");
      expect(outcome).toBeInstanceOf(RecomputeRunEndedError);
      expect(events).toEqual([]);
    });
  });

  test("a late child of a run that reads as failed converts no row, and the run still reads as failed", async () => {
    await stores.withRolledBack(async (tx) => {
      const space = await mintSpaceWithAccount(tx, "GBP", "GBP");
      const { spaceId, accountId } = space;
      const id = await insertInBase(tx, space);
      const runId = crypto.randomUUID();
      await insertOpenBaseCurrencyRun(tx, { id: runId, spaceId, ...GBP_TO_EUR, rowsTotal: 1 });
      await lastProgressed(tx, runId, STALE_RUN_MINUTES + 1);
      const { ctx } = recomputeRunIn(tx, "sumdoor_jobs");
      const late = runRecomputeAccount({ runId, accountId }, ctx);
      const outcome = await late.catch((error: unknown) => error);
      expect(await storedSnapshot(tx, id)).toEqual(atParity("GBP", -1000, "2026-10-30"));
      expect((await baseCurrencyRun(tx, spaceId))?.status).toBe("failed");
      expect(outcome).toBeInstanceOf(RecomputeRunEndedError);
    });
  });
});
