import { afterAll, describe, expect, test } from "bun:test";

import { accountBalancesDaily, accounts, transactions, valuations } from "@sumdoor/db/schema";
import { VALUATION_KINDS, type ValuationKind } from "@sumdoor/db/vocabularies";
import { snapshotKey } from "@sumdoor/ledger/balances";
import { BALANCE_ROLL_FIXTURES } from "@sumdoor/ledger/balances-fixtures";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  asServiceRole,
  loginAs,
  mintUser,
  openDatabase,
  recordTriggers,
  spaceIdOf,
  withPinnedDay,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import {
  createGuardedExplicitContext,
  type ExplicitJobContext,
  type JobLogEntry,
} from "../../jobs/context";
import { createJobDispatcher } from "../../jobs/dispatch";
import { INLINE_BODIES } from "../../jobs/inline-bodies";
import { run, SnapshotBalancesError, snapshotSpace } from "../jobs/snapshot-balances";
import { run as runDaily } from "../jobs/snapshot-balances-daily";
import { revertValuation, setValuation, VALUATION_SET } from "../valuations";

const START = "2026-10-01";
const TODAY = "2026-10-05";
const TASK = "ledger.snapshot_balances";
const TOO_LARGE = Number.MAX_SAFE_INTEGER;
const PAYLOAD = z.object({ spaceId: z.string() });

const database = openDatabase();
const { hooks } = recordTriggers();
const readOnlySpaces = new Set<string>();

afterAll(() => database.$client.end());

type AccountInput = Partial<typeof accounts.$inferInsert>;
type FlowInput = Partial<typeof transactions.$inferInsert>;
type DayInput = Partial<typeof accountBalancesDaily.$inferInsert>;

type Space = {
  readonly spaceId: string;
  readonly logged: readonly JobLogEntry[];
  readonly dispatcher: ReturnType<typeof createJobDispatcher>;
  readonly open: (input?: AccountInput) => Promise<string>;
  readonly change: (accountId: string, change: AccountInput) => Promise<void>;
  readonly value: (
    accountId: string,
    date: string,
    valueMinor: number,
    kind?: ValuationKind,
  ) => Promise<void>;
  readonly flow: (
    accountId: string,
    date: string,
    amountMinor: number,
    row?: FlowInput,
  ) => Promise<string>;
  readonly hold: (
    accountId: string,
    date: string,
    balanceMinor: number,
    row: DayInput,
  ) => Promise<void>;
  readonly roll: (date?: string, idempotencyKey?: string) => Promise<unknown>;
  readonly days: (accountId: string) => Promise<unknown[]>;
  readonly current: (accountId: string) => Promise<number | null | undefined>;
  readonly activities: () => Promise<z.output<typeof ACTIVITY>[]>;
};

const ACTIVITY = z.object({
  band: z.string(),
  priority: z.number(),
  actor_kind: z.string(),
  door: z.string(),
  correlation_id: z.string(),
  dedup_key: z.string(),
  payload: z.unknown(),
  undo: z.unknown(),
});

