import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { transactions } from "@sumdoor/db";
import { joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import {
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import { eq, sql } from "drizzle-orm";

import { userPrincipal } from "../../../__tests__/harness";
import { rlsContextStatement } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";
import { type FxStores, openFxStores } from "../../fx/__tests__/fx-store";
import {
  fillAbsentSnapshots,
  resnapshotTransactions,
  snapshotBase,
  snapshotBaseOfRows,
  type SnapshotRow,
} from "../fx";
import { insertRow, mintAccount, mintSpace, NO_SNAPSHOT, storedSnapshot } from "./snapshot-fixture";

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterAll(async () => {
  await stores.close();
});

async function withRates(run: (tx: Transaction) => Promise<void>): Promise<void> {
  await stores.withRolledBack(async (tx) => {
    await tx.execute(sql`delete from public.fx_rates`);
    await tx.execute(sql`insert into public.fx_rates (date, base, quote, rate, provider) values
      ('2026-10-29', 'EUR', 'GBP', 0.855, 'ecb'), ('2026-10-29', 'EUR', 'JPY', 171, 'ecb'),
      ('2026-10-30', 'EUR', 'GBP', 0.8, 'ecb'), ('2026-10-30', 'EUR', 'JPY', 160, 'ecb'),
      ('2026-10-30', 'EUR', 'USD', 1.25, 'ecb'), ('2026-10-30', 'EUR', 'CHF', 1.25, 'ecb'),
      ('2026-10-30', 'EUR', 'KWD', 0.4, 'ecb'),
      ('2026-10-31', 'EUR', 'GBP', 0.8, 'ecb-carry')`);
    await run(tx);
  });
}

const booked = (currency: string, amountMinor: number | null, bookedDate: string): SnapshotRow => ({
  amountMinor,
  currency,
  bookedDate,
  authorizedDate: null,
});

const inGbp = (baseAmountMinor: number, fxRate: string, fxRateDate: string) => ({
  baseAmountMinor,
  baseCurrency: "GBP",
  fxRate,
  fxRateDate,
});

const MIXED: readonly SnapshotRow[] = [
  booked("JPY", 1, "2026-10-30"),
  booked("JPY", 3, "2026-10-30"),
  booked("EUR", 100, "2026-10-29"),
  booked("USD", -2500, "2026-10-30"),
  booked("USD", -2500, "2026-10-29"),
  booked("KWD", 1000, "2026-10-30"),
  booked("GBP", -999, "1990-01-01"),
  booked("EUR", 5000, "2026-10-31"),
  booked("EUR", 5000, "2026-11-01"),
  booked("EUR", null, "2026-10-30"),
  { ...booked("EUR", 100, "2026-10-30"), authorizedDate: "2026-10-29" },
];
const MIXED_IN_GBP = [
  inGbp(0, "0.0050000000", "2026-10-30"),
  inGbp(2, "0.0050000000", "2026-10-30"),
  inGbp(86, "0.8550000000", "2026-10-29"),
  inGbp(-1600, "0.6400000000", "2026-10-30"),
  NO_SNAPSHOT,
  inGbp(200, "2.0000000000", "2026-10-30"),
  inGbp(-999, "1.0000000000", "1990-01-01"),
  inGbp(4000, "0.8000000000", "2026-10-31"),
  NO_SNAPSHOT,
  NO_SNAPSHOT,
  inGbp(86, "0.8550000000", "2026-10-29"),
];

describe("snapshotBaseOfRows (I10, DS-170 (2))", () => {
  test("I10_missing_rate_blocks: gives each row of a list its own snapshot, in the order given, and four nulls where a rate is missing", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      expect(await snapshotBaseOfRows(tx, spaceId, MIXED)).toEqual(MIXED_IN_GBP);
      const alone = [];
      for (const row of MIXED) alone.push(await snapshotBase(tx, spaceId, row));
      expect(alone).toEqual(MIXED_IN_GBP);
      expect(await snapshotBaseOfRows(tx, spaceId, [])).toEqual([]);
    });
  });

  test("reads each rate that the list needs once, and none for a row in the Base currency or with no amount", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      let rateReads = 0;
      const counted = new Proxy(tx, {
        get: (target, key) => {
          if (key === "execute") rateReads += 1;
          const value: unknown = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await snapshotBaseOfRows(counted, spaceId, [...MIXED, ...MIXED]);
      expect(rateReads).toBe(7);
    });
  });

  test("I10_missing_rate_blocks: equal published rates give a rate of exactly 1, and one missing rate gives none", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "CHF");
      const row = booked("USD", 1234, "2026-10-30");
      expect(await snapshotBase(tx, spaceId, row)).toEqual({
        baseAmountMinor: 1234,
        baseCurrency: "CHF",
        fxRate: "1.0000000000",
        fxRateDate: "2026-10-30",
      });
      await tx.execute(sql`delete from public.fx_rates where quote = 'USD'`);
      expect(await snapshotBase(tx, spaceId, row)).toEqual(NO_SNAPSHOT);
    });
  });

  test("converts into a Base currency with no minor unit", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "JPY");
      expect(await snapshotBase(tx, spaceId, booked("GBP", -1050, "2026-10-30"))).toEqual({
        baseAmountMinor: -2100,
        baseCurrency: "JPY",
        fxRate: "200.0000000000",
        fxRateDate: "2026-10-30",
      });
    });
  });

  test("gives none in a Space with no Base currency", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, null);
      expect(
        await snapshotBaseOfRows(tx, spaceId, [
          booked("GBP", 100, "2026-10-30"),
          booked("EUR", 100, "2026-10-30"),
        ]),
      ).toEqual([NO_SNAPSHOT, NO_SNAPSHOT]);
    });
  });

  test("gives a refund the rate and the date of its purchase, and none where the purchase has none", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      const refund = booked("EUR", 300, "2026-10-30");
      expect(
        await snapshotBaseOfRows(tx, spaceId, [
          {
            ...refund,
            purchase: { currency: "EUR", ...inGbp(-855, "0.8550000000", "2026-10-29") },
          },
          { ...refund, purchase: { currency: "EUR", ...NO_SNAPSHOT } },
          refund,
        ]),
      ).toEqual([
        inGbp(256, "0.8550000000", "2026-10-29"),
        NO_SNAPSHOT,
        inGbp(240, "0.8000000000", "2026-10-30"),
      ]);
    });
  });
});

