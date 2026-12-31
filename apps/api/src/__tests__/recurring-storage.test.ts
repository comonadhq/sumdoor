import { afterAll, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accounts,
  activities,
  attachments,
  billOccurrences,
  inboxItems,
  merchants,
  recurringEvents,
  recurringRejections,
  recurringSeries,
  transactions,
} from "@sumdoor/db/schema";
import { openOwnerTestDb } from "@sumdoor/db/test/owner";
import { detect, type HistoryRow, type Series } from "@sumdoor/recurring";
import { and, eq, inArray, sql } from "drizzle-orm";

import "../services/emission";
import { proposals } from "../services/enrichment/enrich";
import { enrichmentRows } from "../services/ledger/read-contracts";
import { classifyTransactions } from "../services/ledger/refunds";
import type { DomainEvent } from "../services/notifications/events";
import { defaultActivityRegistry } from "../services/notifications/registry";
import { backfillInvoices } from "../services/recurring/invoices";
import {
  confirmedMembership,
  invoiceFiles,
  recurringMerchantSpaces,
} from "../services/recurring/read-contracts";
import { dismissSeries, members, recordSeries, saveSeries } from "../services/recurring/series";
import { dataOf, openFourDoors } from "./four-doors";
import { openDatabase } from "./harness";

const store = await openOwnerTestDb();
afterAll(() => store.close());
const {
  owner: { spaceId },
  other,
} = await store.seededPersonas();
const uuid = () => crypto.randomUUID();

async function deliver(db: Db, name: string, payload: DomainEvent["payload"], space = spaceId) {
  const handler = defaultActivityRegistry
    .consumersFor(name)
    .find((c) => c.id === "recurring.storage");
  if (handler?.kind !== "inline") throw new Error("Missing Recurring consumer for " + name);
  await handler.run(
    {
      envelope: { spaceId: space, actorKind: "system", door: null, correlationId: uuid() },
      event: { event: name, keyParts: [uuid()], payload },
      idempotencyKey: uuid(),
    },
    {
      transact: (work) => work(db),
      log: { info() {}, error() {} },
      triggerChildrenAndWait: async () => {
        throw new Error("Unexpected task");
      },
    },
  );
}

async function fixture(db: Db, fixtureSpaceId = spaceId) {
  const payer = uuid(),
    second = uuid(),
    target = uuid(),
    another = uuid();
  await db.insert(accounts).values(
    [payer, second, target, another].map((id) => ({
      id,
      spaceId: fixtureSpaceId,
      name: id,
      kind: "checking" as const,
      classification: "asset" as const,
      currency: "EUR",
    })),
  );
  const first = uuid(),
    next = uuid(),
    survivor = uuid(),
    replacement = uuid();
  await db.insert(transactions).values(
    [first, next, survivor, replacement].map((id, i) => ({
      spaceId: fixtureSpaceId,
      id,
      accountId: payer,
      manual: true,
      amountMinor: -500,
      currency: "EUR",
      status: "posted" as const,
      bookedDate: i === 1 ? "2026-02-01" : "2026-01-01",
    })),
  );
  function candidate(targetAccountId: string, accountId = payer): Series {
    return {
      key: first,
      spaceId: fixtureSpaceId,
      direction: "outflow",
      currency: "EUR",
      primaryAccountId: accountId,
      identity: { kind: "target", targetAccountId },
      lastSeen: "2026-02-01",
      nextExpected: "2026-03-01",
      matchRule: {
        targetAccountId,
        accountId,
        amountMinMinor: 375n,
        amountMaxMinor: 625n,
        dayWindow: 4,
      },
      expectedMinor: 500n,
      membershipTolerancePct: 25,
      expectedTolerancePct: 2,
      amountAgnostic: false,
      memberIds: [first, next],
      gaps: [31],
      anchor: 1,
      cadence: "monthly",
      status: "early_detection",
      corroborated: false,
      events: [
        {
          kind: "amount_changed",
          at: "2026-02-01",
          payload: { transactionId: next, from: 450n, to: 500n },
        },
      ],
    };
  }
  return { payer, second, target, another, first, next, survivor, replacement, candidate };
}

test("[control:B20-REFUSAL] a new payer preserves one decision and a different target stays eligible", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, another, second, first, survivor, replacement } = await fixture(db);
    const declined = candidate(target);
    await dismissSeries(db, spaceId, declined);
    await dismissSeries(db, spaceId, candidate(target, second));
    expect(
      await recordSeries(db, spaceId, {
        ...candidate(target, second),
        memberIds: [survivor, replacement],
      }),
    ).toBeNull();
    const rows = await db
      .select()
      .from(recurringRejections)
      .where(eq(recurringRejections.targetAccountId, target));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.accountId).toBe(declined.primaryAccountId);
    const id = await recordSeries(db, spaceId, candidate(another));
    if (!id) throw new Error("Missing second target");
    expect(await recordSeries(db, spaceId, candidate(another))).toBe(id);
    expect(
      await db.select().from(recurringEvents).where(eq(recurringEvents.seriesId, id)),
    ).toHaveLength(1);
    expect(await confirmedMembership(db, spaceId, first)).toBeNull();
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true, importance: "essential" })
      .where(eq(recurringSeries.id, id));
    expect(await confirmedMembership(db, spaceId, first)).toMatchObject({
      importance: "essential",
      userConfirmed: true,
    });
    expect(await confirmedMembership(db, other.spaceId, first)).toBeNull();
    await expect(recordSeries(db, other.spaceId, declined)).rejects.toThrow();
  }));