async function inSpace(work: (space: Space) => Promise<void>): Promise<void> {
  const user = await mintUser(`snapshot-${crypto.randomUUID()}@sumdoor.localhost`);
  try {
    const spaceId = await spaceIdOf(database, user.id);
    const logged: JobLogEntry[] = [];
    const log = (entry: JobLogEntry) => void logged.push(entry);
    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      logger: { info: log, error: log },
      bodies: {
        ...INLINE_BODIES,
        [TASK]: {
          transactionMode: "ambient",
          run: async (payload, ctx) => {
            const { spaceId: rolling } = PAYLOAD.parse(payload);
            if (readOnlySpaces.has(rolling)) {
              await ctx.db.execute(sql`set local transaction read only`);
            }
            return INLINE_BODIES[TASK].run(payload, ctx);
          },
        },
      },
    });
    const write = <T>(run: Parameters<typeof asService<T>>[2]) =>
      asService(database, "read write", run);
    await work({
      spaceId,
      logged,
      dispatcher,
      open: async (input = {}) => {
        const id = crypto.randomUUID();
        await write((tx) =>
          tx.insert(accounts).values({
            id,
            spaceId,
            name: "Rolled",
            kind: "savings",
            classification: "asset",
            currency: "GBP",
            manual: true,
            historyCompleteFrom: START,
            ...input,
          }),
        );
        return id;
      },
      change: async (accountId, change) => {
        await write((tx) => tx.update(accounts).set(change).where(eq(accounts.id, accountId)));
      },
      value: async (accountId, date, valueMinor, kind = "current_anchor") => {
        await write((tx) =>
          tx.insert(valuations).values({
            spaceId,
            accountId,
            date,
            valueMinor,
            currency: "GBP",
            kind,
          }),
        );
      },
      flow: async (accountId, bookedDate, amountMinor, row = {}) => {
        const id = crypto.randomUUID();
        await write((tx) =>
          tx.insert(transactions).values({
            id,
            spaceId,
            accountId,
            bookedDate,
            amountMinor,
            currency: "GBP",
            status: "posted",
            ...row,
          }),
        );
        return id;
      },
      hold: async (accountId, date, balanceMinor, row) => {
        await write((tx) =>
          tx.insert(accountBalancesDaily).values({
            spaceId,
            accountId,
            date,
            balanceMinor,
            currency: "GBP",
            source: "derived",
            ...row,
          }),
        );
      },
      roll: (date = TODAY, idempotencyKey) =>
        dispatcher.dispatchNow(TASK, { spaceId, date }, idempotencyKey ? { idempotencyKey } : {}),
      days: async (accountId) => {
        const rows = await write((tx) =>
          tx
            .select()
            .from(accountBalancesDaily)
            .where(eq(accountBalancesDaily.accountId, accountId))
            .orderBy(asc(accountBalancesDaily.date)),
        );
        return rows.map(({ date, balanceMinor, source }) => [date.slice(5), balanceMinor, source]);
      },
      current: async (accountId) => {
        const [row] = await write((tx) =>
          tx
            .select({ current: accounts.currentMinor })
            .from(accounts)
            .where(eq(accounts.id, accountId)),
        );
        return row?.current;
      },
      activities: async () => {
        const rows = await asServiceRole(
          database,
          sql`select band, priority, actor_kind, door, correlation_id, dedup_key, payload, undo
            from public.activities where space_id = ${spaceId} and type = 'balances_snapshotted'
            order by created_at`,
        );
        return rows.map((row) => ACTIVITY.parse(row));
      },
    });
  } finally {
    readOnlySpaces.clear();
    await user.drop();
  }
}

const failureOf = async (run: Promise<unknown>): Promise<unknown> => {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error("the run did not fail");
};