describe("resnapshotTransactions (ADR 0012 D3)", () => {
  test("a posted, a pending, an excluded and a synthetic row each take the snapshot at the generated Effective date", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      const accountId = await mintAccount(tx, spaceId, "EUR");
      const row = { spaceId, accountId, currency: "EUR", authorizedDate: "2026-10-29" };
      const ids = [
        await insertRow(tx, row),
        await insertRow(tx, { ...row, status: "pending" }),
        await insertRow(tx, { ...row, status: "excluded" }),
        await insertRow(tx, { ...row, synthetic: true }),
      ] as const;
      const events = await resnapshotTransactions(tx, spaceId, ids);
      expect(events.map(({ payload }) => payload.transactionId)).toEqual([...ids].sort());
      for (const id of ids) {
        expect(await storedSnapshot(tx, id)).toEqual(inGbp(-855, "0.8550000000", "2026-10-29"));
        const [stored] = await tx
          .select({ effectiveDate: transactions.effectiveDate })
          .from(transactions)
          .where(eq(transactions.id, id));
        expect(stored?.effectiveDate).toBe("2026-10-29");
      }
      expect(await resnapshotTransactions(tx, spaceId, ids)).toEqual([]);
    });
  });

  test("a hidden row has a snapshot to insert, and takes it again after a change of its amount", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      const accountId = await mintAccount(tx, spaceId, "EUR");
      const row = booked("EUR", -1000, "2026-10-30");
      const snapshot = await snapshotBase(tx, spaceId, row);
      const id = await insertRow(tx, {
        spaceId,
        accountId,
        currency: "EUR",
        removedAt: "2026-10-31T00:00:00Z",
        ...snapshot,
      });
      expect(await storedSnapshot(tx, id)).toEqual(inGbp(-800, "0.8000000000", "2026-10-30"));
      await tx.update(transactions).set({ amountMinor: -2000 }).where(eq(transactions.id, id));
      expect(await resnapshotTransactions(tx, spaceId, [id])).toHaveLength(1);
      expect(await storedSnapshot(tx, id)).toEqual(inGbp(-1600, "0.8000000000", "2026-10-30"));
    });
  });

  test("refuses an id that the Space does not hold", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      const id = crypto.randomUUID();
      await expect(resnapshotTransactions(tx, spaceId, [id])).rejects.toThrow(
        `the Space has no Transaction ${id}`,
      );
    });
  });

  test("a row whose new date has no rate loses its earlier snapshot whole", async () => {
    await withRates(async (tx) => {
      const { spaceId } = await mintSpace(tx, "GBP");
      const accountId = await mintAccount(tx, spaceId, "EUR");
      const id = await insertRow(tx, {
        spaceId,
        accountId,
        currency: "EUR",
        ...inGbp(-800, "0.8000000000", "2026-10-30"),
      });
      await updateTransactions(tx, spaceId, {
        ids: [id],
        actor: "system",
        patch: { bookedDate: "2026-11-02" },
      });
      await resnapshotTransactions(tx, spaceId, [id]);
      expect(await storedSnapshot(tx, id)).toEqual(NO_SNAPSHOT);
    });
  });
});