test.each(["delete", "exclude"])(
  "[control:B20-ELIGIBILITY] transactions.%s and restore refresh the series and dismissal",
  async (operation) => {
    const database = openDatabase();
    const doors = await openFourDoors(database);
    const person = await doors.mintPerson("recurring", { homeCountry: "IE", baseCurrency: "EUR" });
    try {
      const { spaceId, jwt: bearer } = person;
      const db = store.db;
      const { first, next, target, candidate } = await fixture(db, spaceId);
      const row = candidate(target);
      const id = await recordSeries(db, spaceId, row);
      if (!id) throw new Error("Missing Recurring series");
      await dismissSeries(db, spaceId, row);
      const read = async () => {
        const [series] = await db
          .select({
            ids: recurringSeries.memberTransactionIds,
            lastSeen: recurringSeries.lastSeen,
            evidence: recurringSeries.evidenceIds,
            version: sql<string>`xmin::text`,
          })
          .from(recurringSeries)
          .where(eq(recurringSeries.id, id));
        const [refusal] = await db
          .select({
            ids: recurringRejections.memberTransactionIds,
            version: sql<string>`xmin::text`,
          })
          .from(recurringRejections)
          .where(eq(recurringRejections.targetAccountId, target));
        return { series, refusal };
      };
      const before = await read();
      dataOf(
        await doors.call("trpc", {
          bearer,
          procedure: "transactions.update",
          input: { id: first, notes: "Rent" },
        }),
      );
      expect(await read()).toEqual(before);

      const remove = async (transactionId: string) => {
        const ids = [transactionId];
        const request =
          operation === "delete"
            ? { procedure: "transactions.delete", input: { ids } }
            : { procedure: "transactions.exclude", input: { ids, excluded: true } };
        expect(dataOf(await doors.confirmed("trpc", { bearer, ...request }))).toMatchObject({
          count: 1,
        });
      };
      await remove(next);
      const one = await read();
      await remove(first);
      const empty = await read();
      if (operation === "delete") {
        const [activity] = await db
          .select({ id: activities.id })
          .from(activities)
          .where(
            and(
              eq(activities.spaceId, spaceId),
              eq(activities.type, "transaction_updated"),
              sql`${activities.payload}->>'transactionId' = ${next}`,
            ),
          );
        if (!activity) throw new Error("Missing removal Activity");
        dataOf(
          await doors.confirmed("trpc", {
            bearer,
            procedure: "activities.undo",
            input: { id: activity.id },
          }),
        );
      } else {
        dataOf(
          await doors.call("trpc", {
            bearer,
            procedure: "transactions.exclude",
            input: { ids: [next], excluded: false },
          }),
        );
      }
      const restored = await read();
      expect([one, empty, restored].map(({ series }) => series?.lastSeen)).toEqual([
        "2026-01-01",
        null,
        "2026-02-01",
      ]);
      for (const [actual, ids] of [
        [one, [first]],
        [empty, []],
        [restored, [next]],
      ] as const) {
        expect(actual.series?.evidence).toEqual([first, next]);
        expect(actual.series?.ids).toEqual([...ids]);
        expect(actual.refusal?.ids).toEqual([...ids]);
      }
    } finally {
      await person.user.drop();
      await doors.close();
      await database.$client.end();
    }
  },
);

test("[control:B20-RESTORE] restoring a canonical payment finds the original evidence after a merge", () =>
  store.withRolledBackTransaction(async (db) => {
    const { first, next, survivor, target, candidate } = await fixture(db);
    const id = await recordSeries(db, spaceId, candidate(target));
    if (!id) throw new Error("Missing Recurring series");
    await db.update(transactions).set({ mergedIntoId: survivor }).where(eq(transactions.id, first));
    await deliver(db, "duplicate.merged", { loserId: first, canonicalId: survivor });
    for (const status of ["excluded", "posted"] as const) {
      await db.update(transactions).set({ status }).where(eq(transactions.id, survivor));
      await deliver(db, "transaction.updated", {
        transactionId: survivor,
        diff: [{ field: "status", old: status === "posted" ? "excluded" : "posted", new: status }],
        lockedFields: [],
      });
      const [row] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
      expect(row?.evidenceIds).toEqual([first, next]);
      expect(row?.memberTransactionIds).toEqual(status === "posted" ? [survivor, next] : [next]);
    }
  }));

test("[control:B20-HISTORY] supersession, merge, import removal, restore and Undo use current evidence", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, first, next, survivor, replacement } = await fixture(db);
    const row = candidate(target);
    const id = await recordSeries(db, spaceId, row);
    if (!id) throw new Error("Missing series");
    await db.insert(billOccurrences).values({
      spaceId,
      seriesId: id,
      source: "series",
      expectedDate: "2026-01-01",
      expectedMinor: 500,
      currency: "EUR",
      transactionId: first,
      status: "paid",
    });
    await dismissSeries(db, spaceId, row);
    const check = async (expected: string[]) => {
      const [bill] = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.seriesId, id));
      expect(bill).toMatchObject(
        expected[0] === next
          ? { status: "overdue", transactionId: null }
          : { status: "paid", transactionId: expected[0] },
      );
      for (const table of [recurringSeries, recurringRejections]) {
        const rows = await db
          .select({ ids: table.memberTransactionIds })
          .from(table)
          .where(eq(table.targetAccountId, target));
        expect(rows).toEqual([{ ids: expected }]);
      }
    };
    await db.update(transactions).set({ mergedIntoId: survivor }).where(eq(transactions.id, first));
    const move = { canonicalId: survivor, loserId: first };
    await deliver(db, "duplicate.merged", move);
    await check([survivor, next]);
    await deliver(db, "transaction.canonical_moved", { ...move, direction: "forward" });
    await check([survivor, next]);
    await db
      .update(transactions)
      .set({ supersededById: replacement })
      .where(eq(transactions.id, survivor));
    await deliver(db, "transaction.canonical_moved", {
      loserId: survivor,
      canonicalId: replacement,
      direction: "forward",
    });
    await check([replacement, next]);
    const importBatchId = uuid();
    await db
      .update(transactions)
      .set({ removedAt: "2026-03-01" })
      .where(eq(transactions.id, replacement));
    await deliver(db, "import.undone", {
      importBatchId,
      softDeletedIds: [replacement],
      keptForReviewIds: [next],
    });
    await check([next]);
    await db.update(transactions).set({ removedAt: null }).where(eq(transactions.id, replacement));
    await deliver(db, "import.restored", { importBatchId, restoredIds: [replacement] });
    await deliver(db, "import.undone", { importBatchId, softDeletedIds: [replacement] });
    await check([replacement, next]);
    await db.update(transactions).set({ mergedIntoId: null }).where(eq(transactions.id, first));
    await deliver(db, "transaction.canonical_moved", {
      canonicalId: first,
      loserId: survivor,
      direction: "undo",
    });
    await deliver(db, "duplicate.merged", move);
    await check([first, next]);
    expect(id).toBeTruthy();
    expect(await recordSeries(db, spaceId, row)).toBeNull();
  }));