describe("one run of ledger.snapshot_balances", () => {
  test("I7_balance_roll_forward: writes an asset and a liability from complete history to its date [control:B08-S3-RUN]", async () => {
    await inSpace(async (space) => {
      const asset = await space.open();
      const card = await space.open({ kind: "credit_card", classification: "liability" });
      const unknown = await space.open({ currency: "XXX" });
      for (const accountId of [asset, card]) {
        await space.value(accountId, "2026-10-02", 1_000);
        await space.flow(accountId, "2026-10-02", -50);
        await space.flow(accountId, "2026-10-06", -400, { authorizedDate: "2026-10-04" });
        await space.flow(accountId, "2026-10-04", -7, { synthetic: true });
        const kept = await space.flow(accountId, "2026-10-03", 0);
        for (const hidden of [
          { mergedIntoId: kept },
          { supersededById: kept },
          { removedAt: "2026-10-04T00:00:00Z" },
          { status: "pending" as const },
          { status: "excluded" as const },
          { status: "needs_review" as const },
        ]) {
          await space.flow(accountId, "2026-10-03", 90_000, hidden);
        }
      }
      await space.roll();
      expect(await space.days(asset)).toEqual([
        ["10-01", 1_050, "reverse_derived"],
        ["10-02", 1_000, "valuation"],
        ["10-03", 1_000, "derived"],
        ["10-04", 593, "derived"],
        ["10-05", 593, "derived"],
      ]);
      expect(await space.days(card)).toEqual([
        ["10-01", 950, "reverse_derived"],
        ["10-02", 1_000, "valuation"],
        ["10-03", 1_000, "derived"],
        ["10-04", 1_407, "derived"],
        ["10-05", 1_407, "derived"],
      ]);
      expect(await space.days(unknown)).toEqual([]);
      expect([await space.current(asset), await space.current(card)]).toEqual([593, 1_407]);
    });
  });

  test.each(Object.values(BALANCE_ROLL_FIXTURES))(
    "I7_balance_roll_forward: stores the exported balances of the $classification Account forward from its Valuation and backwards from its current balance [control:B08-S5-I7-RUN]",
    async ({ classification, opening, closing, flows, balances }) => {
      await inSpace(async (space) => {
        const input = { classification, historyCompleteFrom: opening.date };
        const forward = await space.open(input);
        const reverse = await space.open({ ...input, currentMinor: closing.amountMinor });
        await space.value(forward, opening.date, opening.amountMinor);
        for (const accountId of [forward, reverse]) {
          for (const { date, amountMinor } of flows) await space.flow(accountId, date, amountMinor);
        }
        await space.roll(closing.date);
        const stored = (source: string) =>
          balances.map(({ date, amountMinor }) => [date.slice(5), amountMinor, source]);
        const [, ...derived] = stored("derived");
        expect(await space.days(forward)).toEqual([
          [opening.date.slice(5), opening.amountMinor, "valuation"],
          ...derived,
        ]);
        expect(await space.days(reverse)).toEqual(stored("reverse_derived"));
        expect([await space.current(forward), await space.current(reverse)]).toEqual([
          closing.amountMinor,
          closing.amountMinor,
        ]);
      });
    },
  );

  test("[control:B08-S3-IDEMPOTENT] writes nothing new under the same key, or over unchanged rows", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.value(id, START, 10);
      const versions = () =>
        asServiceRole(
          database,
          sql`select date::text, xmin::text from public.account_balances_daily
            where account_id = ${id} order by date`,
        ).then((rows) => [...rows]);
      await space.roll(TODAY, "one");
      const written = await versions();
      expect(written).toHaveLength(5);
      expect(await space.roll(TODAY, "one")).toMatchObject({ deduplicated: true });
      await space.roll(TODAY, "two");
      await space.roll();
      expect(await versions()).toEqual(written);
      expect(await space.activities()).toHaveLength(1);
    });
  });

  test("keeps each provider and adjustment row, and writes a valuation row only where neither stands", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.value(id, "2026-10-01", 100);
      await space.value(id, "2026-10-02", 200);
      await space.hold(id, "2026-10-02", 222, { source: "provider" });
      await space.hold(id, "2026-10-04", 444, { source: "adjustment" });
      await space.roll();
      expect(await space.days(id)).toEqual([
        ["10-01", 100, "valuation"],
        ["10-02", 222, "provider"],
        ["10-03", 222, "derived"],
        ["10-04", 444, "adjustment"],
        ["10-05", 444, "derived"],
      ]);
      expect(await space.current(id)).toBe(200);
    });
  });

  test.each(VALUATION_KINDS)(
    "[control:B08-S3-EACH-KIND] a Valuation of kind %s anchors the Daily balance of its day",
    async (kind) => {
      await inSpace(async (space) => {
        const id = await space.open({ historyCompleteFrom: "2026-10-04" });
        await space.value(id, "2026-10-04", 70, kind);
        await space.roll();
        expect(await space.days(id)).toEqual([
          ["10-04", 70, "valuation"],
          ["10-05", 70, "derived"],
        ]);
      });
    },
  );

  test("[control:B08-S3-CURRENT-ONLY] derives backwards from the current balance of an Account with no Valuation, and leaves that balance", async () => {
    await inSpace(async (space) => {
      const id = await space.open({ currentMinor: 500, historyCompleteFrom: "2026-10-03" });
      await space.flow(id, "2026-10-04", 20);
      await space.roll();
      expect(await space.days(id)).toEqual([
        ["10-03", 480, "reverse_derived"],
        ["10-04", 500, "reverse_derived"],
        ["10-05", 500, "reverse_derived"],
      ]);
      expect(await space.current(id)).toBe(500);
    });
  });

  test("[control:B08-S3-FED] writes the current balance of an Account that a Connection feeds as its provider day, and never changes it", async () => {
    await inSpace(async (space) => {
      const fed = { connectionId: crypto.randomUUID(), manual: false };
      const id = await space.open({ ...fed, currentMinor: 900, historyCompleteFrom: "2026-10-04" });
      const unread = await space.open(fed);
      await space.value(id, "2026-10-04", 1);
      await space.roll();
      expect(await space.days(id)).toEqual([
        ["10-04", 1, "valuation"],
        ["10-05", 900, "provider"],
      ]);
      expect(await space.days(unread)).toEqual([]);
      expect([await space.current(id), await space.current(unread)]).toEqual([900, null]);
    });
  });

  test("gives an Account with no anchor no Daily balance", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.flow(id, START, 5);
      await space.roll();
      expect(await space.days(id)).toEqual([]);
      expect(await space.activities()).toEqual([]);
    });
  });

  test("[control:B08-S3-HISTORY-MOVED] sets the current balance to null and leaves no Daily balance when the only Valuation is before complete history", async () => {
    await inSpace(async (space) => {
      const id = await space.open({ manual: false, historyCompleteFrom: null });
      await space.value(id, "2026-10-01", 100);
      await space.roll();
      expect(await space.current(id)).toBe(100);
      expect(await space.days(id)).toHaveLength(5);
      await space.change(id, { historyCompleteFrom: "2026-10-03" });
      await space.roll();
      expect(await space.current(id)).toBeNull();
      expect(await space.days(id)).toEqual([]);
    });
  });

  test("[control:B08-S3-UNDONE] leaves no rolled day after the inverse of the only Valuation, and keeps the reported ones", async () => {
    await inSpace(async (space) => {
      const id = await space.open({ historyCompleteFrom: null });
      await withPinnedDay(TODAY, async () => {
        const undo = await asService(database, "read write", async (tx) => {
          const input = VALUATION_SET.parse({
            id,
            date: "2026-10-01",
            value: { amountMinor: 100, currency: "GBP" },
            kind: "opening_anchor",
          });
          const written = await setValuation(tx, space.spaceId, input, hooks);
          return written.ok ? written.events[0]?.undo : null;
        });
        await space.roll();
        expect(await space.days(id)).toHaveLength(5);
        await asService(database, "read write", (tx) =>
          revertValuation(tx, space.spaceId, undo, hooks),
        );
      });
      await space.roll();
      expect(await space.current(id)).toBeNull();
      expect(await space.days(id)).toEqual([]);

      await space.value(id, "2026-10-01", 100);
      await space.roll();
      await space.change(id, { historyCompleteFrom: "2026-10-01" });
      await asServiceRole(
        database,
        sql`update public.account_balances_daily set source =
            case when date = '2026-10-02' then 'provider' else 'adjustment' end
          where account_id = ${id} and date in ('2026-10-02', '2026-10-03')`,
      );
      await asServiceRole(database, sql`delete from public.valuations where account_id = ${id}`);
      await space.change(id, { currentMinor: null });
      await space.roll();
      expect(await space.days(id)).toEqual([
        ["10-01", 100, "reverse_derived"],
        ["10-02", 100, "provider"],
        ["10-03", 100, "adjustment"],
        ["10-04", 100, "derived"],
        ["10-05", 100, "derived"],
      ]);
    });
  });

  test("[control:B08-S3-DISABLED] keeps the rows of a disabled Account, sets its current balance, and rolls the days it missed once it is enabled", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.value(id, START, 100);
      await space.roll("2026-10-02");
      const before = await space.days(id);
      await space.change(id, { enabled: false });
      await space.flow(id, "2026-10-02", 11);
      await space.roll();
      expect(await space.days(id)).toEqual(before);
      expect(await space.current(id)).toBe(111);
      await space.change(id, { enabled: true });
      await space.roll();
      expect((await space.days(id)).slice(1)).toEqual([
        ["10-02", 111, "derived"],
        ["10-03", 111, "derived"],
        ["10-04", 111, "derived"],
        ["10-05", 111, "derived"],
      ]);
    });
  });
});