async function pendingRow(tx: Transaction, lockedFields: string[]) {
  const { spaceId } = await mintSpace(tx, "GBP");
  const accountId = await mintAccount(tx, spaceId, "EUR");
  const id = await insertRow(tx, {
    spaceId,
    accountId,
    currency: "EUR",
    status: "pending",
    bookedDate: "2026-10-29",
    lockedFields,
    ...inGbp(-855, "0.8550000000", "2026-10-29"),
  });
  return { spaceId, id };
}

async function post(tx: Transaction, spaceId: string, id: string) {
  const posted = await updateTransactions(tx, spaceId, {
    ids: [id],
    actor: "system",
    fingerprint: null,
    patch: { status: "posted", bookedDate: "2026-10-30", amountMinor: -2000 },
  });
  return joinTransactionUpdatedEvents([
    ...posted.events,
    ...(await resnapshotTransactions(tx, spaceId, [id])),
  ]);
}

describe("[control:B12-S2-LOCKED-SNAPSHOT] I5_locked_fields_survive: the new snapshot of a row that posts", () => {
  test("takes the new amount at the rate of the new Effective date, in one event with the change", async () => {
    await withRates(async (tx) => {
      const { spaceId, id } = await pendingRow(tx, []);
      const events = await post(tx, spaceId, id);
      expect(await storedSnapshot(tx, id)).toEqual(inGbp(-1600, "0.8000000000", "2026-10-30"));
      expect(events.map(({ event, payload }) => [event, payload.diff])).toEqual([
        [
          "transaction.updated",
          [
            { field: "booked_date", old: "2026-10-29", new: "2026-10-30" },
            { field: "amount_minor", old: -1000, new: -2000 },
            { field: "status", old: "pending", new: "posted" },
            { field: "base_amount_minor", old: -855, new: -1600 },
            { field: "fx_rate", old: "0.8550000000", new: "0.8000000000" },
            { field: "fx_rate_date", old: "2026-10-29", new: "2026-10-30" },
          ],
        ],
      ]);
    });
  });

  test("takes a new amount at the same date again", async () => {
    await withRates(async (tx) => {
      const { spaceId, id } = await pendingRow(tx, []);
      await updateTransactions(tx, spaceId, {
        ids: [id],
        actor: "system",
        fingerprint: null,
        patch: { amountMinor: -300 },
      });
      await resnapshotTransactions(tx, spaceId, [id]);
      expect(await storedSnapshot(tx, id)).toEqual(inGbp(-256, "0.8550000000", "2026-10-29"));
    });
  });

  test.each([...TRANSACTION_FX_SNAPSHOT_COLUMNS])(
    "keeps all four columns while the User holds a lock on %s",
    async (column) => {
      await withRates(async (tx) => {
        const { spaceId, id } = await pendingRow(tx, [column]);
        const events = await post(tx, spaceId, id);
        expect(await storedSnapshot(tx, id)).toEqual(inGbp(-855, "0.8550000000", "2026-10-29"));
        expect(events).toHaveLength(1);
        expect(events[0]?.payload.diff).toHaveLength(3);
        expect(await resnapshotTransactions(tx, spaceId, [id])).toEqual([]);
      });
    },
  );
});