async function merchantStreams(db: Db) {
  const { candidate, target, first, next, survivor, replacement } = await fixture(db);
  const loserId = uuid(),
    winnerId = uuid();
  await db.insert(merchants).values(
    [loserId, winnerId].map((id) => ({
      id,
      canonicalName: id,
      slug: id,
      status: "approved" as const,
    })),
  );
  const base = candidate(target);
  function named(merchantId: string, nameKey: string, memberIds: string[]): Series {
    return {
      ...base,
      memberIds,
      identity: { kind: "merchant", merchantId },
      matchRule: { nameKey, dayWindow: 4, amountMinMinor: 375n, amountMaxMinor: 625n },
    };
  }
  return { loserId, winnerId, named, base, first, next, survivor, replacement };
}

test("a shared name does not make two Merchants share a dismissal", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, base, survivor, replacement } = await merchantStreams(db);
    const alpha = named(loserId, "monthly fee", base.memberIds);
    const beta = named(winnerId, "monthly fee", [survivor, replacement]);
    await dismissSeries(db, spaceId, alpha);
    expect(await recordSeries(db, spaceId, beta)).not.toBeNull();
    await dismissSeries(db, spaceId, beta);
    await dismissSeries(db, spaceId, beta);
    const decisions = await db
      .select()
      .from(recurringRejections)
      .where(inArray(recurringRejections.merchantId, [loserId, winnerId]));
    expect(decisions.map((row) => row.merchantId).sort()).toEqual([loserId, winnerId].sort());
    expect(await recordSeries(db, spaceId, beta)).toBeNull();
  }));

test("merging matching dismissals retains the winner and both sets of evidence on replay", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, first, next, survivor, replacement } =
      await merchantStreams(db);
    const read = () =>
      db
        .select()
        .from(recurringRejections)
        .where(inArray(recurringRejections.merchantId, [loserId, winnerId]));
    await dismissSeries(db, spaceId, named(winnerId, "monthly fee", [survivor, replacement]));
    const [winner] = await read();
    if (!winner) throw new Error("Missing winner dismissal");
    await db.update(transactions).set({ mergedIntoId: survivor }).where(eq(transactions.id, first));
    await dismissSeries(db, spaceId, named(loserId, "monthly fee", [first, next]));
    await db.execute(sql`grant sumdoor_service to postgres with set true, inherit false`);
    await db.execute(sql`set local role sumdoor_service`);
    await deliver(db, "merchant.merged", { loserId, winnerId });
    const merged = await read();
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(winner.id);
    expect(merged[0]?.evidenceIds).toEqual([first, next, survivor, replacement].sort());
    expect(merged[0]?.memberTransactionIds).toEqual([survivor, next, replacement].sort());
    await deliver(db, "merchant.merged", { loserId, winnerId });
    expect(await read()).toEqual(merged);
  }));

test("[control:B20-EMPTY] a merge keeps original evidence when both dismissals have no current members", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, first, next, survivor } = await merchantStreams(db);
    const ids = [first, next, survivor];
    await db
      .update(transactions)
      .set({ removedAt: "2026-03-01" })
      .where(inArray(transactions.id, ids));
    await dismissSeries(db, spaceId, named(loserId, "paper", [first, next]));
    await dismissSeries(db, spaceId, named(winnerId, "paper", [next, survivor]));
    const read = () =>
      db
        .select({
          merchantId: recurringRejections.merchantId,
          evidenceIds: recurringRejections.evidenceIds,
          memberTransactionIds: recurringRejections.memberTransactionIds,
        })
        .from(recurringRejections)
        .where(inArray(recurringRejections.merchantId, [loserId, winnerId]))
        .orderBy(recurringRejections.id);
    const before = await read();
    expect(before).toHaveLength(2);
    await deliver(db, "merchant.merged", { loserId, winnerId }, other.spaceId);
    expect(await read()).toEqual(before);
    await deliver(db, "merchant.merged", { loserId, winnerId });
    expect(await read()).toEqual([
      { merchantId: winnerId, evidenceIds: ids.sort(), memberTransactionIds: [] },
    ]);
  }));

async function thirdPayment(db: Db, proposal: Series): Promise<Series> {
  const third = uuid();
  await db.insert(transactions).values({
    spaceId,
    id: third,
    accountId: proposal.primaryAccountId,
    amountMinor: -500,
    currency: "EUR",
    status: "posted",
    bookedDate: "2026-03-01",
  });
  return {
    ...proposal,
    memberIds: [...proposal.memberIds, third],
    lastSeen: "2026-03-01",
    nextExpected: "2026-04-01",
    status: "mature",
  };
}

async function expectDismissed(db: Db, id: string, proposal: Series) {
  await dismissSeries(db, spaceId, proposal);
  const replay = await recordSeries(db, spaceId, await thirdPayment(db, proposal));
  const [saved] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
  expect({ replay, status: saved?.status }).toEqual({ replay: null, status: "early_detection" });
}

test("[control:B20-DISMISS-WINNER] dismissing the winner after a Merchant merge blocks its third payment", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, base, survivor, replacement } = await merchantStreams(db);
    const winner = named(winnerId, "monthly fee", [survivor, replacement]);
    await dismissSeries(db, spaceId, named(loserId, "monthly fee", base.memberIds));
    const id = await recordSeries(db, spaceId, winner);
    if (!id) throw new Error("Missing winner series");
    await deliver(db, "merchant.merged", { loserId, winnerId });
    await expectDismissed(db, id, winner);
  }));