describe("a run with a date before the latest day that the Space holds", () => {
  test("[control:B08-S3-OUT-OF-ORDER] rolls to that latest day, so it deletes no later day and the current balance never goes back", async () => {
    await inSpace(async (space) => {
      const id = await space.open({ historyCompleteFrom: "2026-10-30" });
      await space.value(id, "2026-10-30", 100);
      await space.flow(id, "2026-11-02", 30);
      await space.roll("2026-11-03");
      const rolled = [
        ["10-30", 100, "valuation"],
        ["10-31", 100, "derived"],
        ["11-01", 100, "derived"],
        ["11-02", 130, "derived"],
        ["11-03", 130, "derived"],
      ];
      expect(await space.days(id)).toEqual(rolled);
      await space.roll("2026-10-31");
      expect(await space.days(id)).toEqual(rolled);
      expect(await space.current(id)).toBe(130);
      expect(await space.activities()).toHaveLength(1);

      await space.flow(id, "2026-10-31", 5);
      await space.roll("2026-10-31");
      expect(await space.days(id)).toEqual([
        ["10-30", 100, "valuation"],
        ["10-31", 105, "derived"],
        ["11-01", 105, "derived"],
        ["11-02", 135, "derived"],
        ["11-03", 135, "derived"],
      ]);
      expect(await space.current(id)).toBe(135);
      const [, second] = await space.activities();
      expect(second?.payload).toMatchObject({ date: "2026-10-31" });
    });
  });

  test("rolls to a Valuation that is later than its date, so the current balance is that of the latest one", async () => {
    await inSpace(async (space) => {
      const id = await space.open({ historyCompleteFrom: "2026-10-31" });
      await space.value(id, "2026-10-31", 100);
      await space.value(id, "2026-11-01", 250);
      await space.roll("2026-10-31");
      expect(await space.current(id)).toBe(250);
      expect(await space.days(id)).toEqual([
        ["10-31", 100, "valuation"],
        ["11-01", 250, "valuation"],
      ]);
    });
  });
});