describe("[control:B12-S2-LOCKED-SNAPSHOT] a locked row whose amount in the Base currency is out of range", () => {
  async function lockedRowInJpy(tx: Transaction, column: string) {
    const { spaceId } = await mintSpace(tx, "JPY");
    const row = { spaceId, accountId: await mintAccount(tx, spaceId, "GBP"), currency: "GBP" };
    const locked = await insertRow(tx, {
      ...row,
      amountMinor: -9_000_000_000_000_000,
      lockedFields: [column],
    });
    return { spaceId, locked, beside: await insertRow(tx, row) };
  }

  const besideInJpy = {
    baseAmountMinor: -2000,
    baseCurrency: "JPY",
    fxRate: "200.0000000000",
    fxRateDate: "2026-10-30",
  };

  test.each([...TRANSACTION_FX_SNAPSHOT_COLUMNS])(
    "fillAbsentSnapshots skips it while the User holds a lock on %s, and fills the row beside it",
    async (column) => {
      await withRates(async (tx) => {
        const { spaceId, locked, beside } = await lockedRowInJpy(tx, column);
        const { events, unconvertibleIds } = await fillAbsentSnapshots(tx, spaceId, [
          locked,
          beside,
        ]);
        expect(unconvertibleIds).toEqual([]);
        expect(events.map(({ payload }) => payload.transactionId)).toEqual([beside]);
        expect(await storedSnapshot(tx, locked)).toEqual(NO_SNAPSHOT);
        expect(await storedSnapshot(tx, beside)).toEqual(besideInJpy);
      });
    },
  );

  test.each([...TRANSACTION_FX_SNAPSHOT_COLUMNS])(
    "resnapshotTransactions skips it while the User holds a lock on %s, and writes the row beside it",
    async (column) => {
      await withRates(async (tx) => {
        const { spaceId, locked, beside } = await lockedRowInJpy(tx, column);
        const events = await resnapshotTransactions(tx, spaceId, [locked, beside]);
        expect(events.map(({ payload }) => payload.transactionId)).toEqual([beside]);
        expect(await storedSnapshot(tx, locked)).toEqual(NO_SNAPSHOT);
        expect(await storedSnapshot(tx, beside)).toEqual(besideInJpy);
      });
    },
  );
});

describe("the snapshot columns per persona (ADR 0009 D1)", () => {
  test("the owner takes a snapshot again, and another User neither reads nor changes the row", async () => {
    await withRates(async (tx) => {
      const mine = await mintSpace(tx, "GBP");
      const theirs = await mintSpace(tx, "GBP");
      const accountId = await mintAccount(tx, mine.spaceId, "EUR");
      const id = await insertRow(tx, { spaceId: mine.spaceId, accountId, currency: "EUR" });
      const row = booked("EUR", -1000, "2026-10-30");

      await tx.execute(rlsContextStatement(userPrincipal(theirs.userId, theirs.spaceId)));
      expect(await fillAbsentSnapshots(tx, mine.spaceId, [id])).toEqual({
        events: [],
        unconvertibleIds: [],
      });
      expect(await snapshotBase(tx, mine.spaceId, row)).toEqual(NO_SNAPSHOT);
      await expect(resnapshotTransactions(tx, mine.spaceId, [id])).rejects.toThrow(
        `the Space has no Transaction ${id}`,
      );
      await tx.execute(sql`reset role`);
      expect(await storedSnapshot(tx, id)).toEqual(NO_SNAPSHOT);

      await tx.execute(rlsContextStatement(userPrincipal(mine.userId, mine.spaceId)));
      expect(await resnapshotTransactions(tx, mine.spaceId, [id])).toHaveLength(1);
      expect(await storedSnapshot(tx, id)).toEqual(inGbp(-800, "0.8000000000", "2026-10-30"));
      await tx.execute(sql`reset role`);
    });
  });

  test("sumdoor_jobs writes the row it is given and leaves the rows of another Space as they were", async () => {
    await withRates(async (tx) => {
      const [first, second] = [await mintSpace(tx, "GBP"), await mintSpace(tx, "GBP")];
      const ids = [];
      for (const { spaceId } of [first, second]) {
        const accountId = await mintAccount(tx, spaceId, "EUR");
        ids.push(await insertRow(tx, { spaceId, accountId, currency: "EUR" }));
      }
      const [mine = "", theirs = ""] = ids;
      await tx.execute(sql`select set_config('role', 'sumdoor_jobs', true)`);
      expect((await fillAbsentSnapshots(tx, first.spaceId, ids)).events).toHaveLength(1);
      expect([await storedSnapshot(tx, mine), await storedSnapshot(tx, theirs)]).toEqual([
        inGbp(-800, "0.8000000000", "2026-10-30"),
        NO_SNAPSHOT,
      ]);
    });
  });
});