test("[control:B20-DISMISS-TARGET] a second dismissal blocks the existing series for the same target", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, second, survivor, replacement } = await fixture(db);
    const kept = candidate(target);
    const id = await recordSeries(db, spaceId, kept);
    if (!id) throw new Error("Missing target series");
    await dismissSeries(db, spaceId, {
      ...candidate(target, second),
      memberIds: [survivor, replacement],
    });
    await expectDismissed(db, id, kept);
  }));

test("[control:B20-DISMISS-LOCKED] both locked streams stay dismissed when their Merchant changes", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, base, survivor, replacement } = await merchantStreams(db);
    const second = named(loserId, "paper", [survivor, replacement]);
    const ids = [...base.memberIds, ...second.memberIds];
    await db
      .update(transactions)
      .set({ merchantId: loserId, merchantSource: "user", lockedFields: ["merchant_id"] })
      .where(inArray(transactions.id, ids));
    const first = named(loserId, "paper", base.memberIds);
    await dismissSeries(db, spaceId, first);
    await dismissSeries(db, spaceId, second);
    await deliver(db, "merchant.merged", { loserId, winnerId, skippedTransactionIds: ids });
    expect(await recordSeries(db, spaceId, first)).toBeNull();
    const replay = await recordSeries(db, spaceId, second);
    const inserted = await db
      .select({ id: recurringSeries.id })
      .from(recurringSeries)
      .where(inArray(recurringSeries.merchantId, [loserId, winnerId]));
    expect({ replay, inserted }).toEqual({ replay: null, inserted: [] });
  }));

test.each(["current", "removed"])(
  "[control:B20-DISMISS-UNION] repeated dismissals in either order combine evidence with %s payments",
  (state) =>
    store.withRolledBackTransaction(async (db) => {
      const { candidate, target, another, second, first, next, survivor, replacement } =
        await fixture(db);
      const evidenceIds = [first, next, survivor, replacement].sort();
      await db
        .update(transactions)
        .set({ mergedIntoId: survivor })
        .where(eq(transactions.id, first));
      if (state === "removed")
        await db
          .update(transactions)
          .set({ removedAt: "2026-03-01" })
          .where(inArray(transactions.id, evidenceIds));
      const memberTransactionIds = state === "removed" ? [] : [next, survivor, replacement].sort();
      await db.execute(
        sql`grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false`,
      );
      for (const account of [target, another]) {
        await db.execute(
          account === target
            ? sql`set local role sumdoor_service`
            : sql`set local role sumdoor_jobs`,
        );
        const left = candidate(account);
        const right = { ...candidate(account, second), memberIds: [survivor, replacement] };
        const [initial, later]: [Series, Series] =
          account === target ? [left, right] : [right, left];
        const read = () =>
          db
            .select()
            .from(recurringRejections)
            .where(eq(recurringRejections.targetAccountId, account));
        await dismissSeries(db, spaceId, initial);
        await db
          .update(recurringRejections)
          .set({ at: "2026-02-01" })
          .where(eq(recurringRejections.targetAccountId, account));
        const [original] = await read();
        if (!original) throw new Error("Missing first dismissal");
        await dismissSeries(db, spaceId, later);
        const combined = await read();
        expect(combined).toEqual([{ ...original, evidenceIds, memberTransactionIds }]);
        await dismissSeries(db, spaceId, later);
        await dismissSeries(db, spaceId, initial);
        expect(await read()).toEqual(combined);
      }
    }),
);

test.each(["fallback", "monthly fee"])(
  "[control:B20-WINNER] a merged %s dismissal lets the confirmed winner mature",
  (name) =>
    store.withRolledBackTransaction(async (db) => {
      const { loserId, winnerId, named, base, survivor, replacement } = await merchantStreams(db);
      const key = (merchant: string) => (name === "fallback" ? "merchant:" + merchant : name);
      const old = named(loserId, key(loserId), base.memberIds);
      const kept = named(winnerId, key(winnerId), [survivor, replacement]);
      await dismissSeries(db, spaceId, old);
      const id = await recordSeries(db, spaceId, kept);
      if (!id) throw new Error("Missing winner series");
      await db
        .update(recurringSeries)
        .set({ userConfirmed: true })
        .where(eq(recurringSeries.id, id));
      await deliver(db, "merchant.merged", { loserId, winnerId });
      const mature = await thirdPayment(db, kept);
      expect(await recordSeries(db, spaceId, mature)).toBe(id);
      const [saved] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
      expect(saved).toMatchObject({
        status: "mature",
        userConfirmed: true,
        memberTransactionIds: mature.memberIds,
        lastSeen: "2026-03-01",
        nextExpected: "2026-04-01",
      });
      expect(await recordSeries(db, spaceId, { ...kept, memberIds: old.memberIds })).toBeNull();
    }),
);

test("[control:B20-NEW] a named refusal still blocks a new stream under the winner", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, first, next, survivor, replacement } =
      await merchantStreams(db);
    await dismissSeries(db, spaceId, named(loserId, "monthly fee", [first, next]));
    await deliver(db, "merchant.merged", { loserId, winnerId });
    const fresh = [survivor, replacement];
    expect(await recordSeries(db, spaceId, named(winnerId, "monthly fee", fresh))).toBeNull();
    expect(await recordSeries(db, spaceId, named(winnerId, "paper", fresh))).not.toBeNull();
  }));

test("[control:B20-TARGET-UPDATE] a disjoint dismissal permits an existing target series to advance", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, second, survivor, replacement } = await fixture(db);
    const kept = candidate(target);
    const id = await recordSeries(db, spaceId, kept);
    if (!id) throw new Error("Missing target series");
    await db.update(recurringSeries).set({ userConfirmed: true }).where(eq(recurringSeries.id, id));
    await dismissSeries(db, spaceId, {
      ...candidate(target, second),
      memberIds: [survivor, replacement],
    });
    expect(await recordSeries(db, spaceId, { ...kept, nextExpected: "2026-03-02" })).toBe(id);
    const [saved] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
    expect(saved).toMatchObject({ userConfirmed: true, nextExpected: "2026-03-02" });
    expect(
      await recordSeries(db, spaceId, { ...kept, memberIds: [...kept.memberIds, survivor] }),
    ).toBeNull();
  }));