describe("the event of a run", () => {
  test("[control:B08-S3-EVENT] is one audit Activity of the system that names only the Accounts the run wrote", async () => {
    await inSpace(async (space) => {
      const { spaceId } = space;
      const id = await space.open();
      const untouched = await space.open();
      await space.value(id, START, 10);
      await space.value(untouched, START, 10);
      await space.roll(TODAY, "first");
      await space.flow(id, TODAY, 1);
      const key = snapshotKey(spaceId, "second");
      await space.roll(TODAY, key);
      await space.roll(TODAY, key);

      const [first, second, ...rest] = await space.activities();
      expect(rest).toEqual([]);
      expect(first?.payload).toEqual({
        accountIds: [id, untouched].sort(),
        date: TODAY,
        adjustments: [],
      });
      expect(second).toEqual({
        band: "audit",
        priority: 4,
        actor_kind: "system",
        door: "job",
        correlation_id: `inline:${key}`,
        dedup_key: `${spaceId}:${TODAY}:${encodeURIComponent(`inline:${key}`)}`,
        payload: { accountIds: [id], date: TODAY, adjustments: [] },
        undo: null,
      });
    });
  });

  test("a run that only deletes Daily balances leaves one too", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.hold(id, TODAY, 5, { source: "derived" });
      await space.roll();
      expect(await space.days(id)).toEqual([]);
      expect(await space.activities()).toMatchObject([{ payload: { accountIds: [id] } }]);
    });
  });
});