test("[control:B20-OVERLAP] an existing stream stays dismissed by a shared canonical member alone", () =>
  store.withRolledBackTransaction(async (db) => {
    const { named, winnerId, first, next, survivor, replacement } = await merchantStreams(db);
    const kept = named(winnerId, "paper", [first, next]);
    expect(await recordSeries(db, spaceId, kept)).not.toBeNull();
    await db.update(transactions).set({ mergedIntoId: survivor }).where(eq(transactions.id, first));
    await deliver(db, "duplicate.merged", { loserId: first, canonicalId: survivor });
    const { first: third } = await fixture(db);
    await dismissSeries(db, spaceId, named(winnerId, "paper", [survivor, replacement]));
    expect(await recordSeries(db, spaceId, named(winnerId, "renamed", [next, third]))).toBeNull();
  }));

test("[control:B20-ORIGINAL] a hidden original payment preserves dismissal through Undo and restore", () =>
  store.withRolledBackTransaction(async (db) => {
    const { named, winnerId, first, next, survivor, replacement } = await merchantStreams(db);
    const kept = named(winnerId, "paper", [first, next, survivor]);
    expect(await recordSeries(db, spaceId, kept)).not.toBeNull();
    await dismissSeries(db, spaceId, named(winnerId, "paper", [first, replacement]));
    const importBatchId = uuid();
    await db
      .update(transactions)
      .set({ removedAt: "2026-03-01" })
      .where(eq(transactions.id, first));
    await deliver(db, "import.undone", { importBatchId, softDeletedIds: [first] });
    const replay = named(winnerId, "renamed", [next, survivor]);
    expect(await recordSeries(db, spaceId, replay)).toBeNull();
    await db.update(transactions).set({ removedAt: null }).where(eq(transactions.id, first));
    await deliver(db, "import.restored", { importBatchId, restoredIds: [first] });
    expect(await recordSeries(db, spaceId, kept)).toBeNull();
  }));

test("[control:B20-LOCKED] a named dismissal follows locked Transactions after a Merchant merge", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, first, next } = await merchantStreams(db);
    const ids = [first, next];
    const old = named(loserId, "paper", ids);
    await db
      .update(transactions)
      .set({ merchantId: loserId, merchantSource: "user", lockedFields: ["merchant_id"] })
      .where(inArray(transactions.id, ids));
    await dismissSeries(db, spaceId, old);
    await deliver(db, "merchant.merged", { loserId, winnerId, skippedTransactionIds: ids });
    expect(await recurringMerchantSpaces(db, loserId)).toEqual([]);
    expect(await recurringMerchantSpaces(db, winnerId)).toEqual([spaceId]);
    expect(
      await db
        .select({ merchantId: transactions.merchantId })
        .from(transactions)
        .where(inArray(transactions.id, ids)),
    ).toEqual([{ merchantId: loserId }, { merchantId: loserId }]);
    const replay = await recordSeries(db, spaceId, old);
    const inserted = await db
      .select({ id: recurringSeries.id })
      .from(recurringSeries)
      .where(inArray(recurringSeries.merchantId, [loserId, winnerId]));
    expect({ replay, inserted }).toEqual({ replay: null, inserted: [] });
  }));

test("a dismissed fallback stays dismissed after a Merchant merge and replay", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, base, survivor, replacement } = await merchantStreams(db);
    const old = named(loserId, "merchant:" + loserId, base.memberIds);
    await dismissSeries(db, spaceId, old);
    await deliver(db, "merchant.merged", { loserId, winnerId });
    await deliver(db, "merchant.merged", { loserId, winnerId });
    expect(await recordSeries(db, spaceId, named(winnerId, "new name", base.memberIds))).toBeNull();
    expect(
      await recordSeries(
        db,
        spaceId,
        named(winnerId, "merchant:" + winnerId, [survivor, replacement]),
      ),
    ).toBeNull();
    expect(await recordSeries(db, spaceId, old)).toBeNull();
  }));

test("[control:B20-MERGE] both Merchant series, refusals, locks and confirmation survive a repeat", () =>
  store.withRolledBackTransaction(async (db) => {
    const { loserId, winnerId, named, base, first, survivor, replacement } =
      await merchantStreams(db);
    const old = named(loserId, "paper", base.memberIds);
    const kept = named(winnerId, "paper plus", [survivor, replacement]);
    const one = await recordSeries(db, spaceId, old);
    const two = await recordSeries(db, spaceId, kept);
    if (!one || !two) throw new Error("Missing Merchant streams");
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.id, one));
    await dismissSeries(db, spaceId, old);
    expect(await recurringMerchantSpaces(db, loserId)).toEqual([spaceId]);
    await db
      .update(transactions)
      .set({ merchantId: loserId, merchantSource: "user", lockedFields: ["merchant_id"] })
      .where(eq(transactions.id, first));
    const payload = { loserId, winnerId, skippedTransactionIds: [first] };
    await deliver(db, "merchant.merged", payload, other.spaceId);
    expect(await recurringMerchantSpaces(db, loserId)).toEqual([spaceId]);
    await deliver(db, "merchant.merged", payload);
    await deliver(db, "merchant.merged", payload);
    const rows = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.merchantId, winnerId));
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(
      expect.objectContaining({
        id: one,
        userConfirmed: true,
        memberTransactionIds: old.memberIds,
        matchRule: expect.objectContaining({ name_key: "paper" }),
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        id: two,
        userConfirmed: false,
        memberTransactionIds: kept.memberIds,
      }),
    );
    expect(await recordSeries(db, spaceId, { ...old, identity: kept.identity })).toBeNull();
    expect(await recordSeries(db, spaceId, kept)).toBe(two);
    expect(await recurringMerchantSpaces(db, loserId)).toEqual([]);
    expect(
      await db
        .select({ merchantId: transactions.merchantId })
        .from(transactions)
        .where(eq(transactions.id, first)),
    ).toEqual([{ merchantId: loserId }]);
  }));