describe("a run that fails", () => {
  test("[control:B08-S3-FAILED-RUN] keeps the earlier rows, names ids and a code only, and a run started again rolls the Space", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.value(id, START, 654_321);
      await space.roll("2026-10-02");
      const before = await space.days(id);

      const key = snapshotKey(space.spaceId, "write");
      readOnlySpaces.add(space.spaceId);
      const error = await failureOf(space.roll(TODAY, key));
      expect(error).toBeInstanceOf(SnapshotBalancesError);
      expect(String(error)).toBe(
        `SnapshotBalancesError: ledger.snapshot_balances failed for Space ${space.spaceId} [25006]`,
      );
      expect(error).not.toHaveProperty("cause");
      expect(space.logged.at(-1)).toEqual({
        event: "ledger.snapshot_balances.failed",
        ids: { spaceId: space.spaceId, date: TODAY, code: "25006" },
      });
      expect(await space.days(id)).toEqual(before);
      expect(await space.activities()).toHaveLength(1);

      readOnlySpaces.delete(space.spaceId);
      expect(await space.roll(TODAY, key)).toMatchObject({ deduplicated: false });
      expect(await space.days(id)).toHaveLength(5);
      expect(JSON.stringify(space.logged)).not.toMatch(/654321|GBP|Rolled/);
    });
  });

  test.each([
    ["an enabled Account whose balance", true, [1]],
    ["a disabled Account whose balance", false, [1]],
    ["an Account whose sum of one day", true, [TOO_LARGE, TOO_LARGE]],
  ])(
    "[control:B08-S3-OVERFLOW] %s leaves the safe integers is reported by its id, and each other Account of the Space is rolled",
    async (_which, enabled, amounts) => {
      await inSpace(async (space) => {
        const broken = await space.open({ enabled });
        const healthy = await space.open();
        await space.value(broken, START, TOO_LARGE);
        for (const amount of amounts) await space.flow(broken, "2026-10-02", amount);
        await space.value(healthy, START, 100);

        await space.roll();
        expect(await space.days(healthy)).toEqual([
          ["10-01", 100, "valuation"],
          ["10-02", 100, "derived"],
          ["10-03", 100, "derived"],
          ["10-04", 100, "derived"],
          ["10-05", 100, "derived"],
        ]);
        expect([await space.current(healthy), await space.current(broken)]).toEqual([100, null]);
        expect(await space.days(broken)).toEqual([]);
        expect(await space.activities()).toMatchObject([{ payload: { accountIds: [healthy] } }]);
        const ids = { spaceId: space.spaceId, date: TODAY };
        expect(space.logged).toEqual([
          {
            event: "ledger.snapshot_balances.account_failed",
            ids: { ...ids, accountId: broken, code: "out_of_range" },
          },
          {
            event: "ledger.snapshot_balances.completed",
            ids: { ...ids, accounts: 1, failed: 1, written: 5, deleted: 0 },
          },
        ]);

        await asServiceRole(
          database,
          sql`delete from public.transactions where account_id = ${broken}`,
        );
        await space.roll();
        expect(await space.current(broken)).toBe(TOO_LARGE);
        expect(await space.days(broken)).toHaveLength(enabled ? 5 : 0);
      });
    },
  );

  test("[control:B08-S3-DATABASE-ERROR] on a database error reports its SQLSTATE and none of the values of the statement", async () => {
    await inSpace(async (space) => {
      const id = await space.open();
      await space.value(id, START, 7_654_321);
      const error = await failureOf(
        asService(database, "read write", async (tx) => {
          await tx.execute(sql`set local transaction read only`);
          await run(
            { spaceId: space.spaceId, date: TODAY },
            {
              db: tx,
              recordEvents: () => {},
              callApi: async () => null,
              log: { info: () => {}, error: () => {} },
              signal: new AbortController().signal,
              triggerTask: async (taskId) => ({ mode: "inline", runId: "none", taskId }),
              triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
            },
          );
        }),
      );
      expect(String(error)).toBe(
        `SnapshotBalancesError: ledger.snapshot_balances failed for Space ${space.spaceId} [25006]`,
      );
      expect(JSON.stringify(error)).not.toContain("7654321");
    });
  });
});