test("[control:B20-INVOICE] one occurrence per file across pages, delivery, stale decisions and replay", () =>
  store.withRolledBackTransaction(async (db) => {
    const { first, next } = await fixture(db);
    const ids = Array.from({ length: 101 }, uuid).sort();
    const id = ids.at(-1);
    if (!id) throw new Error("Missing last page");
    const number = uuid();
    await db.insert(inboxItems).values(
      ids.map((inboxItemId) => ({
        id: inboxItemId,
        spaceId,
        source: "upload" as const,
        type: "invoice" as const,
        status: "pending" as const,
        dueDate: "2027-01-01",
        filePaths: [spaceId + "/inbox/" + inboxItemId],
        extracted: { invoiceNumber: number },
      })),
    );
    const extracted = { inboxItemId: id, dueDate: "2027-01-01", type: "invoice" };
    const read = () => db.select().from(billOccurrences).where(eq(billOccurrences.inboxItemId, id));
    await deliver(db, "receipt.extracted", extracted, other.spaceId);
    expect(await read()).toEqual([]);
    await deliver(db, "receipt.extracted", extracted);
    expect(await read()).toMatchObject([
      { status: "expected", expectedMinor: null, currency: null },
    ]);
    await backfillInvoices(db, spaceId);
    expect(
      await db.select().from(billOccurrences).where(inArray(billOccurrences.inboxItemId, ids)),
    ).toHaveLength(101);
    expect(await invoiceFiles(db, spaceId, id)).toEqual(ids);
    expect(await invoiceFiles(db, other.spaceId, id)).toEqual([]);
    const attachmentId = uuid();
    const decision = { inboxItemId: id, transactionId: first, attachmentId };
    await deliver(db, "receipt.match_confirmed", decision);
    expect(await read()).toMatchObject([{ status: "expected" }]);
    await db.insert(attachments).values({
      id: attachmentId,
      spaceId,
      inboxItemId: id,
      transactionId: first,
      kind: "invoice",
      path: spaceId + "/inbox/" + id,
    });
    await deliver(db, "receipt.match_confirmed", decision);
    const paid = await read();
    expect(paid).toMatchObject([{ status: "paid", transactionId: first }]);
    await backfillInvoices(db, spaceId);
    await deliver(db, "receipt.extracted", extracted);
    expect(await read()).toEqual(paid);
    await db
      .update(attachments)
      .set({ transactionId: next })
      .where(eq(attachments.id, attachmentId));
    await deliver(db, "transaction.canonical_moved", {
      canonicalId: next,
      loserId: first,
      direction: "forward",
    });
    expect(await read()).toMatchObject([{ status: "paid", transactionId: next }]);
    await deliver(db, "receipt.unmatched", decision);
    expect(await read()).toMatchObject([{ status: "paid", transactionId: next }]);
    await db.delete(attachments).where(eq(attachments.id, attachmentId));
    await deliver(db, "receipt.unmatched", decision);
    expect(await read()).toMatchObject([{ status: "paid", transactionId: next }]);
    await deliver(db, "receipt.unmatched", { ...decision, transactionId: next });
    await deliver(db, "receipt.match_confirmed", decision);
    expect(await read()).toMatchObject([{ status: "expected", transactionId: null }]);
    await db
      .update(billOccurrences)
      .set({ status: "paid" })
      .where(eq(billOccurrences.inboxItemId, id));
    await backfillInvoices(db, spaceId);
    expect(await read()).toMatchObject([{ status: "paid", transactionId: null }]);
  }));

test("[control:B20-SIGNAL] Ledger and Enrichment read confirmed membership and preserve Kind", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, first } = await fixture(db);
    const id = await recordSeries(db, spaceId, candidate(target));
    if (!id) throw new Error("Missing Recurring series");
    await db
      .update(recurringSeries)
      .set({ importance: "subscription" })
      .where(eq(recurringSeries.id, id));
    for (const confirmed of [false, true]) {
      await db
        .update(recurringSeries)
        .set({ userConfirmed: confirmed })
        .where(eq(recurringSeries.id, id));
      const flowType = confirmed ? "essential_regular" : "uncategorised";
      const [expected] = await enrichmentRows(db, spaceId, { transactionId: first });
      if (!expected) throw new Error("Missing Transaction");
      const [proposal] = await proposals(db, spaceId, [{ expected, patch: {} }]);
      expect(proposal?.flowFor(null)).toBe(flowType);
      await classifyTransactions(db, spaceId, [first]);
      const [row] = await db.select().from(transactions).where(eq(transactions.id, first));
      expect(row).toMatchObject({ kind: "standard", flowType });
    }
  }));

test("[control:B20-REGISTRY] the invoice payment and new series have audit registrations", () => {
  for (const [name, type] of [
    ["bill.paid", "bill_paid"],
    ["series.detected", "series_detected"],
  ] as const)
    expect(defaultActivityRegistry.get(name)?.activities).toEqual([
      { type, band: "audit", priority: 4 },
    ]);
});

test("[control:B20-MEMBERS] projection removes hidden and repeated IDs without changing history", () => {
  const original = ["old", "winner", "removed", "next", "old"];
  const winner = { id: "winner", effectiveDate: "2026-02-01", amountMinor: -50_000n };
  const canonical = new Map([
    ["old", winner],
    ["winner", winner],
    ["next", { id: "next", effectiveDate: "2026-01-01", amountMinor: -50_000n }],
    ["zero", { id: "zero", effectiveDate: "2026-03-01", amountMinor: 0n }],
  ]);
  const active = members(original, canonical, "outflow");
  expect(active).toEqual({
    memberTransactionIds: ["winner", "next"],
    dates: ["2026-01-01", "2026-02-01"],
    lastSeen: "2026-02-01",
  });
  expect(members(active.memberTransactionIds, canonical, "outflow")).toEqual(active);
  expect(members([...original, "zero"], canonical, "outflow")).toEqual(active);
  expect(members([...original, "zero"], canonical, "inflow")).toEqual({
    memberTransactionIds: [],
    dates: [],
    lastSeen: null,
  });
  expect(original).toEqual(["old", "winner", "removed", "next", "old"]);
  expect(members(original, new Map(), "outflow")).toEqual({
    memberTransactionIds: [],
    dates: [],
    lastSeen: null,
  });
});