describe("two runs of one Space at once", () => {
  test("[control:B08-S3-SERIAL] the second waits for the first and sees an Account that the first transaction added", async () => {
    await inSpace(async (space) => {
      const { spaceId } = space;
      const accountId = crypto.randomUUID();
      const order: string[] = [];
      const firstHolds = Promise.withResolvers<void>();
      const first = asService(database, "read write", async (tx) => {
        await snapshotSpace(tx, spaceId, TODAY);
        await tx.insert(accounts).values({
          id: accountId,
          spaceId,
          name: "Added",
          kind: "savings",
          classification: "asset",
          currency: "GBP",
          currentMinor: 100,
          historyCompleteFrom: START,
        });
        firstHolds.resolve();
        await Bun.sleep(150);
        order.push("first ends");
      });
      await firstHolds.promise;
      const second = space.roll().then(() => order.push("second ends"));
      await Promise.all([first, second]);
      expect(order).toEqual(["first ends", "second ends"]);
      expect(await space.days(accountId)).toHaveLength(5);
    });
  });
});

test("[control:B08-S3-ROW-LOCK] a write to an Account waits until the run that reads it ends", async () => {
  await inSpace(async (space) => {
    const id = await space.open();
    const rename = () =>
      asService(database, "read write", async (tx) => {
        await tx.execute(sql`select set_config('lock_timeout', '100ms', true)`);
        await tx.update(accounts).set({ name: "Renamed" }).where(eq(accounts.id, id));
      });
    await asService(database, "read write", async (tx) => {
      expect(await snapshotSpace(tx, space.spaceId, TODAY)).toMatchObject({ written: 0 });
      await expect(rename()).rejects.toMatchObject({ cause: { code: "55P03" } });
    });
    await rename();
  });
});

test("[control:B08-S3-BURST] a burst of 20 writes on one Space starts 20 runs, drops none and leaves the Daily balances of the last write", async () => {
  await inSpace(async (space) => {
    const id = await space.open();
    await space.value(id, START, 0);
    await Promise.all(
      Array.from({ length: 20 }, async (_, at) => {
        await space.flow(id, "2026-10-02", 2 ** at);
        await space.roll(TODAY, snapshotKey(space.spaceId, `burst-${at}`));
      }),
    );
    const completed = space.logged.filter(
      ({ event }) => event === "ledger.snapshot_balances.completed",
    );
    expect(completed).toHaveLength(20);
    expect(await space.current(id)).toBe(2 ** 20 - 1);
    expect((await space.days(id)).at(-1)).toEqual(["10-05", 2 ** 20 - 1, "derived"]);
  });
});

describe("ledger.snapshot_balances_daily", () => {
  test("[control:B08-S3-CRON-BATCHES] starts the runs of more than 1,000 Spaces in batches of at most 500, and names a Space that fails in any batch", async () => {
    const maintenance = openDatabase(loginAs("postgres", "postgres"));
    const discard = new Error("discard");
    const batches: string[][] = [];
    const listed: string[] = [];
    const withManySpaces: ExplicitJobContext["withTransaction"] = async (work) => {
      const read: { output?: Awaited<ReturnType<typeof work>> } = {};
      const attempt = maintenance.transaction(async (tx) => {
        await tx.execute(sql`with minted as (
            insert into auth.users (id, email)
            select id, id || '@sumdoor.localhost'
            from (select gen_random_uuid() as id from generate_series(1, 1001)) as ids
            returning id
          ) select count(*) from minted`);
        await tx.execute(sql`insert into public.accounts
            (space_id, name, kind, classification, currency)
          select id, 'Many', 'savings', 'asset', 'GBP' from public.spaces
          where created_at = now()`);
        read.output = await work(tx, () => {});
        throw discard;
      });
      await expect(attempt).rejects.toBe(discard);
      if (read.output === undefined) throw new Error("the work gave no output");
      return read.output;
    };
    const ctx = createGuardedExplicitContext({
      correlationId: "run_snapshot_balances_daily",
      runTransaction: withManySpaces,
      callApi: async () => null,
      log: { info: () => {}, error: ({ ids }) => void listed.push(String(ids?.spaceId)) },
      signal: new AbortController().signal,
      triggerTask: async (taskId) => ({ mode: "inline", runId: "none", taskId }),
      triggerChildrenAndWait: async (children) => {
        const spaceIds = children.map(({ entityId }) => entityId);
        batches.push(spaceIds);
        const failedEntityIds = spaceIds.slice(0, 1);
        return {
          failedEntityIds,
          outcomes: spaceIds.map((entityId) =>
            failedEntityIds.includes(entityId)
              ? { entityId, ok: false, error: "failed" }
              : { entityId, ok: true, output: null, runId: "none" },
          ),
        };
      },
    });
    try {
      const error = await failureOf(withPinnedDay(TODAY, () => runDaily({}, ctx)));
      const sizes = batches.map(({ length }) => length);
      expect(Math.max(...sizes)).toBe(500);
      expect(sizes.length).toBeGreaterThanOrEqual(3);
      expect(batches.flat().length).toBeGreaterThanOrEqual(1_001);
      expect(new Set(batches.flat()).size).toBe(batches.flat().length);
      const firsts = batches.flatMap((batch) => batch.slice(0, 1));
      expect(String(error)).toBe(
        `ChildWaitFailureError: Child runs failed for entities: ${firsts.join(", ")}`,
      );
      expect(listed).toEqual(firsts);
    } finally {
      await maintenance.$client.end();
    }
  });

  test("[control:B08-S3-CRON] starts one run for each Space on the UTC day, isolates the Space that fails and names its id", async () => {
    await inSpace(async (good) => {
      await inSpace(async (bad) => {
        const day = "2026-10-31";
        const id = await good.open({ historyCompleteFrom: day });
        await good.value(id, day, 3);
        const broken = await bad.open({ historyCompleteFrom: "2026-10-30" });
        await bad.value(broken, "2026-10-30", 9);
        readOnlySpaces.add(bad.spaceId);

        const daily = () =>
          withPinnedDay(day, () =>
            good.dispatcher.dispatchNow("ledger.snapshot_balances_daily", {}),
          );
        const error = await failureOf(daily());
        expect(String(error)).toBe(
          `ChildWaitFailureError: Child runs failed for entities: ${bad.spaceId}`,
        );
        expect(good.logged).toContainEqual({
          event: "ledger.snapshot_balances_daily.space_failed",
          ids: { spaceId: bad.spaceId, date: day },
        });
        expect(await good.days(id)).toEqual([["10-31", 3, "valuation"]]);
        expect(await good.activities()).toMatchObject([
          { correlation_id: `inline:ledger.snapshot_balances:${good.spaceId}:${day}` },
        ]);
        expect(await bad.days(broken)).toEqual([]);

        readOnlySpaces.delete(bad.spaceId);
        await daily();
        expect(await bad.days(broken)).toHaveLength(2);
        const completed = good.logged.filter(
          ({ event, ids }) =>
            event === "ledger.snapshot_balances.completed" && ids?.spaceId === good.spaceId,
        );
        expect(completed).toHaveLength(1);
      });
    });
  });
});