async function monthlyDetection(db: Db, survivorDate: string) {
  const { payer, target, first, next, survivor } = await fixture(db);
  await db
    .update(transactions)
    .set({ bookedDate: survivorDate })
    .where(eq(transactions.id, survivor));
  const history: HistoryRow[] = [
    { id: survivor, bookedDate: survivorDate },
    { id: first, bookedDate: "2026-01-01" },
    { id: next, bookedDate: "2026-02-01" },
  ].map((payment) => ({
    ...payment,
    spaceId,
    accountId: payer,
    currency: "EUR",
    amountMinor: -500n,
    authorizedDate: null,
    merchantId: null,
    nameKey: null,
    status: "posted",
    synthetic: false,
    leg: "debit",
    targetAccountId: target,
  }));
  function detection(asOf: string) {
    const [series] = detect({ history, asOf });
    if (!series) throw new Error("Missing detection");
    return series;
  }
  return { target, detection };
}

test("a mute takes precedence over a stale proposal with a late payment", () =>
  store.withRolledBackTransaction(async (db) => {
    const { detection } = await monthlyDetection(db, "2026-04-01");
    const id = await recordSeries(db, spaceId, detection("2026-02-01"));
    if (!id) throw new Error("Missing Recurring series");
    const proposal = detection("2026-04-01");
    expect(proposal.events.map((e) => e.kind)).toEqual([
      "missed",
      "tombstoned",
      "resumed",
      "matured",
    ]);
    await db.update(recurringSeries).set({ status: "muted" }).where(eq(recurringSeries.id, id));
    const result = await saveSeries(db, spaceId, proposal);
    const stored = await db
      .select({ kind: recurringEvents.kind })
      .from(recurringEvents)
      .where(eq(recurringEvents.seriesId, id));
    expect({
      status: result?.change?.saved.status,
      transitions: result?.change?.transitions.map((e) => e.kind),
      stored: stored.map((e) => e.kind),
    }).toEqual({ status: "muted", transitions: ["matured"], stored: ["matured"] });
  }));

test.each(["missed", "tombstoned"])(
  "[control:B20-LIFECYCLE] only new evidence can resume a %s payment",
  (stage) =>
    store.withRolledBackTransaction(async (db) => {
      const { target, detection } = await monthlyDetection(db, "2025-12-01");
      const mature = detection("2026-03-01");
      const missed = detection("2026-03-10");
      const early: Series = { ...mature, status: "early_detection", events: [] };
      const id = await recordSeries(db, spaceId, early);
      if (!id) throw new Error("Missing Recurring series");
      async function record(proposal: Series) {
        expect(await recordSeries(db, spaceId, proposal)).toBe(id);
        const [row] = await db
          .select()
          .from(recurringSeries)
          .where(eq(recurringSeries.targetAccountId, target));
        return row;
      }
      expect((await record(mature))?.status).toBe("mature");
      expect((await record(missed))?.status).toBe("mature");
      if (stage === "tombstoned") {
        expect((await record(detection("2026-03-20")))?.status).toBe("tombstoned");
      }
      const status = stage === "missed" ? "mature" : "tombstoned";
      for (const replay of [mature, missed, early]) {
        expect((await record(replay))?.status).toBe(status);
      }
      const events = await db
        .select({ kind: recurringEvents.kind })
        .from(recurringEvents)
        .where(eq(recurringEvents.seriesId, id))
        .orderBy(recurringEvents.at);
      expect(events.map((event) => event.kind)).toEqual(
        stage === "missed" ? ["matured", "missed"] : ["matured", "missed", "tombstoned"],
      );
      const paid = await thirdPayment(db, mature);
      expect(await record(paid)).toMatchObject({
        status: "mature",
        memberTransactionIds: paid.memberIds,
        lastSeen: "2026-03-01",
      });
    }),
);

test("[control:B20-REPLAY] an older detection cannot shorten history or replace a newer payment", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, second, replacement, first, next } = await fixture(db);
    const earlier = candidate(target);
    await db
      .update(transactions)
      .set({ bookedDate: "2026-03-01" })
      .where(eq(transactions.id, replacement));
    const id = await recordSeries(db, spaceId, earlier);
    if (!id) throw new Error("Missing Recurring series");
    const newer: Series = {
      ...candidate(target, second),
      memberIds: [first, next, replacement],
      status: "mature",
      lastSeen: "2026-03-01",
      nextExpected: "2026-04-01",
      expectedMinor: 510n,
    };
    expect(await recordSeries(db, spaceId, newer)).toBe(id);
    expect(await recordSeries(db, spaceId, earlier)).toBe(id);
    const [saved] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
    expect(saved).toMatchObject({
      memberTransactionIds: newer.memberIds,
      primaryAccountId: second,
      status: "mature",
      expectedMinor: 510,
      lastSeen: "2026-03-01",
    });
  }));

const replacements = ["merge", "supersession"] as const;

async function replacePayment(db: Db, change: (typeof replacements)[number]) {
  const { first, next, survivor: third, replacement, target } = await fixture(db);
  await db
    .update(transactions)
    .set({ bookedDate: "2026-02-20", amountMinor: -600 })
    .where(eq(transactions.id, third));
  async function detection(last: string) {
    const rows = await db
      .select()
      .from(transactions)
      .where(inArray(transactions.id, [first, next, last]));
    const history: HistoryRow[] = rows.map((row) => ({
      ...row,
      amountMinor: row.amountMinor === null ? null : BigInt(row.amountMinor),
      nameKey: null,
      leg: "debit",
      targetAccountId: target,
    }));
    const [series] = detect({ history, asOf: "2026-03-01" });
    if (!series) throw new Error("Missing detection");
    return series;
  }
  const stale = await detection(third);
  await db
    .update(transactions)
    .set({ bookedDate: "2026-03-01" })
    .where(eq(transactions.id, replacement));
  await db
    .update(transactions)
    .set(change === "merge" ? { mergedIntoId: replacement } : { supersededById: replacement })
    .where(eq(transactions.id, third));
  return { stale, fresh: await detection(replacement), first, next, replacement, target };
}

test.each(replacements)(
  "[control:B20-REPLACED] replay after %s leaves the corrected timeline and events untouched",
  (change) =>
    store.withRolledBackTransaction(async (db) => {
      const { stale, fresh, first, next, replacement } = await replacePayment(db, change);
      const id = await recordSeries(db, spaceId, fresh);
      if (!id) throw new Error("Missing canonical series");
      const read = async () => {
        const [row] = await db
          .select({ series: recurringSeries, version: sql<string>`xmin::text` })
          .from(recurringSeries)
          .where(eq(recurringSeries.id, id));
        const events = await db
          .select()
          .from(recurringEvents)
          .where(eq(recurringEvents.seriesId, id))
          .orderBy(recurringEvents.id);
        return { row, events };
      };
      const before = await read();
      expect(before.row?.series).toMatchObject({
        memberTransactionIds: [first, next, replacement],
        lastSeen: "2026-03-01",
        nextExpected: "2026-04-01",
        expectedMinor: 500,
        cadence: "monthly",
      });
      expect(before.events).toMatchObject([
        { kind: "matured", payload: { transactionId: replacement } },
      ]);
      const replay = await db.transaction((tx) => recordSeries(tx, spaceId, stale));
      expect(await read()).toEqual(before);
      expect(replay).toBeNull();
    }),
);

test.each(replacements)(
  "[control:B20-STALE-INSERT] a detection from before a %s cannot create a series",
  (change) =>
    store.withRolledBackTransaction(async (db) => {
      const { stale, target } = await replacePayment(db, change);
      const replay = await recordSeries(db, spaceId, stale);
      const rows = await db
        .select({ id: recurringSeries.id })
        .from(recurringSeries)
        .where(eq(recurringSeries.targetAccountId, target));
      expect({ replay, rows }).toEqual({ replay: null, rows: [] });
    }),
);

test("Import Undo admits a backdated replacement and rejects stale detections", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, first, next, survivor, replacement } = await fixture(db);
    await db
      .update(transactions)
      .set({ bookedDate: "2026-03-01", amountMinor: -510 })
      .where(eq(transactions.id, survivor));
    await db
      .update(transactions)
      .set({ bookedDate: "2026-03-02", authorizedDate: "2026-02-28" })
      .where(eq(transactions.id, replacement));
    const early = candidate(target);
    const march: Series = {
      ...early,
      status: "mature",
      memberIds: [first, next, survivor],
      expectedMinor: 510n,
      lastSeen: "2026-03-01",
      nextExpected: "2026-04-01",
    };
    const id = await recordSeries(db, spaceId, march);
    if (!id) throw new Error("Missing March series");
    const read = async () => {
      const [row] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
      return row;
    };
    const importBatchId = uuid();
    await db
      .update(transactions)
      .set({ removedAt: "2026-03-03" })
      .where(eq(transactions.id, survivor));
    await deliver(db, "import.undone", { importBatchId, softDeletedIds: [survivor] });
    const undone = await read();
    const february = {
      ...march,
      memberIds: [first, next, replacement],
      lastSeen: "2026-02-28",
      nextExpected: "2026-03-28",
      expectedMinor: 500n,
    };
    expect(await recordSeries(db, spaceId, february)).toBe(id);
    const updated = await read();
    expect({ undone, updated }).toMatchObject({
      undone: { memberTransactionIds: [first, next], lastSeen: "2026-02-01" },
      updated: {
        memberTransactionIds: february.memberIds,
        lastSeen: "2026-02-28",
        expectedMinor: 500,
        nextExpected: "2026-03-28",
      },
    });
    for (const stale of [early, march]) {
      expect(await recordSeries(db, spaceId, stale)).toBe(id);
      expect(await read()).toEqual(updated);
    }
    await db.update(transactions).set({ removedAt: null }).where(eq(transactions.id, survivor));
    await deliver(db, "import.restored", { importBatchId, restoredIds: [survivor] });
    expect(await read()).toMatchObject({
      memberTransactionIds: [first, next, survivor, replacement],
      lastSeen: "2026-03-01",
    });
  }));

test("an empty series has no last payment date until its members return", () =>
  store.withRolledBackTransaction(async (db) => {
    const { candidate, target, first, next } = await fixture(db);
    const id = await recordSeries(db, spaceId, candidate(target));
    if (!id) throw new Error("Missing series");
    const read = () =>
      db
        .select({ lastSeen: recurringSeries.lastSeen })
        .from(recurringSeries)
        .where(eq(recurringSeries.id, id));
    const importBatchId = uuid();
    await db
      .update(transactions)
      .set({ removedAt: "2026-03-03" })
      .where(inArray(transactions.id, [first, next]));
    await deliver(db, "import.undone", { importBatchId, softDeletedIds: [first, next] });
    expect(await read()).toEqual([{ lastSeen: null }]);
    await db
      .update(transactions)
      .set({ removedAt: null })
      .where(inArray(transactions.id, [first, next]));
    expect(await recordSeries(db, spaceId, candidate(target))).toBe(id);
    expect(await read()).toEqual([{ lastSeen: "2026-02-01" }]);
    await deliver(db, "import.restored", { importBatchId, restoredIds: [first, next] });
    expect(await read()).toEqual([{ lastSeen: "2026-02-01" }]);
  }));
