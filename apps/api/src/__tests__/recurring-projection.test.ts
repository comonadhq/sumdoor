import { expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accountBalancesDaily,
  accounts,
  activities,
  attachments,
  billOccurrences,
  duplicateCandidates,
  importBatches,
  inboxItems,
  recurringRejections,
  recurringSeries,
  spaces,
  transactions,
  transfers,
} from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import type { ScheduleRow } from "@sumdoor/recurring";
import { eq, sql } from "drizzle-orm";

import { asService, rlsContextStatement, serviceContextStatement } from "../api/roles";
import { setRecurringDetection } from "../services/access/write-contracts";
import { dispatchConsumers, type DomainEvent, emit } from "../services/emission";
import { createJobDispatcher } from "../services/jobs/dispatch";
import { confirmMerge, previewMerge } from "../services/ledger/duplicates";
import { replayPending } from "../services/ledger/pending";
import { postedPayment } from "../services/ledger/read-contracts";
import { defaultActivityRegistry } from "../services/notifications/registry";
import { undoActivity } from "../services/notifications/undo";
import { detectSeries } from "../services/recurring/detection";
import { backfillInvoices } from "../services/recurring/invoices";
import {
  currentOccurrence,
  expectedBills,
  outstandingEssential,
  recurringProjection,
  seriesBillTarget,
} from "../services/recurring/read-contracts";
import { reminderEvents } from "../services/recurring/reminders";
import { recheckHistory } from "../services/recurring/series";
import { mintUser, openDatabase, spaceIdOf, userPrincipal, withPinnedDay } from "./harness";

const uuid = () => crypto.randomUUID();
const range = { asOf: "2026-10-01", from: "2026-10-01", to: "2027-09-30" };

async function history(db: Db, spaceId: string) {
  const accountId = uuid();
  const name = uuid();
  await db.update(spaces).set({ baseCurrency: "EUR" }).where(eq(spaces.id, spaceId));
  await db.insert(accounts).values({
    id: accountId,
    spaceId,
    name,
    kind: "checking",
    classification: "asset",
    currency: "EUR",
    historyCompleteFrom: "2026-01-01",
  });
  await db.insert(transactions).values(
    ["07", "08", "09"].map((month) => ({
      accountId,
      spaceId,
      manual: true,
      displayName: name,
      status: "posted" as const,
      currency: "EUR",
      amountMinor: -500,
      bookedDate: "2026-" + month + "-10",
    })),
  );
  await detectSeries(db, spaceId, range.asOf);
  return { accountId, name };
}

test("[control:B20-RANGE] only the owner sees twelve months of eligible bills and dated paying balances", async () => {
  const database = openDatabase();
  const owner = await mintUser("projection-" + uuid() + "@sumdoor.localhost");
  const foreign = await mintUser("projection-" + uuid() + "@sumdoor.localhost");
  try {
    const spaceId = await spaceIdOf(database, owner.id);
    const away = await spaceIdOf(database, foreign.id);
    const { accountId } = await asService(database, "read write", (db) => history(db, spaceId));
    const read = (user = owner.id, space = spaceId) =>
      database.transaction(async (db) => {
        await db.execute(rlsContextStatement(userPrincipal(user, space)));
        return recurringProjection(db, spaceId, range);
      });
    expect((await read()).coverage.state).toBe("empty");
    await asService(database, "read write", (db) => setRecurringDetection(db, spaceId, "auto"));
    const missing = await read();
    expect(missing.rows).toHaveLength(12);
    expect(missing.rows[0]).toMatchObject({ projectedBalanceMinor: null, mayNotBeCovered: null });
    expect(missing.coverage).toMatchObject({ state: "partial", reasons: ["no_balance"] });
    await asService(database, "read write", (db) =>
      db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        date: range.asOf,
        balanceMinor: 500,
        currency: "EUR",
        source: "derived",
      }),
    );
    const ready = await read();
    expect(ready.coverage.state).toBe("ready");
    expect(ready.rows[0]).toMatchObject({
      payingAccountId: accountId,
      dueDate: "2026-10-10",
      projectedBalanceMinor: 0,
      mayNotBeCovered: false,
    });
    expect(ready.rows.at(-1)).toMatchObject({
      dueDate: "2027-09-10",
      projectedBalanceMinor: -5500,
      mayNotBeCovered: true,
    });
    expect(ready.committed).toEqual([{ currency: "EUR", amountMinor: 6000 }]);
    expect(await read(foreign.id, away)).toMatchObject({
      rows: [],
      coverage: { state: "not_available" },
    });
    await asService(database, "read write", (db) => setRecurringDetection(db, spaceId, "off"));
    expect((await read()).rows).toEqual([]);
    await asService(database, "read write", (db) =>
      db
        .update(recurringSeries)
        .set({ userConfirmed: true })
        .where(eq(recurringSeries.spaceId, spaceId)),
    );
    expect((await read()).rows).toEqual(ready.rows);
    await asService(database, "read write", (db) =>
      db
        .update(recurringSeries)
        .set({ status: "muted" })
        .where(eq(recurringSeries.spaceId, spaceId)),
    );
    expect((await read()).rows).toEqual([]);
  } finally {
    await foreign.drop();
    await owner.drop();
    await database.$client.end();
  }
});

test("[control:B20-SETTLE] detection links a posted member to its original due date and emits once", async () => {
  const database = openDatabase();
  const owner = await mintUser("settle-" + uuid() + "@sumdoor.localhost");
  try {
    const spaceId = await spaceIdOf(database, owner.id);
    const dispatcher = createJobDispatcher({ database, env: { NODE_ENV: "test" } });
    const transactionId = uuid();
    const seriesId = await asService(database, "read write", async (db) => {
      const { accountId, name } = await history(db, spaceId);
      await setRecurringDetection(db, spaceId, "auto");
      await reminderEvents(db, spaceId, "2026-10-07");
      const [edited] = await db
        .update(billOccurrences)
        .set({ overrideAmountMinor: 550 })
        .where(eq(billOccurrences.spaceId, spaceId))
        .returning();
      await db.insert(transactions).values({
        id: transactionId,
        accountId,
        spaceId,
        manual: true,
        displayName: name,
        status: "posted",
        bookedDate: "2026-10-11",
        authorizedDate: "2026-10-10",
        currency: "EUR",
        amountMinor: -500,
      });
      return edited?.seriesId;
    });
    await withPinnedDay("2026-10-12", async () => {
      for (const payload of [
        { spaceId, transactionId },
        { spaceId, transactionId },
      ])
        await dispatcher.dispatchNow("recurring.detect", payload);
    });
    await asService(database, "read only", async (db) => {
      const projection = await recurringProjection(db, spaceId, {
        ...range,
        asOf: "2026-10-12",
        to: "2026-10-31",
      });
      expect(projection.rows).toMatchObject([
        {
          seriesId,
          dueDate: "2026-10-10",
          status: "paid_different",
          transactionId,
          amountMinor: 550,
          cashMinor: null,
        },
      ]);
      expect(projection.committed).toEqual([]);
      const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
      expect(audit.filter((a) => a.type === "bill_paid")).toMatchObject([
        { payload: { occurrenceId: projection.rows[0]?.occurrenceId, seriesId, transactionId } },
      ]);
    });
  } finally {
    await owner.drop();
    await database.$client.end();
  }
});

test.each([
  { dueDate: "2026-10-04", amountMinor: null, currency: null, status: "late" },
  { dueDate: "2026-10-06", amountMinor: 200, currency: "USD", status: "paid_different" },
  { dueDate: "2026-10-06", amountMinor: 200, currency: "EUR", status: "paid" },
])(
  "[control:B20-MATCH] invoice evidence for $status survives replay until its own unmatch",
  async ({ dueDate, amountMinor, currency, status }) => {
    const database = openDatabase();
    const owner = await mintUser("invoice-" + uuid() + "@sumdoor.localhost");
    try {
      const spaceId = await spaceIdOf(database, owner.id);
      const transactionId = uuid(),
        inboxItemId = uuid(),
        attachmentId = uuid();
      await asService(database, "read write", async (db) => {
        const { accountId } = await history(db, spaceId);
        await db.insert(inboxItems).values({
          id: inboxItemId,
          spaceId,
          source: "upload",
          type: "invoice",
          status: "pending",
          dueDate,
          amountMinor,
          currency,
          filePaths: [spaceId + "/inbox/" + inboxItemId],
        });
        await db.insert(transactions).values({
          id: transactionId,
          accountId,
          spaceId,
          manual: true,
          status: "posted",
          bookedDate: "2026-10-06",
          currency: "EUR",
          amountMinor: -200,
        });
      });
      const attach = () =>
        asService(database, "read write", (db) =>
          db.insert(attachments).values({
            id: attachmentId,
            spaceId,
            inboxItemId,
            transactionId,
            kind: "invoice",
            path: spaceId + "/inbox/" + inboxItemId,
          }),
        );
      const deliver = async (event: string, id = transactionId) => {
        const failures = await dispatchConsumers(
          { spaceId, actorKind: "system", door: null, correlationId: uuid() },
          [
            {
              event,
              payload: { inboxItemId, transactionId: id, attachmentId },
              keyParts: [uuid()],
            },
          ],
          {
            transact: (work) => asService(database, "read write", work),
            log: { info() {}, error() {} },
            triggerChildrenAndWait: async () => {
              throw new Error("Unexpected task");
            },
          },
        );
        expect(failures.filter((f) => f.consumerId === "recurring.storage")).toEqual([]);
      };
      const read = () =>
        asService(database, "read only", async (db) => {
          const result = await recurringProjection(db, spaceId, { ...range, asOf: "2026-10-07" });
          const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
          return {
            rows: result.rows,
            audit: audit.filter((a) => a.type === "bill_paid").map((a) => a.payload),
          };
        });
      await attach();
      await deliver("receipt.match_confirmed");
      await deliver("receipt.match_confirmed");
      await asService(database, "read write", (db) => backfillInvoices(db, spaceId));
      const paid = await read();
      expect(paid).toMatchObject({
        rows: [{ status, amountMinor, transactionId, cashMinor: null }],
        audit: [{ transactionId, inboxItemId, occurrenceId: paid.rows[0]?.occurrenceId }],
      });
      await asService(database, "read write", (db) =>
        db.delete(attachments).where(eq(attachments.id, attachmentId)),
      );
      await deliver("receipt.unmatched", uuid());
      expect(await read()).toEqual(paid);
      await deliver("receipt.unmatched");
      expect((await read()).rows).toMatchObject([{ status: "overdue", transactionId: null }]);
      await attach();
      await deliver("receipt.match_confirmed");
      expect(await read()).toEqual(paid);
    } finally {
      await owner.drop();
      await database.$client.end();
    }
  },
);

async function withProjection(run: (db: Db, spaceId: string, userId: string) => Promise<void>) {
  const database = openDatabase();
  const owner = await mintUser("projection-" + uuid() + "@sumdoor.localhost");
  try {
    const spaceId = await spaceIdOf(database, owner.id);
    await asService(database, "read write", async (db) => {
      await db.update(spaces).set({ baseCurrency: "EUR" }).where(eq(spaces.id, spaceId));
      await setRecurringDetection(db, spaceId, "auto");
      await run(db, spaceId, owner.id);
    });
  } finally {
    await owner.drop();
    await database.$client.end();
  }
}

async function loan(db: Db, spaceId: string) {
  const payingAccountId = uuid();
  const targetAccountId = uuid();
  const account = { spaceId, currency: "EUR", historyCompleteFrom: "2025-01-01" };
  await db.insert(accounts).values([
    { ...account, id: payingAccountId, name: "Current", kind: "checking", classification: "asset" },
    { ...account, id: targetAccountId, name: "Loan", kind: "loan", classification: "liability" },
  ]);
  const schedule = {
    spaceId,
    payingAccountId,
    targetAccountId,
    source: "loan_payment",
    cadence: "monthly",
    amountMinor: 50_000n,
    currency: "EUR",
    importance: "essential",
  } as const;
  async function pay(bookedDate: string, importBatchId?: string, amountMinor = 50_000) {
    const transferId = uuid();
    const outflowTxnId = uuid();
    const inflowTxnId = uuid();
    const payment = {
      spaceId,
      transferId,
      bookedDate,
      currency: "EUR",
      kind: "loan_payment",
      status: "posted",
    } as const;
    await db.insert(transactions).values([
      {
        ...payment,
        importBatchId,
        id: outflowTxnId,
        accountId: payingAccountId,
        amountMinor: -amountMinor,
      },
      { ...payment, id: inflowTxnId, accountId: targetAccountId, amountMinor },
    ]);
    await db.insert(transfers).values({
      spaceId,
      id: transferId,
      outflowTxnId,
      inflowTxnId,
      kind: "loan_payment",
      status: "confirmed",
      score: "1",
    });
    return outflowTxnId;
  }
  return { schedule, pay };
}

test("[control:B20-ANCHOR] the 31st survives February in loan projections and payment links", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const day of ["2025-12-31", "2026-01-31", "2026-02-28"]) await pay(day);
    const year = { asOf: "2026-03-01", from: "2026-03-01", to: "2027-02-28" };
    await detectSeries(db, spaceId, year.asOf);
    const [series] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.spaceId, spaceId));
    const dates = [
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
      "2026-06-30",
      "2026-07-31",
      "2026-08-31",
      "2026-09-30",
      "2026-10-31",
      "2026-11-30",
      "2026-12-31",
      "2027-01-31",
      "2027-02-28",
    ];
    const schedules = dates.map((dueDate) => ({ ...schedule, dueDate }));
    const forecast = await recurringProjection(db, spaceId, year, schedules);
    const march = await pay("2026-03-31");
    const april = await pay("2026-04-30");
    await detectSeries(db, spaceId, "2026-05-01", { transactionId: april });
    const paid = await recurringProjection(
      db,
      spaceId,
      { ...year, asOf: "2026-05-01", to: "2026-04-30" },
      schedules,
    );
    expect({
      dayRule: series?.dayRule,
      dates: forecast.rows.map((row) => row.dueDate),
      cash: forecast.rows.reduce((sum, row) => sum + (row.cashMinor ?? 0), 0),
      paid: paid.rows.map(({ dueDate, status, transactionId }) => [dueDate, status, transactionId]),
    }).toEqual({
      dayRule: { day: 31 },
      dates,
      cash: -600_000,
      paid: [
        ["2026-03-31", "paid", march],
        ["2026-04-30", "paid", april],
      ],
    });
  }));

test.each([
  {
    dates: ["2026-07-01", "2026-08-01", "2026-09-01", "2026-09-30"],
    asOf: "2026-10-01",
    to: "2027-01-31",
    dayRule: { day: 1 },
    expected: ["2026-11-01", "2026-12-01", "2027-01-01"],
  },
  {
    dates: ["2026-07-31", "2026-08-31", "2026-09-30", "2026-11-01"],
    asOf: "2026-11-02",
    to: "2026-12-31",
    dayRule: { day: 31 },
    expected: ["2026-11-30", "2026-12-31"],
  },
  {
    dates: ["2025-12-31", "2026-01-15", "2026-01-31", "2026-02-15"],
    asOf: "2026-02-16",
    to: "2026-04-30",
    dayRule: { day: 15, days: [15, 31] },
    expected: ["2026-02-28", "2026-03-15", "2026-03-31", "2026-04-15", "2026-04-30"],
  },
  {
    dates: ["2025-12-31", "2026-01-15", "2026-01-31", "2026-02-15", "2026-02-28"],
    asOf: "2026-03-01",
    to: "2026-04-30",
    dayRule: { day: 31, days: [15, 31] },
    expected: ["2026-03-15", "2026-03-31", "2026-04-15", "2026-04-30"],
  },
])(
  "[control:B20-ANCHOR-REPLAY] detection preserves the calendar rule on $asOf",
  ({ dates, asOf, to, dayRule, expected }) =>
    withProjection(async (db, spaceId) => {
      const accountId = uuid();
      await db.insert(accounts).values({
        id: accountId,
        spaceId,
        name: "Current",
        kind: "checking",
        classification: "asset",
        currency: "EUR",
      });
      await db.insert(transactions).values(
        dates.map((bookedDate) => ({
          accountId,
          spaceId,
          bookedDate,
          manual: true,
          displayName: "Rent",
          currency: "EUR",
          amountMinor: -50_000,
          status: "posted" as const,
        })),
      );
      await detectSeries(db, spaceId, asOf);
      const [legacy] = await db
        .update(recurringSeries)
        .set({ dayRule: { day: Number(dates.at(-1)?.slice(-2)) } })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      const transactionId = legacy?.memberTransactionIds.at(-1);
      if (!transactionId) throw new Error("Missing payment");
      await detectSeries(db, spaceId, asOf, { transactionId });
      const [series] = await db
        .select()
        .from(recurringSeries)
        .where(eq(recurringSeries.spaceId, spaceId));
      const result = await recurringProjection(db, spaceId, { from: asOf, asOf, to });
      expect({ dayRule: series?.dayRule, dates: result.rows.map((r) => r.dueDate) }).toEqual({
        dayRule,
        dates: [...expected],
      });
    }),
);

test.each(["monthly", "annual"] as const)(
  "[control:B20-MATURITY] auto settles the payment that admits the %s loan exactly once",
  (cadence) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      const asOf = "2026-09-11";
      const dueDate = "2026-09-10";
      const period = { asOf, from: "2026-09-01", to: "2026-09-30" };
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      if (cadence === "monthly") {
        await pay("2026-07-10");
        await pay("2026-08-10");
      } else await pay("2025-09-10");
      await detectSeries(db, spaceId, "2026-09-01");
      const schedules = [{ ...schedule, cadence, dueDate }];
      const before = await recurringProjection(db, spaceId, period, schedules);
      expect(before.rows).toMatchObject([
        { status: "overdue", cashMinor: -50_000, mayNotBeCovered: true },
      ]);
      const transactionId = await pay(dueDate);
      const run = () => detectSeries(db, spaceId, asOf, { transactionId });
      const events = await run();
      expect(await run()).toEqual([]);
      const result = await recurringProjection(db, spaceId, period, schedules);
      expect(result.rows).toMatchObject([
        {
          dueDate,
          status: "paid",
          transactionId,
          cashMinor: null,
          committedMinor: null,
          projectedBalanceMinor: 40_000,
          mayNotBeCovered: false,
        },
      ]);
      expect(result.overdue).toEqual([]);
      expect(result.committed).toEqual([]);
      expect(events.filter((event) => event.event === "bill.paid")).toMatchObject([
        { payload: { transactionId, occurrenceId: result.rows[0]?.occurrenceId } },
      ]);
    }),
);

test.each(["suggest", "off", "rejected", "muted"] as const)(
  "[control:B20-MATURITY-GUARDS] %s leaves an unconfirmed payment off the calendar",
  (scenario) =>
    withProjection(async (db, spaceId) => {
      const { pay } = await loan(db, spaceId);
      await pay("2026-07-10");
      await pay("2026-08-10");
      await detectSeries(db, spaceId, "2026-09-01");
      const [early] = await db
        .select()
        .from(recurringSeries)
        .where(eq(recurringSeries.spaceId, spaceId));
      if (!early) throw new Error("Missing early series");
      expect(early).toMatchObject({ status: "early_detection", nextExpected: "2026-09-10" });
      if (scenario === "rejected") {
        const { direction, currency, matchRule, evidenceIds, memberTransactionIds } = early;
        await db
          .insert(recurringRejections)
          .values({ spaceId, direction, currency, matchRule, evidenceIds, memberTransactionIds });
      } else if (scenario === "muted") {
        await db
          .update(recurringSeries)
          .set({ status: "muted" })
          .where(eq(recurringSeries.id, early.id));
      } else await setRecurringDetection(db, spaceId, scenario);
      const transactionId = await pay("2026-09-10");
      const events = await detectSeries(db, spaceId, "2026-09-11", { transactionId });
      expect(events.filter((event) => event.event === "bill.paid")).toEqual([]);
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toEqual([]);
    }),
);

test("[control:B20-CARD] a card subscription leaves current Account coverage intact", () =>
  withProjection(async (db, spaceId) => {
    const { accountId } = await history(db, spaceId);
    const card = uuid();
    await db.insert(accounts).values({
      id: card,
      spaceId,
      name: "Card",
      kind: "credit_card",
      classification: "liability",
      currency: "EUR",
    });
    await db.insert(transactions).values(
      ["2026-07-12", "2026-08-12", "2026-09-12"].map((bookedDate) => ({
        accountId: card,
        spaceId,
        bookedDate,
        manual: true,
        status: "posted" as const,
        currency: "EUR",
        displayName: "Streaming",
        amountMinor: -1200,
      })),
    );
    await detectSeries(db, spaceId, range.asOf);
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true, importance: "subscription" })
      .where(eq(recurringSeries.primaryAccountId, card));
    const read = () => recurringProjection(db, spaceId, { ...range, to: "2026-10-31" });
    expect((await read()).coverage).toEqual({ state: "partial", reasons: ["no_balance"] });
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId,
      date: range.asOf,
      currency: "EUR",
      balanceMinor: 500,
      source: "derived",
    });
    const result = await read();
    expect(result.rows).toMatchObject([
      { payingAccountId: accountId, projectedBalanceMinor: 0, mayNotBeCovered: false },
      {
        payingAccountId: card,
        importance: "subscription",
        committedMinor: 1200,
        projectedBalanceMinor: null,
        mayNotBeCovered: null,
      },
    ]);
    expect(result.coverage).toEqual({ state: "ready", reasons: [] });
    await db.update(accounts).set({ enabled: false }).where(eq(accounts.id, card));
    expect((await read()).coverage).toEqual({ state: "partial", reasons: ["no_balance"] });
  }));

test.each(["import", "history"] as const)(
  "[control:B20-INITIAL] one %s of three loan payments leaves the September balance intact",
  (source) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      const importBatchId = uuid();
      const accountId = schedule.payingAccountId;
      const asOf = "2026-09-11";
      await db.insert(importBatches).values({
        id: importBatchId,
        spaceId,
        accountId,
        source: "csv",
        fileSha256: "f".repeat(64),
        signage: "outflow_negative",
        rowCount: 3,
        status: "completed",
      });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        date: asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      const july = await pay("2026-07-10", importBatchId);
      const august = await pay("2026-08-10", importBatchId);
      const dueDate = "2026-09-10";
      const transactionId = await pay(dueDate, importBatchId);
      const run = () =>
        detectSeries(db, spaceId, asOf, source === "history" ? source : { importBatchId });
      const events = await run();
      expect((await run()).filter((e) => e.event === "bill.paid")).toEqual([]);
      const result = await recurringProjection(
        db,
        spaceId,
        { asOf, from: "2026-09-01", to: "2026-09-30" },
        [{ ...schedule, dueDate }],
      );
      expect(result.rows).toMatchObject([
        {
          dueDate,
          status: "paid",
          transactionId,
          cashMinor: null,
          committedMinor: null,
          projectedBalanceMinor: 40_000,
          mayNotBeCovered: false,
        },
      ]);
      expect(result.overdue).toEqual([]);
      expect(result.committed).toEqual([]);
      const earlier = await recurringProjection(
        db,
        spaceId,
        { asOf, from: "2026-07-01", to: "2026-08-31" },
        ["2026-07-10", "2026-08-10"].map((date) => ({ ...schedule, dueDate: date })),
      );
      expect(earlier.rows.map((row) => row.transactionId)).toEqual([july, august]);
      expect(events.filter((e) => e.event === "bill.paid")).toMatchObject(
        source === "history" ? [] : [{ payload: { transactionId } }],
      );
      if (source === "history")
        expect(
          await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
        ).toEqual([]);
    }),
);

test.each([
  { cadence: "weekly", dates: ["2026-03-17", "2026-03-24"] },
  { cadence: "biweekly", dates: ["2026-03-03", "2026-03-17"] },
  {
    cadence: "semi_monthly",
    dates: ["2026-01-15", "2026-01-31", "2026-02-15", "2026-02-28", "2026-03-15"],
  },
  { cadence: "quarterly", dates: ["2025-09-30", "2025-12-31"] },
  { cadence: "annual", dates: ["2025-03-31"] },
])(
  "[control:B20-FIRST] the first $cadence detection settles only the latest member",
  ({ cadence, dates }) =>
    withProjection(async (db, spaceId) => {
      const { pay } = await loan(db, spaceId);
      for (const date of dates) await pay(date);
      const transactionId = await pay("2026-03-31");
      const run = () => detectSeries(db, spaceId, "2026-03-31", { transactionId });
      expect((await run()).filter((e) => e.event === "bill.paid")).toMatchObject([
        { payload: { transactionId } },
      ]);
      expect(await run()).toEqual([]);
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toMatchObject([{ cadence, transactionId, status: "paid", expectedDate: "2026-03-31" }]);
    }),
);

test.each(["off", "suggest"] as const)(
  "[control:B20-CONFIRMED] a confirmed payment settles once under %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { accountId, name } = await history(db, spaceId);
      const [series] = await db
        .update(recurringSeries)
        .set({ userConfirmed: true, importance: "essential" })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      if (!series) throw new Error("Missing confirmed series");
      await setRecurringDetection(db, spaceId, mode);
      const read = () =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
      const dueDate = mode === "off" ? "2026-10-10" : "2026-11-10";
      const asOf = mode === "off" ? "2026-10-11" : "2026-11-11";
      const payment = {
        spaceId,
        accountId,
        manual: true,
        currency: "EUR",
        status: "posted",
        amountMinor: -500,
      } as const;
      if (mode === "suggest") {
        await detectSeries(db, spaceId, "2026-10-29", "daily");
        expect(await read()).toMatchObject([{ status: "tombstoned", userConfirmed: true }]);
      } else {
        expect(await reminderEvents(db, spaceId, "2026-10-07")).toMatchObject([
          { event: "bill.due_soon" },
        ]);
        const other = uuid();
        const ids = [uuid(), uuid(), uuid()];
        await db.insert(transactions).values(
          ["2026-08-10", "2026-09-10", "2026-10-10"].map((bookedDate, i) => ({
            ...payment,
            id: ids[i],
            displayName: other,
            bookedDate,
          })),
        );
        for (const transactionId of ids)
          expect(await detectSeries(db, spaceId, asOf, { transactionId })).toEqual([]);
        expect(await read()).toEqual([series]);
      }
      const transactionId = uuid();
      await db
        .insert(transactions)
        .values({ ...payment, id: transactionId, displayName: name, bookedDate: dueDate });
      const run = () => detectSeries(db, spaceId, asOf, { transactionId });
      const events = await run();
      const result = await recurringProjection(db, spaceId, { from: dueDate, to: asOf, asOf });
      expect(result.rows).toMatchObject([
        { dueDate, status: "paid", transactionId, cashMinor: null, committedMinor: null },
      ]);
      expect(result.overdue).toEqual([]);
      expect(result.committed).toEqual([]);
      expect(events).toMatchObject([
        { event: "bill.paid", payload: { transactionId, seriesId: series.id } },
      ]);
      expect(await run()).toEqual([]);
      expect(await read()).toMatchObject([
        {
          id: series.id,
          userConfirmed: true,
          status: "mature",
          lastSeen: dueDate,
          nextExpected: mode === "off" ? "2026-11-10" : "2026-12-10",
          memberTransactionIds: [...series.memberTransactionIds, transactionId],
          evidenceIds: [...series.evidenceIds, transactionId],
        },
      ]);
      expect(await reminderEvents(db, spaceId, "2026-10-07")).toEqual([]);
    }),
);

test("[control:B20-CONFIRMED-TARGET] off respects the target, amount range and date window", () =>
  withProjection(async (db, spaceId) => {
    const { pay, schedule } = await loan(db, spaceId);
    for (const day of ["2026-06-30", "2026-07-31", "2026-08-31"]) await pay(day);
    await detectSeries(db, spaceId, "2026-09-01");
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.spaceId, spaceId));
    await setRecurringDetection(db, spaceId, "off");
    const other = await loan(db, spaceId);
    const day = "2026-09-30";
    const early = await pay("2026-09-12");
    const different = await pay(day);
    await db
      .update(transactions)
      .set({ amountMinor: -90000 })
      .where(eq(transactions.id, different));
    for (const transactionId of [early, different, await other.pay(day)])
      expect(await detectSeries(db, spaceId, day, { transactionId })).toEqual([]);
    const transactionId = await pay(day);
    expect(await detectSeries(db, spaceId, day, { transactionId })).toMatchObject([
      { event: "bill.paid", payload: { transactionId } },
    ]);
    expect(
      await db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
    ).toMatchObject([
      {
        targetAccountId: schedule.targetAccountId,
        lastSeen: day,
        nextExpected: "2026-10-31",
      },
    ]);
  }));

test.each([
  { prior: ["06-10", "07-10", "08-10"], posted: "09-11", due: "09-10", status: "late" },
  { prior: ["06-10", "07-10", "08-10"], posted: "09-09", due: "09-10", status: "paid" },
  { prior: ["07-01", "08-01", "09-01"], posted: "09-30", due: "10-01", status: "paid" },
  { prior: ["07-31", "08-31", "09-30"], posted: "11-01", due: "10-31", status: "late" },
  { prior: ["06-10", "07-10", "08-10"], posted: "09-06", due: "09-10", status: "paid_different" },
])(
  "[control:B20-BACKFILL] history maps $posted to the $due loan without a stored bill",
  ({ prior, posted, due, status }) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      for (const date of prior) await pay("2026-" + date);
      const transactionId = await pay("2026-" + posted);
      const dueDate = "2026-" + due;
      const asOf = due === "09-10" ? "2026-09-12" : "2026-11-02";
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      await detectSeries(db, spaceId, asOf, "history");
      const result = await recurringProjection(db, spaceId, { asOf, from: dueDate, to: dueDate }, [
        { ...schedule, dueDate, amountMinor: status === "paid_different" ? 60_000n : 50_000n },
      ]);
      expect(result.rows).toMatchObject([
        {
          dueDate,
          status,
          transactionId,
          cashMinor: null,
          committedMinor: null,
          projectedBalanceMinor: 40_000,
          mayNotBeCovered: false,
        },
      ]);
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toEqual([]);
    }),
);

async function checking(db: Db, spaceId: string) {
  const id = uuid();
  await db.insert(accounts).values({
    id,
    spaceId,
    name: uuid(),
    kind: "checking",
    classification: "asset",
    currency: "EUR",
    historyCompleteFrom: "2026-01-01",
  });
  return async (
    displayName: string,
    bookedDate: string,
    amountMinor: number,
    providerTxnId?: string,
  ) => {
    const transactionId = uuid();
    await db.insert(transactions).values({
      id: transactionId,
      spaceId,
      accountId: id,
      manual: providerTxnId === undefined,
      providerTxnId,
      displayName,
      bookedDate,
      amountMinor,
      currency: "EUR",
      status: "posted",
    });
    return { transactionId, accountId: id };
  };
}

const september = { asOf: "2026-09-11", from: "2026-09-01", to: "2026-09-30" };

async function backfillReminder(
  db: Db,
  spaceId: string,
  accountId: string,
  balanceMinor: number,
  asOf = september.asOf,
) {
  await db.insert(accountBalancesDaily).values({
    spaceId,
    accountId,
    date: asOf,
    balanceMinor,
    currency: "EUR",
    source: "derived",
  });
  const stored = () =>
    db
      .select({ id: billOccurrences.id, version: sql<string>`ctid::text` })
      .from(billOccurrences)
      .where(eq(billOccurrences.spaceId, spaceId));
  const before = await stored();
  const [bill] = before;
  if (!bill) throw new Error("Missing September reminder");
  const events = await detectSeries(db, spaceId, asOf, "history");
  expect(events.filter((e) => e.event === "bill.paid")).toEqual([]);
  expect(await stored()).toEqual(before);
  return bill.id;
}

const monthlyHistory: readonly string[] = ["2026-06-10", "2026-07-10", "2026-08-10"];
const rentDates = {
  history: monthlyHistory,
  reminder: "2026-09-07",
  posted: "2026-09-10",
  asOf: september.asOf,
};

async function rentReminder(db: Db, spaceId: string, dates = rentDates) {
  const post = await checking(db, spaceId);
  for (const date of dates.history) await post("Rent", date, -50_000);
  await detectSeries(db, spaceId, dates.reminder);
  await reminderEvents(db, spaceId, dates.reminder);
  const { accountId, transactionId } = await post("Rent", dates.posted, -50_000);
  const occurrenceId = await backfillReminder(db, spaceId, accountId, 40_000, dates.asOf);
  return { occurrenceId, transactionId, post };
}

const shortfall = {
  status: "overdue",
  transactionId: null,
  cashMinor: -50_000,
  committedMinor: 50_000,
  projectedBalanceMinor: -10_000,
  mayNotBeCovered: true,
};
const committedPayment = [{ currency: "EUR", amountMinor: 50_000 }];

async function confirmInvoice(
  db: Db,
  spaceId: string,
  transactionId: string,
  dueDate = rentDates.posted,
  currency: string | null = "EUR",
) {
  const inboxItemId = uuid();
  const path = spaceId + "/inbox/" + inboxItemId;
  await db.insert(inboxItems).values({
    id: inboxItemId,
    spaceId,
    source: "upload",
    type: "invoice",
    status: "pending",
    dueDate,
    amountMinor: currency === null ? null : 50_000,
    currency,
    filePaths: [path],
  });
  await db
    .insert(attachments)
    .values({ spaceId, inboxItemId, transactionId, kind: "invoice", path });
  await deliverHistory(db, spaceId, "receipt.match_confirmed", { inboxItemId, transactionId });
  return inboxItemId;
}

test.each([
  "5A series first",
  "5B auto",
  "5B suggest",
  "5C restore",
  "5C merge",
  "5D off",
] as const)("[control:B20-PAYMENT-OWNER] %s leaves only the invoice paid", (scenario) =>
  withProjection(async (db, spaceId) => {
    const post = await checking(db, spaceId);
    for (const date of monthlyHistory) await post("Rent", date, -50_000);
    await detectSeries(db, spaceId, rentDates.reminder);
    await reminderEvents(db, spaceId, rentDates.reminder);
    const { transactionId, accountId } = await post("Rent", rentDates.posted, -50_000);
    const { asOf } = september;
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId,
      date: asOf,
      balanceMinor: 40_000,
      currency: "EUR",
      source: "derived",
    });
    const settle = async () => {
      const events = await detectSeries(db, spaceId, asOf, { transactionId });
      return events.filter((event) => event.event === "bill.paid");
    };
    const stored = () =>
      db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId));
    const seriesFirst = scenario === "5A series first" || scenario.startsWith("5C");
    await withPinnedDay(asOf, async () => {
      if (seriesFirst) {
        expect(await settle()).toMatchObject([{ payload: { transactionId } }]);
        expect(await stored()).toMatchObject([{ source: "series", status: "paid", transactionId }]);
      }
      const payment =
        scenario === "5C merge"
          ? (await post("Rent", rentDates.posted, -50_000)).transactionId
          : transactionId;
      const statusChanged = () =>
        deliverHistory(db, spaceId, "transaction.updated", {
          transactionId,
          diff: [{ field: "status" }],
        });
      if (scenario === "5C restore") {
        await db
          .update(transactions)
          .set({ status: "excluded" })
          .where(eq(transactions.id, transactionId));
        await statusChanged();
        expect(await stored()).toMatchObject([{ status: "overdue", transactionId: null }]);
        await db
          .update(transactions)
          .set({ status: "posted" })
          .where(eq(transactions.id, transactionId));
      }
      const inboxItemId = await confirmInvoice(db, spaceId, payment);
      if (scenario === "5C restore") await statusChanged();
      if (scenario === "5C merge") {
        await db
          .update(transactions)
          .set({ mergedIntoId: payment })
          .where(eq(transactions.id, transactionId));
        await deliverHistory(db, spaceId, "duplicate.merged", {
          loserId: transactionId,
          canonicalId: payment,
        });
      }
      if (scenario === "5B suggest" || scenario === "5D off") {
        await db
          .update(recurringSeries)
          .set({ userConfirmed: true })
          .where(eq(recurringSeries.spaceId, spaceId));
        await setRecurringDetection(db, spaceId, scenario === "5D off" ? "off" : "suggest");
      }
      const events = seriesFirst ? [] : await settle();
      const rows = await stored();
      expect(rows.filter((row) => row.transactionId === payment)).toHaveLength(1);
      expect(events).toEqual([]);
      expect(rows.find((row) => row.source === "invoice")).toMatchObject({
        status: "paid",
        inboxItemId,
        transactionId: payment,
      });
      expect(rows.find((row) => row.source === "series")).toMatchObject({
        status: seriesFirst ? "overdue" : "expected",
        transactionId: null,
      });
      if (scenario === "5D off") {
        const [series] = await db
          .select()
          .from(recurringSeries)
          .where(eq(recurringSeries.spaceId, spaceId));
        expect(series?.nextExpected).toBe(rentDates.posted);
      }
      const projection = await recurringProjection(db, spaceId, { ...september, from: asOf });
      expect(projection.overdue).toMatchObject([shortfall]);
      expect(projection.committed).toEqual(committedPayment);
    });
  }),
);

test("[control:B20-PAYMENT-OWNER-RACE] concurrent invoices cannot share a payment", async () => {
  const database = openDatabase();
  const owner = await mintUser("invoices-" + uuid() + "@sumdoor.localhost");
  try {
    const spaceId = await spaceIdOf(database, owner.id);
    const { transactionId } = await asService(database, "read write", async (db) => {
      const post = await checking(db, spaceId);
      return post("Invoice", rentDates.posted, -50_000);
    });
    const confirm = () =>
      asService(database, "read write", (db) => confirmInvoice(db, spaceId, transactionId));
    await Promise.all([confirm(), confirm()]);
    await asService(database, "read only", async (db) => {
      const invoices = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.spaceId, spaceId));
      expect(invoices.filter((row) => row.transactionId === transactionId)).toMatchObject([
        { status: "paid" },
      ]);
      expect(invoices.filter((row) => row.transactionId === null)).toMatchObject([
        { status: "expected" },
      ]);
      const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
      expect(audit.filter((a) => a.type === "bill_paid")).toHaveLength(1);
    });
  } finally {
    await owner.drop();
    await database.$client.end();
  }
});

const paidManualBill = {
  source: "manual",
  expectedDate: "2026-09-10",
  expectedMinor: 50_000,
  currency: "EUR",
  status: "paid",
} as const;

test.each([
  {
    scenario: "L1",
    ...rentDates,
    dueDate: "2026-09-10",
    invoiceDate: "2026-09-10",
    to: september.to,
  },
  {
    scenario: "L3",
    history: ["2025-12-28", "2026-03-28", "2026-06-28"],
    reminder: "2026-09-25",
    dueDate: "2026-09-28",
    posted: "2026-09-29",
    asOf: "2026-09-30",
    invoiceDate: "2026-10-01",
    to: "2026-10-31",
  },
])(
  "[control:B20-LINKED-INVOICE] $scenario keeps rent overdue when the paid invoice falls outside the range",
  (dates) =>
    withProjection(async (db, spaceId, userId) => {
      const { dueDate, invoiceDate, asOf } = dates;
      const { occurrenceId, transactionId } = await rentReminder(db, spaceId, dates);
      const inboxItemId = uuid();
      await db.insert(inboxItems).values({
        id: inboxItemId,
        spaceId,
        source: "upload",
        type: "invoice",
        status: "pending",
        dueDate: invoiceDate,
        amountMinor: 50_000,
        currency: "EUR",
        filePaths: [spaceId + "/inbox/" + inboxItemId],
      });
      await db.insert(billOccurrences).values({
        spaceId,
        source: "invoice",
        inboxItemId,
        expectedDate: invoiceDate,
        expectedMinor: 50_000,
        currency: "EUR",
        status: "paid",
        transactionId,
      });
      await db.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
      const read = (from: string, to: string) =>
        recurringProjection(db, spaceId, { from, to, asOf });
      const full = await read(september.from, dates.to);
      const rent = full.rows.filter((row) => row.occurrenceId === occurrenceId);
      expect(rent).toMatchObject([{ ...shortfall, dueDate }]);
      expect(full.rows.find((row) => row.inboxItemId === inboxItemId)).toMatchObject({
        status: "paid",
        transactionId,
      });
      expect(full.committed).toEqual(committedPayment);
      const agenda = await read(asOf, september.to);
      expect(agenda.overdue).toEqual(rent);
      expect(agenda.committed).toEqual(full.committed);
      if (dates.to !== september.to) {
        const longer = await read(asOf, dates.to);
        expect(longer.overdue).toEqual(agenda.overdue);
        expect(longer.committed).toEqual(agenda.committed);
        const month = await read(september.from, september.to);
        expect(month.rows).toEqual(rent);
        expect(month.committed).toEqual(full.committed);
      }
    }),
);

test.each(["loan_payment", "card_due"] as const)(
  "[control:B20-LINKED-TARGET] L2 keeps the monthly payment overdue when the quarterly %s is paid",
  (source) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      for (const date of monthlyHistory) await pay(date);
      const transactionId = await pay("2026-09-10");
      await detectSeries(db, spaceId, september.asOf, "history");
      const bill = {
        spaceId,
        targetAccountId: schedule.targetAccountId,
        expectedDate: "2026-09-10",
        expectedMinor: 50_000,
        currency: "EUR",
      };
      await db.insert(billOccurrences).values([
        { ...bill, source: "loan_payment", cadence: "monthly" },
        { ...bill, source, cadence: "quarterly", status: "paid", transactionId },
      ]);
      const month = await recurringProjection(db, spaceId, september);
      const monthly = month.rows.filter((row) => row.cadence === "monthly");
      expect(monthly).toMatchObject([
        { status: "overdue", transactionId: null, cashMinor: -50_000 },
      ]);
      expect(month.committed).toEqual(committedPayment);
      const agenda = await recurringProjection(db, spaceId, { ...september, from: september.asOf });
      expect(agenda.overdue).toEqual(monthly);
      expect(agenda.committed).toEqual(month.committed);
    }),
);

test.each([
  { source: "loan_payment", importance: "essential" },
  { source: "card_due", importance: "essential" },
  { source: "loan_payment", importance: "transfer" },
  { source: "card_due", importance: "transfer" },
] as const)(
  "[control:B20-TARGET-BALANCE] the overdue $source debits its $importance payer before November",
  ({ source, importance }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      const { payingAccountId, targetAccountId, cadence } = schedule;
      for (const date of monthlyHistory) await pay(date);
      await detectSeries(db, spaceId, rentDates.reminder);
      await db
        .update(recurringSeries)
        .set({ importance, nextExpected: "2026-11-10" })
        .where(eq(recurringSeries.spaceId, spaceId));
      const asOf = "2026-11-01";
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: payingAccountId,
        currency: "EUR",
        date: asOf,
        balanceMinor: 80_000,
        source: "derived",
      });
      const occurrenceId = uuid();
      await db.insert(billOccurrences).values({
        id: occurrenceId,
        spaceId,
        source,
        seriesId: null,
        targetAccountId,
        cadence,
        expectedDate: "2026-09-10",
        expectedMinor: 50_000,
        currency: "EUR",
      });
      const result = await recurringProjection(db, spaceId, { asOf, from: asOf, to: "2026-11-30" });
      expect(result).toMatchObject({
        overdue: [
          {
            source,
            occurrenceId,
            payingAccountId,
            importance,
            dueDate: "2026-09-10",
            status: "overdue",
            cashMinor: -50_000,
            projectedBalanceMinor: 30_000,
          },
        ],
        rows: [{ dueDate: "2026-11-10", projectedBalanceMinor: -20_000, mayNotBeCovered: true }],
        committed: importance === "transfer" ? [] : [{ currency: "EUR", amountMinor: 100_000 }],
        coverage: { state: "ready", reasons: [] },
      });
    }),
);

test("[control:B20-LINKED-MANUAL] a manual bill reserves the surviving Transaction after a merge", () =>
  withProjection(async (db, spaceId) => {
    const { transactionId, post } = await rentReminder(db, spaceId);
    const survivor = await post("Rent", rentDates.posted, -50_000);
    await db
      .update(transactions)
      .set({ mergedIntoId: survivor.transactionId })
      .where(eq(transactions.id, transactionId));
    await db.insert(billOccurrences).values({
      ...paidManualBill,
      spaceId,
      transactionId: survivor.transactionId,
    });
    const agenda = await recurringProjection(db, spaceId, { ...september, from: september.asOf });
    expect(agenda.overdue).toMatchObject([shortfall]);
    expect(agenda.committed).toEqual(committedPayment);
  }));

test("[control:B20-LINKED-MUTED] a muted series keeps its payment even within the same month", () =>
  withProjection(async (db, spaceId) => {
    const { accountId } = await history(db, spaceId);
    const [muted] = await db
      .update(recurringSeries)
      .set({ status: "muted" })
      .where(eq(recurringSeries.primaryAccountId, accountId))
      .returning({ id: recurringSeries.id });
    if (!muted) throw new Error("Missing muted series");
    const { transactionId } = await rentReminder(db, spaceId);
    await db.insert(billOccurrences).values({
      spaceId,
      source: "series",
      seriesId: muted.id,
      expectedDate: rentDates.posted,
      expectedMinor: 500,
      currency: "EUR",
      status: "paid_different",
      transactionId,
    });
    const month = await recurringProjection(db, spaceId, september);
    expect(month.rows).toMatchObject([shortfall]);
    expect(month.committed).toEqual(committedPayment);
  }));

test("[control:B20-LINKED-SPACE] another Space's payment on the same date leaves the owner's payment available", async () => {
  const foreign = await mintUser("projection-" + uuid() + "@sumdoor.localhost");
  try {
    await withProjection(async (db, spaceId, userId) => {
      const [away] = await db
        .select({ id: spaces.id })
        .from(spaces)
        .where(eq(spaces.ownerId, foreign.id));
      if (!away) throw new Error("Missing second Space");
      const post = await checking(db, away.id);
      const payment = await post("Rent", rentDates.posted, -50_000);
      await db.insert(billOccurrences).values({
        ...paidManualBill,
        spaceId: away.id,
        transactionId: payment.transactionId,
      });
      const { occurrenceId, transactionId } = await rentReminder(db, spaceId);
      await db.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
      const month = await recurringProjection(db, spaceId, september);
      expect(month.rows).toMatchObject([
        { occurrenceId, transactionId, status: "paid", cashMinor: null },
      ]);
      expect(month.committed).toEqual([]);
    });
  } finally {
    await foreign.drop();
  }
});

test.each([
  { feed: true, status: "expected", posted: "2026-09-10", projected: "paid" },
  { feed: false, status: "expected", posted: "2026-09-10", projected: "paid" },
  { feed: true, status: "skipped", posted: "2026-09-10", projected: "skipped" },
  { feed: true, status: "paid", posted: "2026-09-10", projected: "paid" },
  { feed: false, status: "expected", posted: "2026-09-11", projected: "late" },
  { feed: false, status: "expected", posted: "2026-09-09", projected: "paid" },
] as const)(
  "[control:B20-REMINDER-LOAN] history maps the $status loan to $projected for $posted with schedule=$feed",
  ({ feed, status, posted, projected }) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      for (const date of ["2026-06-10", "2026-07-10", "2026-08-10"]) await pay(date);
      await detectSeries(db, spaceId, "2026-09-07");
      await reminderEvents(db, spaceId, "2026-09-07");
      const dueDate = "2026-09-10";
      let original = null;
      if (status === "paid") {
        const post = await checking(db, spaceId);
        original = (await post("Original", dueDate, -50_000)).transactionId;
      }
      if (status !== "expected")
        await db
          .update(billOccurrences)
          .set({ status, transactionId: original })
          .where(eq(billOccurrences.spaceId, spaceId));
      const transactionId = await pay(posted);
      const occurrenceId = await backfillReminder(db, spaceId, schedule.payingAccountId, 40_000);
      const schedules = feed ? [{ ...schedule, dueDate }] : [];
      const read = (from: string) =>
        recurringProjection(db, spaceId, { ...september, from }, schedules);
      expect(await read(september.from)).toMatchObject({
        rows: [
          {
            dueDate,
            occurrenceId,
            status: projected,
            transactionId: status === "expected" ? transactionId : original,
            cashMinor: null,
            committedMinor: null,
            projectedBalanceMinor: 40_000,
            mayNotBeCovered: false,
          },
        ],
        overdue: [],
        committed: [],
      });
      expect(await read(september.asOf)).toMatchObject({ rows: [], overdue: [], committed: [] });
    }),
);

test("[control:B20-REMINDER-RENT] history and the daily check leave only October rent due", () =>
  withProjection(async (db, spaceId) => {
    const post = await checking(db, spaceId);
    for (const date of ["2026-06-10", "2026-07-10", "2026-08-10"])
      await post("Rent", date, -50_000);
    await detectSeries(db, spaceId, "2026-09-07");
    await reminderEvents(db, spaceId, "2026-09-07");
    await db
      .update(billOccurrences)
      .set({ overrideAmountMinor: 55_000 })
      .where(eq(billOccurrences.spaceId, spaceId));
    const { transactionId, accountId } = await post("Rent", "2026-09-10", -50_000);
    const occurrenceId = await backfillReminder(db, spaceId, accountId, 60_000);
    await detectSeries(db, spaceId, september.asOf, "daily");
    const read = (from: string) =>
      recurringProjection(db, spaceId, { ...september, from, to: "2026-10-31" });
    const october = {
      dueDate: "2026-10-10",
      projectedBalanceMinor: 10_000,
      mayNotBeCovered: false,
    };
    const totals = { overdue: [], committed: [{ currency: "EUR", amountMinor: 50_000 }] };
    expect(await read(september.from)).toMatchObject({
      ...totals,
      rows: [
        {
          dueDate: "2026-09-10",
          occurrenceId,
          status: "paid_different",
          amountMinor: 55_000,
          transactionId,
          cashMinor: null,
          committedMinor: null,
        },
        october,
      ],
    });
    expect(await read(september.asOf)).toMatchObject({ ...totals, rows: [october] });
  }));

test("[control:B20-PAYDAY] off advances confirmed income once and exposes the rent shortfall", () =>
  withProjection(async (db, spaceId) => {
    const post = await checking(db, spaceId);
    const payday = "2026-10-25";
    for (const month of ["07", "08", "09"]) {
      await post("Salary", "2026-" + month + "-25", 100_000);
      await post("Rent", "2026-" + month + "-26", -150_000);
    }
    await detectSeries(db, spaceId, "2026-09-30");
    const confirmed = await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.spaceId, spaceId))
      .returning();
    const salary = confirmed.find((row) => row.direction === "inflow");
    if (!salary) throw new Error("Missing salary");
    await setRecurringDetection(db, spaceId, "off");
    for (const month of ["08", "09", "10"]) await post("Other", "2026-" + month + "-25", 100_000);
    const { transactionId, accountId } = await post("Salary", payday, 100_000);
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId,
      date: payday,
      balanceMinor: 100_000,
      currency: "EUR",
      source: "derived",
    });
    for (const source of [{ transactionId }, { transactionId }, "daily"] as const)
      expect(await detectSeries(db, spaceId, payday, source)).toEqual([]);
    const result = await recurringProjection(db, spaceId, {
      from: payday,
      to: "2026-10-26",
      asOf: payday,
    });
    expect(result.rows).toMatchObject([
      {
        dueDate: "2026-10-26",
        projectedBalanceMinor: -50_000,
        mayNotBeCovered: true,
      },
    ]);
    expect(result.income).toEqual([]);
    const current = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.spaceId, spaceId));
    expect(current).toHaveLength(2);
    expect(current.find((row) => row.id === salary.id)).toMatchObject({
      memberTransactionIds: [...salary.memberTransactionIds, transactionId],
      evidenceIds: [...salary.evidenceIds, transactionId],
      lastSeen: payday,
      nextExpected: "2026-11-25",
    });
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
    ).toEqual([]);
  }));

async function deliverHistory(
  db: Db,
  spaceId: string,
  event: string,
  payload: DomainEvent["payload"],
) {
  const handler = defaultActivityRegistry
    .consumersFor(event)
    .find((c) => c.id === "recurring.storage");
  if (handler?.kind !== "inline") throw new Error("Missing Recurring consumer");
  await handler.run(
    {
      envelope: { spaceId, actorKind: "system", door: null, correlationId: uuid() },
      event: { event, keyParts: [uuid()], payload },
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

async function unlinkPayment(db: Db, spaceId: string, userId: string, transactionId: string) {
  await db.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
  const [pair] = await db
    .delete(transfers)
    .where(eq(transfers.outflowTxnId, transactionId))
    .returning();
  await db.execute(serviceContextStatement(null));
  if (!pair) throw new Error("Missing transfer");
  await db
    .update(transactions)
    .set({ transferId: null, kind: "standard" })
    .where(eq(transactions.transferId, pair.id));
}

test.each(["exclude", "delete", "undo", "merge", "supersede"] as const)(
  "[control:B20-SCHEDULE-LINK] a scheduled payment with no series ID follows %s",
  (operation) =>
    withProjection(async (db, spaceId, userId) => {
      const { pay, schedule } = await loan(db, spaceId);
      const { targetAccountId, payingAccountId: accountId, cadence } = schedule;
      const dueDate = "2026-10-10";
      const asOf = operation === "exclude" ? dueDate : "2026-10-11";
      for (const date of ["2026-07-10", "2026-08-10", "2026-09-10"]) await pay(date);
      await detectSeries(db, spaceId, "2026-09-11");
      const id = uuid();
      await db.insert(billOccurrences).values({
        spaceId,
        id,
        source: operation === "supersede" ? "card_due" : "loan_payment",
        targetAccountId,
        cadence,
        expectedDate: dueDate,
        expectedMinor: 50_000,
        currency: "EUR",
      });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        date: asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      const transactionId = await pay(dueDate);
      const events = await detectSeries(db, spaceId, asOf, { transactionId });
      expect(events.filter((e) => e.event === "bill.paid")).toMatchObject([
        { payload: { occurrenceId: id, transactionId } },
      ]);
      const bills = () =>
        db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId));
      expect(await bills()).toMatchObject([{ id, seriesId: null, status: "paid", transactionId }]);
      await unlinkPayment(db, spaceId, userId, transactionId);
      const moved = operation === "merge" || operation === "supersede";
      const survivor = moved ? await pay(dueDate) : null;
      const importBatchId = uuid();
      await withPinnedDay(asOf, async () => {
        if (survivor) {
          await db
            .update(transactions)
            .set(operation === "merge" ? { mergedIntoId: survivor } : { supersededById: survivor })
            .where(eq(transactions.id, transactionId));
          await deliverHistory(
            db,
            spaceId,
            operation === "merge" ? "duplicate.merged" : "transaction.canonical_moved",
            { loserId: transactionId, canonicalId: survivor },
          );
        } else {
          await db
            .update(transactions)
            .set(operation === "exclude" ? { status: "excluded" } : { removedAt: asOf })
            .where(eq(transactions.id, transactionId));
          if (operation === "undo")
            await deliverHistory(db, spaceId, "import.undone", {
              importBatchId,
              softDeletedIds: [transactionId],
            });
          else
            await deliverHistory(db, spaceId, "transaction.updated", {
              transactionId,
              diff: [{ field: operation === "exclude" ? "status" : "removed_at" }],
            });
        }
      });
      const read = () =>
        recurringProjection(db, spaceId, { asOf, from: dueDate, to: asOf }, [
          { ...schedule, dueDate },
        ]);
      const status = moved ? "paid" : asOf === dueDate ? "expected" : "overdue";
      expect((await read()).rows).toMatchObject([
        {
          occurrenceId: id,
          status,
          transactionId: survivor,
          cashMinor: moved ? null : -50_000,
          projectedBalanceMinor: moved ? 40_000 : -10_000,
          mayNotBeCovered: !moved,
        },
      ]);
      expect(await bills()).toMatchObject([
        { id, seriesId: null, status, transactionId: survivor },
      ]);
      if (operation !== "undo") return;
      await db
        .update(transactions)
        .set({ removedAt: null })
        .where(eq(transactions.id, transactionId));
      await deliverHistory(db, spaceId, "import.restored", {
        importBatchId,
        restoredIds: [transactionId],
      });
      expect((await read()).rows).toMatchObject([
        { occurrenceId: id, status: "paid", transactionId, cashMinor: null },
      ]);
    }),
);

test("[control:B20-SCHEDULE-LINK-MANUAL] a payment outside series evidence reopens independently", () =>
  withProjection(async (db, spaceId) => {
    const post = await checking(db, spaceId);
    const { transactionId } = await post("One bill", "2026-10-10", -500);
    await db.insert(billOccurrences).values({
      spaceId,
      source: "manual",
      transactionId,
      status: "paid",
      expectedDate: "2026-10-10",
      expectedMinor: 500,
      currency: "EUR",
    });
    await db
      .update(transactions)
      .set({ status: "excluded" })
      .where(eq(transactions.id, transactionId));
    await withPinnedDay("2026-10-11", () =>
      deliverHistory(db, spaceId, "transaction.updated", {
        transactionId,
        diff: [{ field: "status" }],
      }),
    );
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
    ).toMatchObject([{ status: "overdue", transactionId: null }]);
  }));

const earlyPayment = {
  prior: ["07-01", "08-01", "09-01"],
  posted: "2026-09-30",
  due: "2026-10-01",
  next: "2026-11-01",
  asOf: "2026-10-20",
};
const latePayment = {
  prior: ["07-31", "08-31", "09-30"],
  posted: "2026-11-01",
  due: "2026-10-31",
  next: "2026-11-30",
  asOf: "2026-11-02",
};
const earlyAfterGap = {
  ...earlyPayment,
  prior: ["06-01", "07-01", "08-01"],
  missed: "2026-09-01",
};
const lateAfterGap = {
  ...latePayment,
  prior: ["06-30", "07-31", "08-31"],
  missed: "2026-09-30",
};

async function importPayment(
  db: Db,
  spaceId: string,
  accountId: string,
  posted: string,
  displayName: string,
  amountMinor: number,
) {
  const importBatchId = uuid();
  const transactionId = uuid();
  await db.insert(importBatches).values({
    id: importBatchId,
    spaceId,
    accountId,
    source: "csv",
    fileSha256: "a".repeat(64),
    signage: "outflow_negative",
    rowCount: 1,
    status: "completed",
  });
  await db.insert(transactions).values({
    id: transactionId,
    spaceId,
    accountId,
    importBatchId,
    displayName,
    bookedDate: posted,
    currency: "EUR",
    amountMinor,
    status: "posted",
  });

  return { importBatchId, transactionId, posted };
}

async function undoAndRestoreImport(
  db: Db,
  spaceId: string,
  { importBatchId, transactionId, posted }: Awaited<ReturnType<typeof importPayment>>,
) {
  return withPinnedDay(posted, async () => {
    await db
      .update(transactions)
      .set({ removedAt: posted })
      .where(eq(transactions.id, transactionId));
    await deliverHistory(db, spaceId, "import.undone", {
      importBatchId,
      softDeletedIds: [transactionId],
    });
    const undone = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.spaceId, spaceId));
    await db
      .update(transactions)
      .set({ removedAt: null })
      .where(eq(transactions.id, transactionId));
    await deliverHistory(db, spaceId, "import.restored", {
      importBatchId,
      restoredIds: [transactionId],
    });
    return undone;
  });
}

test.each([latePayment, earlyPayment])(
  "[control:B20-RESTORED-DATE] restoring $posted keeps the next payment after $due",
  ({ prior, posted, due, next, asOf }) =>
    withProjection(async (db, spaceId) => {
      const post = await checking(db, spaceId);
      const [first, ...rest] = prior;
      if (!first) throw new Error("Missing first payment");
      const { accountId } = await post("Rent", "2026-" + first, -50_000);
      for (const date of rest) await post("Rent", "2026-" + date, -50_000);
      await detectSeries(db, spaceId, posted);
      const payment = await importPayment(db, spaceId, accountId, posted, "Rent", -50_000);
      const { transactionId, importBatchId } = payment;
      expect(
        (await detectSeries(db, spaceId, posted, { importBatchId })).filter(
          (e) => e.event === "bill.paid",
        ),
      ).toMatchObject([{ payload: { transactionId } }]);
      const read = () =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
      expect(await undoAndRestoreImport(db, spaceId, payment)).toMatchObject([
        { nextExpected: due },
      ]);
      const restored = await read();
      await detectSeries(db, spaceId, asOf, "daily");
      const result = await recurringProjection(db, spaceId, {
        asOf,
        from: "2026-11-01",
        to: "2026-11-30",
      });
      expect({ restored, daily: await read(), rows: result.rows }).toMatchObject({
        restored: [{ lastSeen: posted, nextExpected: next }],
        daily: [{ status: "mature", nextExpected: next }],
        rows: [{ dueDate: next, cashMinor: -50_000 }],
      });
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toMatchObject([
        { expectedDate: due, transactionId, status: posted > due ? "late" : "paid" },
      ]);
    }),
);

async function restoreSalary(
  db: Db,
  spaceId: string,
  { prior, posted, due, next, missed }: typeof earlyPayment & { missed?: string },
  { mode, includeRent }: { mode: "auto" | "off"; includeRent?: boolean },
) {
  const post = await checking(db, spaceId);
  const [first, ...rest] = prior;
  if (!first) throw new Error("Missing first salary");
  const { accountId } = await post("Salary", "2026-" + first, 100_000);
  for (const date of rest) await post("Salary", "2026-" + date, 100_000);
  if (includeRent) {
    for (const month of ["07", "08", "09"]) await post("Rent", "2026-" + month + "-02", -150_000);
  }
  await detectSeries(db, spaceId, missed ? "2026-09-02" : "2026-09-30");
  const confirmed = await db
    .update(recurringSeries)
    .set({ userConfirmed: true })
    .where(eq(recurringSeries.spaceId, spaceId))
    .returning();
  const salary = confirmed.find((row) => row.direction === "inflow");
  if (!salary) throw new Error("Missing salary");
  await setRecurringDetection(db, spaceId, mode);
  const payment = await importPayment(db, spaceId, accountId, posted, "Salary", 100_000);
  await detectSeries(db, spaceId, posted, { importBatchId: payment.importBatchId });
  const read = () => db.select().from(recurringSeries).where(eq(recurringSeries.id, salary.id));
  expect(await read()).toMatchObject([{ lastSeen: posted, nextExpected: next }]);
  const undone = await undoAndRestoreImport(db, spaceId, payment);
  expect(undone.find((row) => row.id === salary.id)).toMatchObject({ nextExpected: missed ?? due });
  expect(
    await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
  ).toEqual([]);
  return { accountId, read };
}

test.each([
  { ...earlyPayment, history: "complete history" },
  { ...earlyAfterGap, history: "a missed September payment" },
])(
  "[control:B20-RESTORED-SHORTFALL] restoring early salary without a stored bill keeps the October rent shortfall with detection off and $history",
  (payment) =>
    withProjection(async (db, spaceId) => {
      const { accountId, read } = await restoreSalary(db, spaceId, payment, {
        mode: "off",
        includeRent: true,
      });
      const asOf = "2026-10-01";
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        date: asOf,
        balanceMinor: 100_000,
        currency: "EUR",
        source: "derived",
      });
      const { rows, income } = await recurringProjection(db, spaceId, {
        asOf,
        from: asOf,
        to: "2026-10-02",
      });
      expect({ salary: await read(), rows, income }).toMatchObject({
        salary: [{ lastSeen: "2026-09-30", nextExpected: "2026-11-01" }],
        rows: [{ dueDate: "2026-10-02", projectedBalanceMinor: -50_000, mayNotBeCovered: true }],
        income: [],
      });
    }),
);

async function checkNovember(
  db: Db,
  spaceId: string,
  { asOf, posted, next }: typeof earlyPayment,
  cashMinor: number,
) {
  const { lastSeen, nextExpected, status } = recurringSeries;
  const read = () =>
    db
      .select({ lastSeen, nextExpected, status })
      .from(recurringSeries)
      .where(eq(recurringSeries.spaceId, spaceId));
  const restored = await read();
  const { rows } = await recurringProjection(db, spaceId, {
    asOf,
    from: "2026-11-01",
    to: "2026-11-30",
  });
  await detectSeries(db, spaceId, asOf, "daily");
  expect({ restored, rows, daily: await read() }).toMatchObject({
    restored: [{ lastSeen: posted, nextExpected: next }],
    rows: [{ dueDate: next, cashMinor }],
    daily: [{ status: "mature", nextExpected: next }],
  });
}

test.each([earlyPayment, latePayment])(
  "[control:B20-RESTORED-SALARY] restoring salary on $posted without a stored bill keeps $next due",
  (payment) =>
    withProjection(async (db, spaceId) => {
      await restoreSalary(db, spaceId, payment, { mode: "auto" });
      await checkNovember(db, spaceId, payment, 100_000);
    }),
);

test("[control:B20-GAP-SALARY] restoring late salary after a missed September payment keeps November 30 due with detection off", () =>
  withProjection(async (db, spaceId) => {
    await restoreSalary(db, spaceId, lateAfterGap, { mode: "off" });
    await checkNovember(db, spaceId, lateAfterGap, 100_000);
  }));

test.each([
  { ...latePayment, missed: null, history: "complete history" },
  { ...earlyPayment, missed: null, history: "complete history" },
  { ...lateAfterGap, history: "a missed September payment" },
  { ...earlyAfterGap, history: "a missed September payment" },
])(
  "[control:B20-RESTORED-RENT] reinstating rent on $posted without a stored bill keeps $next due with $history",
  (payment) =>
    withProjection(async (db, spaceId) => {
      const { prior, posted, due, next, missed } = payment;
      const post = await checking(db, spaceId);
      for (const date of prior) await post("Rent", "2026-" + date, -150_000);
      const september = missed && (await post("Rent", missed, -150_000));
      const { transactionId } = await post("Rent", posted, -150_000);
      await detectSeries(db, spaceId, posted, "history");
      const read = () =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
      expect(await read()).toMatchObject([{ lastSeen: posted, nextExpected: next }]);
      await withPinnedDay(posted, async () => {
        const update = async (id: string, status: "excluded" | "posted") => {
          await db.update(transactions).set({ status }).where(eq(transactions.id, id));
          await deliverHistory(db, spaceId, "transaction.updated", {
            transactionId: id,
            diff: [{ field: "status" }],
          });
        };
        if (september) await update(september.transactionId, "excluded");
        await update(transactionId, "excluded");
        expect(await read()).toMatchObject([{ nextExpected: missed ?? due }]);
        await update(transactionId, "posted");
      });
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toEqual([]);
      await checkNovember(db, spaceId, payment, -150_000);
    }),
);

test.each(["prior switch", "new switch", "price change", "old rule"] as const)(
  "[control:B20-LIVE-RULE] confirmed payments use the current payer and amount despite %s",
  (change) =>
    withProjection(async (db, spaceId) => {
      const original = await checking(db, spaceId);
      const other = await checking(db, spaceId);
      const post = change === "prior switch" ? other : original;
      const drift = change === "price change" || change === "old rule";
      const expectedMinor = drift ? 1400 : 1000;
      await original("Rent", "2026-06-10", -1000);
      await original("Rent", "2026-07-10", -1000);
      await detectSeries(db, spaceId, "2026-07-11");
      const [initial] = await db
        .select()
        .from(recurringSeries)
        .where(eq(recurringSeries.spaceId, spaceId));
      if (!initial) throw new Error("Missing series");
      await post("Rent", "2026-08-10", drift ? -1200 : -1000);
      await post("Rent", "2026-09-10", -expectedMinor);
      await detectSeries(db, spaceId, "2026-09-11");
      const [confirmed] = await db
        .update(recurringSeries)
        .set({
          userConfirmed: true,
          ...(change === "old rule" && { matchRule: initial.matchRule }),
        })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      expect(confirmed).toMatchObject({ id: initial.id, expectedMinor, status: "mature" });
      await setRecurringDetection(db, spaceId, "off");
      const next = change === "new switch" ? other : post;
      const due = "2026-10-10";
      const detect = (transactionId: string) => detectSeries(db, spaceId, due, { transactionId });
      for (const invalid of [
        await next("Other", due, -expectedMinor),
        await next("Rent", due, change === "old rule" ? -1000 : drift ? -1751 : -1251),
      ])
        expect(await detect(invalid.transactionId)).toEqual([]);
      const { transactionId, accountId } = await next("Rent", due, -expectedMinor);
      expect(await detect(transactionId)).toMatchObject([
        { event: "bill.paid", payload: { seriesId: initial.id, transactionId } },
      ]);
      expect(await detect(transactionId)).toEqual([]);
      if (change !== "old rule" && change !== "new switch")
        expect(confirmed?.matchRule).toMatchObject({
          account_id: accountId,
          amount_min_minor: drift ? 1050 : 750,
          amount_max_minor: drift ? 1750 : 1250,
        });
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
      ).toMatchObject([
        { id: initial.id, primaryAccountId: accountId, nextExpected: "2026-11-10" },
      ]);
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toMatchObject([{ status: "paid", transactionId, expectedDate: due }]);
    }),
);

test.each([
  { dates: ["2026-06-30", "2026-07-31", "2026-09-01"], due: "2026-09-30" },
  { dates: ["2026-07-01", "2026-08-01", "2026-08-31"], due: "2026-10-01" },
])(
  "[control:B20-IMPORT-SLOT] the first import pays $due after a shifted instalment",
  ({ dates, due }) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      const importBatchId = uuid();
      await db.insert(importBatches).values({
        id: importBatchId,
        spaceId,
        accountId: schedule.payingAccountId,
        source: "csv",
        fileSha256: "b".repeat(64),
        signage: "outflow_negative",
        rowCount: 4,
        status: "completed",
      });
      for (const day of dates) await pay(day, importBatchId);
      const transactionId = await pay(due, importBatchId);
      const run = () => detectSeries(db, spaceId, due, { importBatchId });
      const paid = (await run()).filter((event) => event.event === "bill.paid");
      const bills = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.spaceId, spaceId));
      expect({ paid, bills }).toMatchObject({
        paid: [{ payload: { transactionId } }],
        bills: [{ expectedDate: due, status: "paid", transactionId }],
      });
      expect((await run()).filter((event) => event.event === "bill.paid")).toEqual([]);
    }),
);

test.each([
  { source: "loan_payment", importance: "essential" },
  { source: "card_due", importance: "transfer" },
] as const)(
  "[control:B20-FEED-BALANCE] the September $source reduces the $importance payer's October balance",
  ({ source, importance }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      for (const date of monthlyHistory) await pay(date);
      await detectSeries(db, spaceId, rentDates.reminder);
      const [series] = await db
        .update(recurringSeries)
        .set({ importance, nextExpected: "2026-10-10" })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      if (!series) throw new Error("Missing loan series");
      const { payingAccountId, targetAccountId, cadence, currency } = schedule;
      const { accountId } = await (await checking(db, spaceId))("Other", range.asOf, 1);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: payingAccountId,
        currency,
        date: range.asOf,
        balanceMinor: 80_000,
        source: "derived",
      });
      const dueDate = "2026-09-10";
      const read = () =>
        recurringProjection(db, spaceId, { ...range, to: "2026-10-31" }, [
          {
            ...schedule,
            source,
            dueDate,
            payingAccountId: accountId,
            importance: importance === "essential" ? "transfer" : "essential",
          },
        ]);
      const expected = {
        source,
        seriesId: series.id,
        dueDate,
        payingAccountId,
        importance,
        status: "overdue",
      };
      expect(await read()).toMatchObject({
        overdue: [
          {
            ...expected,
            projectedBalanceMinor: 30_000,
            committedMinor: importance === "essential" ? 50_000 : null,
          },
        ],
        rows: [{ dueDate: "2026-10-10", projectedBalanceMinor: -20_000, mayNotBeCovered: true }],
        committed: importance === "transfer" ? [] : [{ currency, amountMinor: 100_000 }],
      });
      await db.insert(billOccurrences).values({
        spaceId,
        source,
        targetAccountId,
        cadence,
        expectedDate: dueDate,
        currency,
        expectedMinor: 50_000,
        overrideAmountMinor: 55_000,
      });
      expect(await read()).toMatchObject({
        overdue: [{ ...expected, cashMinor: -55_000 }],
        rows: [{ projectedBalanceMinor: -25_000 }],
        committed: importance === "transfer" ? [] : [{ currency, amountMinor: 105_000 }],
      });
    }),
);

const beforePayment = { from: "2026-09-09", asOf: "2026-09-09", to: "2026-10-31" };

test.each([
  { expectedDate: "2026-09-10", status: "late", projected: "expected", amount: 50_000 },
  { expectedDate: "2026-09-08", status: "late", projected: "overdue", amount: 50_000 },
  { expectedDate: "2026-09-10", status: "paid_different", projected: "expected", amount: 55_000 },
] as const)(
  "[control:B20-ASOF-BALANCE] $status rent due $expectedDate is $projected on September 9",
  ({ expectedDate, status, projected, amount }) =>
    withProjection(async (db, spaceId, userId) => {
      const post = await checking(db, spaceId);
      for (const date of monthlyHistory) await post("Rent", date, -50_000);
      await detectSeries(db, spaceId, rentDates.reminder, "history");
      const { accountId, transactionId } = await post("Rent", "2026-09-11", -50_000);
      const [series] = await db
        .update(recurringSeries)
        .set({ nextExpected: "2026-10-10" })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      if (!series) throw new Error("Missing rent series");
      await db.insert(billOccurrences).values({
        spaceId,
        seriesId: series.id,
        source: "series",
        expectedDate,
        expectedMinor: 50_000,
        overrideAmountMinor: amount === 50_000 ? null : amount,
        currency: "EUR",
        status,
        transactionId,
      });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        currency: "EUR",
        date: beforePayment.asOf,
        balanceMinor: 80_000,
        source: "derived",
      });
      await db.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
      const result = await recurringProjection(db, spaceId, beforePayment);
      expect([...result.overdue, ...result.rows]).toMatchObject([
        {
          dueDate: expectedDate,
          status: projected,
          transactionId: null,
          cashMinor: -amount,
          projectedBalanceMinor: 80_000 - amount,
        },
        { dueDate: "2026-10-10", projectedBalanceMinor: 30_000 - amount, mayNotBeCovered: true },
      ]);
      expect(result.overdue).toHaveLength(projected === "overdue" ? 1 : 0);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000 + amount }]);
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
      ).toMatchObject([{ transactionId, status }]);
    }),
);

test.each(["2026-09-09", "2026-09-11"])(
  "[control:B20-ASOF-LINK] a September 12 payment leaves an invoice open on %s",
  (asOf) =>
    withProjection(async (db, spaceId) => {
      const post = await checking(db, spaceId);
      const { transactionId, accountId } = await post("Invoice", "2026-09-12", -50_000);
      await confirmInvoice(db, spaceId, transactionId);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        currency: "EUR",
        date: asOf,
        balanceMinor: 80_000,
        source: "derived",
      });
      const read = () => recurringProjection(db, spaceId, { ...september, from: asOf, asOf });
      const result = await read();
      expect([...result.overdue, ...result.rows]).toMatchObject([
        {
          source: "invoice",
          status: asOf < rentDates.posted ? "expected" : "overdue",
          transactionId: null,
          cashMinor: -50_000,
          projectedBalanceMinor: 30_000,
        },
      ]);
      expect(result.committed).toEqual(committedPayment);
      await db
        .update(transactions)
        .set({ authorizedDate: "2026-09-08" })
        .where(eq(transactions.id, transactionId));
      const settled = await recurringProjection(db, spaceId, { ...september, asOf });
      expect(settled.rows).toMatchObject([{ status: "late", transactionId, cashMinor: null }]);
      expect(settled.committed).toEqual([]);
    }),
);

test.each(["pending", "excluded", "removed", "merged", "superseded"] as const)(
  "[control:B20-ASOF-HIDDEN] Transactions with state %s cannot settle an older invoice",
  (state) =>
    withProjection(async (db, spaceId) => {
      const post = await checking(db, spaceId);
      const { transactionId } = await post("Invoice", rentDates.posted, -50_000);
      await confirmInvoice(db, spaceId, transactionId);
      const other = await post("Other", rentDates.posted, -50_000);
      const change =
        state === "removed"
          ? { removedAt: new Date().toISOString() }
          : state === "merged"
            ? { mergedIntoId: other.transactionId }
            : state === "superseded"
              ? { supersededById: other.transactionId }
              : { status: state };
      await db.update(transactions).set(change).where(eq(transactions.id, transactionId));
      const result = await recurringProjection(db, spaceId, { ...september, from: september.asOf });
      expect(result.overdue).toMatchObject([
        { source: "invoice", status: "overdue", transactionId: null, cashMinor: -50_000 },
      ]);
      expect(result.committed).toEqual(committedPayment);
    }),
);

test.each([
  { paid: "2026-09-08", asOf: "2026-09-09", status: "paid" },
  { paid: "2026-09-10", asOf: "2026-09-10", status: "paid" },
  { paid: "2026-09-11", asOf: "2026-09-11", status: "late" },
])(
  "[control:B20-ASOF-COVERED] the $paid invoice payment stays settled on $asOf",
  ({ paid, asOf, status }) =>
    withProjection(async (db, spaceId) => {
      const post = await checking(db, spaceId);
      const { transactionId } = await post("Invoice", paid, -50_000);
      await confirmInvoice(db, spaceId, transactionId);
      expect(await recurringProjection(db, spaceId, { ...september, asOf })).toMatchObject({
        rows: [{ status, transactionId, cashMinor: null, committedMinor: null }],
        committed: [],
      });
    }),
);

async function mergePayments(
  db: Db,
  spaceId: string,
  userId: string,
  loserId: string,
  canonicalId: string,
) {
  const [aId, bId] = orderedIds(loserId, canonicalId);
  const candidateId = uuid();
  await db.insert(duplicateCandidates).values({
    spaceId,
    id: candidateId,
    aId,
    bId,
    tier: 4,
    score: 1,
    evidence: { sameAmount: true },
  });
  const input = { candidateId, choice: canonicalId };
  const principal = userPrincipal(userId, spaceId);
  const hooks = { requestId: uuid(), triggerAfterCommit: () => {} };
  await db.execute(rlsContextStatement(principal));
  const preview = await previewMerge(db, spaceId, input);
  if (!preview.ok) throw new Error(JSON.stringify(preview.refusal));
  const change = await confirmMerge(
    db,
    spaceId,
    { ...input, effect: preview.result.effect },
    hooks,
  );
  if (!change.ok) throw new Error(JSON.stringify(change.refusal));
  const [audit] = await emit(
    db,
    { spaceId, actorId: userId, actorKind: "user", correlationId: hooks.requestId, door: "trpc" },
    change.events,
  );
  if (!audit?.activityId) throw new Error("Missing merge audit");
  const id = audit.activityId;
  await db.execute(serviceContextStatement(null));
  expect(change.events.map((event) => event.event)).toEqual([
    "duplicate.merged",
    "transaction.canonical_moved",
  ]);
  for (const event of change.events) await deliverHistory(db, spaceId, event.event, event.payload);
  return async () => {
    await db.execute(rlsContextStatement(principal));
    const undo = await undoActivity(db, principal, id, () => {}, { ...hooks, requestId: uuid() });
    await db.execute(serviceContextStatement(null));
    const move = undo.events.find((event) => event.event === "transaction.canonical_moved");
    if (!move) throw new Error("Missing attachment move");
    expect(move.payload).toMatchObject({
      direction: "undo",
      canonicalId: loserId,
      loserId: canonicalId,
    });
    await deliverHistory(db, spaceId, move.event, move.payload);
  };
}

test("[control:B20-CLAIM-INVOICES] merge leaves one invoice due and undo restores both original payments", () =>
  withProjection(async (db, spaceId, userId) =>
    withPinnedDay(september.asOf, async () => {
      const post = await checking(db, spaceId);
      const { transactionId: loser } = await post("Invoice", rentDates.posted, -50_000);
      const { transactionId: survivor } = await post("Invoice", rentDates.posted, -50_000);
      const first = await confirmInvoice(db, spaceId, loser);
      const second = await confirmInvoice(db, spaceId, survivor);
      const read = () =>
        db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.spaceId, spaceId))
          .orderBy(billOccurrences.id);
      const original = await read();
      const undo = await mergePayments(db, spaceId, userId, loser, survivor);
      const merged = await read();
      expect(merged.filter((row) => row.transactionId !== null)).toMatchObject([
        { inboxItemId: second, transactionId: survivor, status: "paid" },
      ]);
      expect(merged.find((row) => row.inboxItemId === first)).toMatchObject({
        status: "overdue",
        transactionId: null,
      });
      expect(
        await recurringProjection(db, spaceId, { ...september, from: september.asOf }),
      ).toMatchObject({
        overdue: [{ inboxItemId: first, cashMinor: -50_000, transactionId: null }],
        committed: committedPayment,
      });
      await backfillInvoices(db, spaceId);
      expect(await read()).toEqual(merged);
      await undo();
      expect(
        await db.select().from(attachments).where(eq(attachments.inboxItemId, first)),
      ).toMatchObject([{ transactionId: loser }]);
      expect(await read()).toEqual(original);
      const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
      expect(audit.filter((a) => a.type === "bill_paid")).toHaveLength(2);
    }),
  ));

test.each(["invoice", "series"])(
  "[control:B20-CLAIM-SERIES] merge preserves invoice priority when the %s payment moves",
  (source) =>
    withProjection(async (db, spaceId, userId) =>
      withPinnedDay(september.asOf, async () => {
        const post = await checking(db, spaceId);
        for (const date of monthlyHistory) await post("Rent", date, -50_000);
        await detectSeries(db, spaceId, rentDates.reminder);
        const { transactionId: rent } = await post("Rent", rentDates.posted, -50_000);
        await detectSeries(db, spaceId, september.asOf, { transactionId: rent });
        const { transactionId: invoice } = await post("Rent", rentDates.posted, -50_000);
        const inboxItemId = await confirmInvoice(db, spaceId, invoice);
        const survivor = source === "invoice" ? rent : invoice;
        await mergePayments(db, spaceId, userId, source === "invoice" ? invoice : rent, survivor);
        const rows = await db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.spaceId, spaceId));
        expect(rows.filter((row) => row.transactionId !== null)).toMatchObject([
          { inboxItemId, transactionId: survivor, status: "paid" },
        ]);
        expect(rows.filter((row) => row.source === "series")).toMatchObject([
          { status: "overdue", transactionId: null },
        ]);
        expect(
          await recurringProjection(db, spaceId, { ...september, from: september.asOf }),
        ).toMatchObject({
          overdue: [{ source: "series", cashMinor: -50_000, transactionId: null }],
          committed: committedPayment,
        });
      }),
    ),
);

test.each(["delete", "undo", "exclude", "pending", "merge", "detach", "replace"] as const)(
  "[control:B20-CLAIM-REMOVAL] an invoice loses invalid payment evidence after %s",
  (operation) =>
    withProjection(async (db, spaceId) => {
      const post = await checking(db, spaceId);
      const { transactionId } = await post("Invoice", rentDates.posted, -50_000);
      const inboxItemId = await confirmInvoice(db, spaceId, transactionId);
      const stored = () =>
        db.select().from(billOccurrences).where(eq(billOccurrences.inboxItemId, inboxItemId));
      const importBatchId = uuid();
      const asOf = operation === "exclude" ? rentDates.posted : september.asOf;
      await withPinnedDay(asOf, async () => {
        if (operation === "detach") {
          await db.delete(attachments).where(eq(attachments.inboxItemId, inboxItemId));
          await backfillInvoices(db, spaceId);
        } else if (operation === "merge" || operation === "replace") {
          const { transactionId: canonicalId } = await post("Invoice", rentDates.posted, -50_000);
          if (operation === "merge") {
            await db
              .update(transactions)
              .set({ status: "pending" })
              .where(eq(transactions.id, canonicalId));
            await db
              .update(transactions)
              .set({ mergedIntoId: canonicalId })
              .where(eq(transactions.id, transactionId));
          } else await confirmInvoice(db, spaceId, canonicalId);
          await db
            .update(attachments)
            .set({ transactionId: canonicalId })
            .where(eq(attachments.inboxItemId, inboxItemId));
          await deliverHistory(db, spaceId, "transaction.canonical_moved", {
            canonicalId,
            loserId: transactionId,
          });
        } else {
          const removed = operation === "undo" || operation === "delete";
          await db
            .update(transactions)
            .set(
              removed
                ? { removedAt: asOf }
                : { status: operation === "exclude" ? "excluded" : "pending" },
            )
            .where(eq(transactions.id, transactionId));
          if (operation === "undo")
            await deliverHistory(db, spaceId, "import.undone", {
              importBatchId,
              softDeletedIds: [transactionId],
            });
          else
            await deliverHistory(db, spaceId, "transaction.updated", {
              transactionId,
              diff: [{ field: removed ? "removed_at" : "status" }],
            });
        }
        expect(await stored()).toMatchObject([
          { transactionId: null, status: asOf === rentDates.posted ? "expected" : "overdue" },
        ]);
        if (operation === "undo" || operation === "delete") {
          await db
            .update(transactions)
            .set({ removedAt: null })
            .where(eq(transactions.id, transactionId));
          if (operation === "undo")
            await deliverHistory(db, spaceId, "import.restored", {
              importBatchId,
              restoredIds: [transactionId],
            });
          else
            await deliverHistory(db, spaceId, "transaction.updated", {
              transactionId,
              diff: [{ field: "removed_at" }],
            });
          expect(await stored()).toMatchObject([{ transactionId, status: "paid" }]);
        }
      });
    }),
);

async function moveChangedAmount(db: Db, spaceId: string, loserId: string, canonicalId: string) {
  async function move(undo: boolean) {
    await db
      .update(transactions)
      .set({ mergedIntoId: undo ? null : canonicalId })
      .where(eq(transactions.id, loserId));
    const from = undo ? canonicalId : loserId;
    const to = undo ? loserId : canonicalId;
    await db
      .update(attachments)
      .set({ transactionId: to })
      .where(eq(attachments.transactionId, from));
    await deliverHistory(db, spaceId, "transaction.canonical_moved", {
      loserId: from,
      canonicalId: to,
      direction: undo ? "undo" : "forward",
    });
  }
  await move(false);
  return () => move(true);
}

const onTime = { date: rentDates.posted, amount: -50_000, status: "paid" };
const late = { ...onTime, date: september.asOf, status: "late" };
const different = { ...onTime, amount: -55_000, status: "paid_different" };

async function correctProviderAmount(
  db: Db,
  spaceId: string,
  {
    accountId,
    providerTxnId,
    transactionId,
  }: { accountId: string; providerTxnId: string; transactionId: string },
  amountMinor: number,
) {
  const envelope = { spaceId, actorKind: "system" as const, door: null, correlationId: uuid() };
  const { events } = await replayPending(db, {
    kind: "modify",
    spaceId,
    accountId,
    provider: "plaid",
    providerTxnId,
    source: { origin: "live" },
    amountMinor,
  });
  const failures = await dispatchConsumers(envelope, events, {
    transact: (work) => work(db),
    log: { info() {}, error() {} },
    triggerChildrenAndWait: async (children) => ({
      outcomes: children.map(({ entityId }) => ({
        entityId,
        ok: true,
        output: null,
        runId: uuid(),
      })),
      failedEntityIds: [],
    }),
  });
  expect(failures).toEqual([]);
  expect(events.find((e) => e.event === "transaction.updated")?.payload).toMatchObject({
    transactionId,
    diff: expect.arrayContaining([expect.objectContaining({ field: "amount_minor" })]),
  });
}

async function settledSeptember(db: Db, spaceId: string, source: "series" | "invoice") {
  const post = await checking(db, spaceId);
  if (source === "series") {
    for (const date of monthlyHistory) await post("Rent", date, -50_000);
    await detectSeries(db, spaceId, rentDates.reminder);
    await reminderEvents(db, spaceId, rentDates.reminder);
  }
  const providerTxnId = uuid();
  const { transactionId, accountId } = await post(
    "Rent",
    onTime.date,
    onTime.amount,
    providerTxnId,
  );
  const envelope = {
    spaceId,
    actorKind: "system" as const,
    door: null,
    correlationId: uuid(),
  };
  if (source === "invoice") await confirmInvoice(db, spaceId, transactionId);
  else await emit(db, envelope, await detectSeries(db, spaceId, september.asOf, { transactionId }));
  const stored = () =>
    db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId));
  const [bill] = await stored();
  if (!bill) throw new Error("Missing settled bill");
  const check = async (status: "paid" | "paid_different" | "late") => {
    const link = { source, transactionId, status };
    expect(await stored()).toMatchObject([{ ...link, id: bill.id }]);
    expect((await recurringProjection(db, spaceId, september)).rows).toMatchObject([
      { ...link, occurrenceId: bill.id, cashMinor: null },
    ]);
    const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
    expect(audit.filter((a) => a.type === "bill_paid")).toMatchObject([
      { payload: { occurrenceId: bill.id, transactionId } },
    ]);
  };
  await check("paid");
  return { providerTxnId, transactionId, accountId, stored, check };
}

test.each(["series", "invoice"] as const)(
  "[control:B20-PAYMENT-DIRECTION-DB] a Provider credit reopens the %s until the debit returns",
  (source) =>
    withProjection(async (db, spaceId) =>
      withPinnedDay(september.asOf, async () => {
        const payment = await settledSeptember(db, spaceId, source);
        const { transactionId, check, stored } = payment;
        const readSeries = () =>
          db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
        const [before] = await readSeries();
        if (source === "series") {
          expect(before?.memberTransactionIds).toContain(transactionId);
          expect(before).toMatchObject({ lastSeen: onTime.date, nextExpected: octoberPayment });
        }
        await correctProviderAmount(db, spaceId, payment, 50_000);
        expect(await stored()).toMatchObject([{ source, transactionId: null, status: "overdue" }]);
        const projection = await recurringProjection(db, spaceId, september);
        expect(projection.committed).toEqual(committedPayment);
        expect(projection.rows).toMatchObject([
          { source, transactionId: null, status: "overdue", committedMinor: 50_000 },
        ]);
        if (source === "series") {
          const [reverted] = await readSeries();
          expect(reverted?.memberTransactionIds).not.toContain(transactionId);
          expect(reverted).toMatchObject({ lastSeen: "2026-08-10", nextExpected: onTime.date });
        }
        await correctProviderAmount(db, spaceId, payment, -50_000);
        await check("paid");
        expect((await recurringProjection(db, spaceId, september)).committed).toEqual([]);
        if (source === "series")
          expect(await readSeries()).toMatchObject([
            {
              memberTransactionIds: before?.memberTransactionIds,
              lastSeen: onTime.date,
              nextExpected: octoberPayment,
            },
          ]);
      }),
    ),
);

test.each(["manual", "target"])(
  "[control:B20-LINK-DIRECTION-DB] a Provider credit reopens a %s bill outside series history",
  (kind) =>
    withProjection(async (db, spaceId) =>
      withPinnedDay(september.asOf, async () => {
        const post = await checking(db, spaceId);
        const providerTxnId = uuid();
        const payment = await post("Rent", onTime.date, onTime.amount, providerTxnId);
        const bill =
          kind === "target"
            ? (await monthlyLoans(db, spaceId)).bill
            : { source: "manual" as const };
        await db
          .insert(billOccurrences)
          .values({ ...paidManualBill, spaceId, ...bill, transactionId: payment.transactionId });
        await correctProviderAmount(db, spaceId, { ...payment, providerTxnId }, 50_000);
        expect(
          await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
        ).toMatchObject([{ status: "overdue", transactionId: null }]);
        expect((await recurringProjection(db, spaceId, september)).committed).toEqual(
          committedPayment,
        );
      }),
    ),
);

test("[control:B20-INCOME-DIRECTION-DB] a Provider debit leaves the income series until the credit returns", () =>
  withProjection(async (db, spaceId) =>
    withPinnedDay(september.asOf, async () => {
      const post = await checking(db, spaceId);
      for (const date of monthlyHistory) await post("Salary", date, 300_000);
      const providerTxnId = uuid();
      const payment = await post("Salary", onTime.date, 300_000, providerTxnId);
      await detectSeries(db, spaceId, september.asOf, "history");
      const read = () =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
      const [before] = await read();
      expect(before).toMatchObject({
        direction: "inflow",
        lastSeen: onTime.date,
        nextExpected: octoberPayment,
      });
      expect(before?.memberTransactionIds).toContain(payment.transactionId);
      await correctProviderAmount(db, spaceId, { ...payment, providerTxnId }, -300_000);
      const [reverted] = await read();
      expect(reverted?.memberTransactionIds).not.toContain(payment.transactionId);
      expect(reverted).toMatchObject({ lastSeen: "2026-08-10", nextExpected: onTime.date });
      await correctProviderAmount(db, spaceId, { ...payment, providerTxnId }, 300_000);
      expect(await read()).toMatchObject([
        {
          memberTransactionIds: before?.memberTransactionIds,
          lastSeen: onTime.date,
          nextExpected: octoberPayment,
        },
      ]);
    }),
  ));

test.each(["series", "invoice"] as const)(
  "[control:B20-PAYMENT-UPDATE-DB] the %s payment keeps its link and audit after a Provider amount correction",
  (source) =>
    withProjection(async (db, spaceId) =>
      withPinnedDay(september.asOf, async () => {
        const payment = await settledSeptember(db, spaceId, source);
        const { check } = payment;
        const correct = (amountMinor: number) =>
          correctProviderAmount(db, spaceId, payment, amountMinor);
        await correct(-45_000);
        await check("paid_different");
        await correct(source === "series" ? -49_000 : -50_000);
        await check("paid");
      }),
    ),
);

test.each(["series", "invoice"] as const)(
  "[control:B20-DATE-UPDATE-DB] the %s payment follows its effective date and ignores notes",
  (source) =>
    withProjection(async (db, spaceId) =>
      withPinnedDay(september.asOf, async () => {
        const { transactionId, check } = await settledSeptember(db, spaceId, source);
        const update = (field: string) =>
          deliverHistory(db, spaceId, "transaction.updated", {
            transactionId,
            diff: [{ field }],
          });
        await db
          .update(transactions)
          .set({ bookedDate: late.date })
          .where(eq(transactions.id, transactionId));
        await update("notes");
        await check("paid");
        await update("booked_date");
        await check("late");
        await db
          .update(transactions)
          .set({ authorizedDate: onTime.date })
          .where(eq(transactions.id, transactionId));
        await update("authorized_date");
        await check("paid");
      }),
    ),
);

test.each([
  { source: "series", before: onTime, after: late },
  { source: "series", before: late, after: onTime },
  { source: "series", before: onTime, after: different },
  { source: "series", before: different, after: onTime },
  { source: "series", before: onTime, after: { ...late, amount: -55_000 } },
  {
    source: "series",
    before: { ...onTime, status: "paid_different" },
    after: { ...onTime, amount: -54_000 },
    override: 55_000,
  },
  { source: "invoice", before: onTime, after: late },
  { source: "invoice", before: onTime, after: { ...different, amount: -50_001 } },
  { source: "series", before: onTime, after: late, keepId: true },
  { source: "series", before: late, after: onTime, keepId: true, override: 51_000 },
  { source: "invoice", before: onTime, after: late, keepId: true },
  { source: "invoice", before: late, after: onTime, keepId: true },
])(
  "[control:B20-CANONICAL] $source uses the surviving payment on merge and the original on undo (%#)",
  ({ source, before, after, override, keepId }) =>
    withProjection(async (db, spaceId, userId) =>
      withPinnedDay(september.asOf, async () => {
        const post = await checking(db, spaceId);
        if (source === "series") {
          for (const date of monthlyHistory) await post("Rent", date, -50_000);
          await detectSeries(db, spaceId, rentDates.reminder);
          await reminderEvents(db, spaceId, rentDates.reminder);
          if (override)
            await db
              .update(billOccurrences)
              .set({ overrideAmountMinor: override })
              .where(eq(billOccurrences.spaceId, spaceId));
        }
        const { transactionId: original } = await post("Rent", before.date, before.amount);
        if (source === "invoice") await confirmInvoice(db, spaceId, original);
        else {
          const events = await detectSeries(db, spaceId, september.asOf, {
            transactionId: original,
          });
          await emit(
            db,
            { spaceId, actorKind: "system", door: null, correlationId: uuid() },
            events,
          );
        }
        const { transactionId: other } = await post("Rent", after.date, after.amount);
        const loser = keepId ? other : original;
        const survivor = keepId ? original : other;
        if (keepId)
          await db
            .update(transactions)
            .set({ authorizedDate: after.date, lockedFields: ["authorized_date"] })
            .where(eq(transactions.id, loser));
        async function check(transactionId: string, { status, date, amount }: typeof onTime) {
          const bills = await db
            .select()
            .from(billOccurrences)
            .where(eq(billOccurrences.spaceId, spaceId));
          expect(bills).toMatchObject([
            { source, expectedDate: rentDates.posted, transactionId, status },
          ]);
          expect(await postedPayment(db, spaceId, transactionId)).toMatchObject({
            effectiveDate: date,
            amountMinor: BigInt(amount),
          });
          const projection = await recurringProjection(db, spaceId, september);
          expect(projection.rows).toMatchObject([
            { source, dueDate: rentDates.posted, transactionId, status, cashMinor: null },
          ]);
          const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
          expect(audit.filter((a) => a.type === "bill_paid")).toHaveLength(1);
        }
        await check(original, before);
        const undo =
          before.amount === after.amount
            ? await mergePayments(db, spaceId, userId, loser, survivor)
            : await moveChangedAmount(db, spaceId, loser, survivor);
        await check(survivor, after);
        await undo();
        await check(original, before);
      }),
    ),
);

test("[control:B20-INTERVENING-DB] an unknown September invoice makes October coverage partial", () =>
  withProjection(async (db, spaceId, userId) => {
    const asOf = "2026-09-01";
    const post = await checking(db, spaceId);
    const { accountId } = await post("Opening", asOf, 80_000);
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId,
      date: asOf,
      balanceMinor: 80_000,
      currency: "EUR",
      source: "derived",
    });
    const inboxItemId = uuid();
    const dueDate = "2026-09-15";
    await db.insert(inboxItems).values({
      id: inboxItemId,
      spaceId,
      source: "upload",
      type: "invoice",
      status: "pending",
      dueDate,
      filePaths: [spaceId + "/inbox/" + inboxItemId],
    });
    await db
      .insert(billOccurrences)
      .values({ spaceId, source: "invoice", inboxItemId, expectedDate: dueDate });
    await db.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
    const result = await recurringProjection(
      db,
      spaceId,
      { asOf, from: "2026-10-01", to: "2026-10-31" },
      [
        {
          spaceId,
          source: "loan_payment",
          targetAccountId: uuid(),
          payingAccountId: accountId,
          cadence: "monthly",
          dueDate: "2026-10-10",
          currency: "EUR",
          amountMinor: 50_000n,
          importance: "essential",
        },
      ],
    );
    expect(result.rows).toMatchObject([
      { dueDate: "2026-10-10", projectedBalanceMinor: 30_000, mayNotBeCovered: false },
    ]);
    expect(result.overdue).toEqual([]);
    expect(result.committed).toEqual(committedPayment);
    expect(result.coverage).toEqual({ state: "partial", reasons: ["unknown_amount"] });
  }));

const octoberPayment = "2026-10-10";
const afterOctober = { asOf: "2026-10-11", from: "2026-11-01", to: "2026-11-30" };

async function unpaidRent(
  db: Db,
  spaceId: string,
  mode: "off" | "suggest" | "auto",
  dates = monthlyHistory,
  confirmedOn = "2026-09-08",
) {
  const post = await checking(db, spaceId);
  for (const date of dates) await post("Rent", date, -50_000);
  await detectSeries(db, spaceId, confirmedOn);
  const [series] = await db
    .update(recurringSeries)
    .set({ userConfirmed: mode !== "auto", importance: "essential" })
    .where(eq(recurringSeries.spaceId, spaceId))
    .returning();
  if (!series) throw new Error("Missing rent series");
  await setRecurringDetection(db, spaceId, mode);
  const stored = () =>
    db
      .select()
      .from(billOccurrences)
      .where(eq(billOccurrences.spaceId, spaceId))
      .orderBy(billOccurrences.expectedDate);
  expect(await stored()).toEqual([]);
  const pay = async () => {
    const { transactionId } = await post("Rent", octoberPayment, -50_000);
    const run = () => detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
    const events = await run();
    expect(
      events.filter((e) => e.event.startsWith("bill.") || e.event === "series.missed"),
    ).toMatchObject([{ event: "bill.paid", payload: { transactionId } }]);
    expect(await run()).toEqual([]);
    return transactionId;
  };
  return { post, series, stored, pay };
}

test.each(["off", "suggest", "auto"] as const)(
  "[control:B20-UNPAID] October rent keeps September due with detection %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { series, stored, pay } = await unpaidRent(db, spaceId, mode);
      expect(series.nextExpected).toBe(rentDates.posted);
      const transactionId = await pay();
      const bills = await stored();
      expect(bills).toMatchObject([
        {
          source: "series",
          seriesId: series.id,
          expectedDate: rentDates.posted,
          expectedMinor: 50_000,
          currency: "EUR",
          transactionId: null,
          status: "overdue",
        },
        { expectedDate: octoberPayment, transactionId, status: "paid" },
      ]);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, series.id)),
      ).toMatchObject([{ nextExpected: "2026-11-10" }]);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: series.primaryAccountId,
        date: afterOctober.asOf,
        balanceMinor: 80_000,
        currency: "EUR",
        source: "derived",
      });
      const read = () => recurringProjection(db, spaceId, afterOctober);
      expect(await read()).toMatchObject({
        overdue: [
          {
            occurrenceId: bills[0]?.id,
            dueDate: rentDates.posted,
            status: "overdue",
            projectedBalanceMinor: 30_000,
          },
        ],
        rows: [{ dueDate: "2026-11-10", projectedBalanceMinor: -20_000, mayNotBeCovered: true }],
        committed: [{ currency: "EUR", amountMinor: 100_000 }],
      });
      await withPinnedDay(afterOctober.asOf, () => removeOctober(db, spaceId, transactionId));
      expect(await read()).toMatchObject({
        overdue: [
          { occurrenceId: bills[0]?.id, dueDate: rentDates.posted },
          { occurrenceId: bills[1]?.id, dueDate: octoberPayment },
        ],
        rows: [{ dueDate: "2026-11-10" }],
        committed: [{ currency: "EUR", amountMinor: 150_000 }],
      });
    }),
);

test("[control:B20-UNPAID-MULTIPLE] the October payment keeps both earlier dates", () =>
  withProjection(async (db, spaceId) => {
    const { series, stored, pay } = await unpaidRent(
      db,
      spaceId,
      "off",
      ["2026-05-10", "2026-06-10", "2026-07-10"],
      "2026-08-08",
    );
    expect(series.nextExpected).toBe("2026-08-10");
    const transactionId = await pay();
    expect(await stored()).toMatchObject([
      { expectedDate: "2026-08-10", transactionId: null, status: "overdue" },
      { expectedDate: rentDates.posted, transactionId: null, status: "overdue" },
      { expectedDate: octoberPayment, transactionId, status: "paid" },
    ]);
  }));

test.each(["skipped", "expected", "paid"] as const)(
  "[control:B20-UNPAID-DECISION] an existing %s bill keeps its decision and override",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { series, stored, pay } = await unpaidRent(db, spaceId, "off");
      await db.insert(billOccurrences).values({
        spaceId,
        seriesId: series.id,
        source: "series",
        expectedDate: rentDates.posted,
        status,
        currency: "EUR",
        expectedMinor: 50_000,
        overrideAmountMinor: 55_000,
      });
      const [original] = await stored();
      await pay();
      expect((await stored())[0]).toEqual(original);
    }),
);

test.each(["history", "live"] as const)(
  "[control:B20-UNPAID-FIRST] a first %s detection leaves a February gap empty",
  (origin) =>
    withProjection(async (db, spaceId) => {
      const post = await checking(db, spaceId);
      for (const date of ["2026-01-10", "2026-03-10"]) await post("Rent", date, -50_000);
      const { transactionId } = await post("Rent", "2026-04-10", -50_000);
      await detectSeries(
        db,
        spaceId,
        "2026-04-11",
        origin === "history" ? origin : { transactionId },
      );
      const rows = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.spaceId, spaceId));
      expect(rows.filter((row) => row.status !== "paid")).toEqual([]);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
      ).toHaveLength(1);
    }),
);

test.each(["off", "auto"] as const)(
  "[control:B20-UNPAID-LATER] September can settle after October without moving November under %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { series, post, stored, pay } = await unpaidRent(db, spaceId, mode);
      const octoberId = await pay();
      const [open] = await stored();
      const { transactionId } = await post("Rent", rentDates.posted, -50_000);
      const run = () => detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
      expect((await run()).filter((e) => e.event === "bill.paid")).toMatchObject([
        { payload: { transactionId, occurrenceId: open?.id } },
      ]);
      expect(await run()).toEqual([]);
      expect(await stored()).toMatchObject([
        { id: open?.id, expectedDate: rentDates.posted, status: "paid", transactionId },
        { expectedDate: octoberPayment, status: "paid", transactionId: octoberId },
      ]);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, series.id)),
      ).toMatchObject([{ lastSeen: octoberPayment, nextExpected: "2026-11-10" }]);
      expect((await recurringProjection(db, spaceId, afterOctober)).overdue).toEqual([]);
    }),
);

test("[control:B20-UNPAID-HISTORY] a history refresh leaves a gap in an existing series alone", () =>
  withProjection(async (db, spaceId) => {
    const { post, stored } = await unpaidRent(db, spaceId, "auto");
    await post("Rent", octoberPayment, -50_000);
    await detectSeries(db, spaceId, afterOctober.asOf, "history");
    expect(await stored()).toEqual([]);
  }));

test("[control:B20-UNPAID-INCOME] a confirmed income gap advances without creating a bill", () =>
  withProjection(async (db, spaceId) => {
    const post = await checking(db, spaceId);
    for (const date of monthlyHistory) await post("Salary", date, 50_000);
    await detectSeries(db, spaceId, rentDates.reminder);
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.spaceId, spaceId));
    await setRecurringDetection(db, spaceId, "off");
    const { transactionId } = await post("Salary", octoberPayment, 50_000);
    expect(await detectSeries(db, spaceId, afterOctober.asOf, { transactionId })).toEqual([]);
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
    ).toEqual([]);
    expect(
      await db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
    ).toMatchObject([{ nextExpected: "2026-11-10" }]);
  }));

test("[control:B20-UNPAID-TARGET] undo of an import keeps one bill per target date", () =>
  withProjection(async (db, spaceId, userId) => {
    const { pay, schedule } = await loan(db, spaceId);
    for (const date of monthlyHistory) await pay(date);
    await detectSeries(db, spaceId, rentDates.reminder);
    const importBatchId = uuid();
    await db.insert(importBatches).values({
      id: importBatchId,
      spaceId,
      accountId: schedule.payingAccountId,
      source: "csv",
      fileSha256: "f".repeat(64),
      signage: "outflow_negative",
      rowCount: 1,
      status: "completed",
    });
    const transactionId = await pay(octoberPayment, importBatchId);
    await detectSeries(db, spaceId, afterOctober.asOf, { importBatchId });
    const read = () =>
      recurringProjection(
        db,
        spaceId,
        afterOctober,
        [rentDates.posted, octoberPayment].map((dueDate) => ({ ...schedule, dueDate })),
      );
    const before = await read();
    expect(before.overdue).toMatchObject([
      {
        targetAccountId: schedule.targetAccountId,
        cadence: "monthly",
        dueDate: rentDates.posted,
        status: "overdue",
      },
    ]);
    await unlinkPayment(db, spaceId, userId, transactionId);
    await withPinnedDay(afterOctober.asOf, async () => {
      await db
        .update(transactions)
        .set({ removedAt: afterOctober.asOf })
        .where(eq(transactions.id, transactionId));
      await deliverHistory(db, spaceId, "import.undone", {
        importBatchId,
        softDeletedIds: [transactionId],
      });
    });
    const undone = await read();
    expect(undone.overdue).toMatchObject([
      { occurrenceId: before.overdue[0]?.occurrenceId, dueDate: rentDates.posted },
      { dueDate: octoberPayment, status: "overdue" },
    ]);
    const septemberId = before.overdue[0]?.occurrenceId;
    if (!septemberId) throw new Error("Missing September bill");
    await db
      .update(billOccurrences)
      .set({ status: "skipped" })
      .where(eq(billOccurrences.id, septemberId));
    expect((await read()).overdue).toMatchObject([{ dueDate: octoberPayment }]);
  }));

async function removeOctober(db: Db, spaceId: string, transactionId: string) {
  await db
    .update(transactions)
    .set({ removedAt: afterOctober.asOf })
    .where(eq(transactions.id, transactionId));
  await deliverHistory(db, spaceId, "transaction.updated", {
    transactionId,
    diff: [{ field: "removed_at" }],
  });
}

test.each(["off", "suggest", "auto"] as const)(
  "[control:B20-ROLLBACK] removing October restores September's reminder and payment under %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { post, series, stored, pay } = await unpaidRent(db, spaceId, mode);
      await db
        .update(recurringSeries)
        .set({ userConfirmed: true })
        .where(eq(recurringSeries.id, series.id));
      const october = await pay();
      const [bill] = await stored();
      expect(bill).toMatchObject({
        expectedDate: rentDates.posted,
        status: "overdue",
        transactionId: null,
      });
      await withPinnedDay(afterOctober.asOf, () => removeOctober(db, spaceId, october));
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, series.id)),
      ).toMatchObject([{ lastSeen: "2026-08-10", nextExpected: rentDates.posted }]);
      expect(await reminderEvents(db, spaceId, rentDates.reminder)).toMatchObject([
        { event: "bill.due_soon", payload: { occurrenceId: bill?.id, dueDate: rentDates.posted } },
      ]);
      const { transactionId, accountId } = await post("Rent", rentDates.posted, -50_000);
      const events = await detectSeries(db, spaceId, september.asOf, { transactionId });
      expect(events.filter((e) => e.event === "bill.paid")).toMatchObject([
        { payload: { occurrenceId: bill?.id, transactionId } },
      ]);
      expect((await stored())[0]).toMatchObject({ id: bill?.id, status: "paid", transactionId });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        date: september.asOf,
        balanceMinor: 80_000,
        currency: "EUR",
        source: "derived",
      });
      expect(
        await recurringProjection(db, spaceId, {
          asOf: september.asOf,
          from: "2026-10-01",
          to: "2026-10-31",
        }),
      ).toMatchObject({
        overdue: [],
        committed: committedPayment,
        rows: [{ dueDate: octoberPayment, projectedBalanceMinor: 30_000, mayNotBeCovered: false }],
      });
    }),
);

test.each(["skipped", "paid"] as const)(
  "[control:B20-ROLLBACK-CLOSED] removing October leaves a %s September decision intact",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { series, stored, pay } = await unpaidRent(db, spaceId, "off");
      const october = await pay();
      const [bill] = await stored();
      if (!bill) throw new Error("Missing September bill");
      await db.update(billOccurrences).set({ status }).where(eq(billOccurrences.id, bill.id));
      await withPinnedDay(afterOctober.asOf, () => removeOctober(db, spaceId, october));
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, series.id)),
      ).toMatchObject([{ lastSeen: "2026-08-10", nextExpected: octoberPayment }]);
      expect((await stored())[0]).toMatchObject({ id: bill.id, status });
      expect(await reminderEvents(db, spaceId, rentDates.reminder)).toEqual([]);
    }),
);

test("[control:B20-ROLLBACK-GAP] a live payment between the last and next dates settles an open bill", () =>
  withProjection(async (db, spaceId) => {
    const { series, post, stored } = await unpaidRent(db, spaceId, "off");
    await db
      .update(recurringSeries)
      .set({ nextExpected: octoberPayment })
      .where(eq(recurringSeries.id, series.id));
    await db.insert(billOccurrences).values({
      spaceId,
      seriesId: series.id,
      source: "series",
      expectedDate: rentDates.posted,
      status: "overdue",
      currency: "EUR",
      expectedMinor: 50_000,
    });
    const { transactionId } = await post("Rent", rentDates.posted, -50_000);
    const events = await detectSeries(db, spaceId, september.asOf, { transactionId });
    expect(events).toMatchObject([{ event: "bill.paid", payload: { transactionId } }]);
    expect(await stored()).toMatchObject([{ status: "paid", transactionId }]);
  }));

test.each(["series", "target", "manual"])(
  "[control:B20-LINK-UPDATE-DB] only a direct amount edit reclassifies the linked payment (%s)",
  (kind) =>
    withProjection(async (db, spaceId) =>
      withPinnedDay(september.asOf, async () => {
        const { post, series, stored } = await unpaidRent(db, spaceId, "off");
        const { transactionId } = await post("Rent", onTime.date, onTime.amount);
        const [other] = series.memberTransactionIds;
        if (!other) throw new Error("Missing rent payment");
        await db
          .update(recurringSeries)
          .set({ expectedTolerancePct: 4 })
          .where(eq(recurringSeries.id, series.id));
        const link =
          kind === "series"
            ? { source: "series" as const, seriesId: series.id }
            : kind === "target"
              ? (await monthlyLoans(db, spaceId)).bill
              : { source: "manual" as const };
        await db
          .insert(billOccurrences)
          .values({ ...paidManualBill, spaceId, ...link, transactionId });
        const change = (field: string, id: string = transactionId) =>
          deliverHistory(db, spaceId, "transaction.updated", {
            transactionId: id,
            diff: [{ field }],
          });
        const amount = (amountMinor: number) =>
          db.update(transactions).set({ amountMinor }).where(eq(transactions.id, transactionId));
        await amount(-45_000);
        await change("notes");
        await deliverHistory(db, spaceId, "duplicate.unmerged", {
          loserId: other,
          canonicalId: transactionId,
        });
        await change("status");
        await change("amount_minor", other);
        expect(await stored()).toMatchObject([{ transactionId, status: "paid" }]);
        await change("amount_minor");
        expect(await stored()).toMatchObject([{ transactionId, status: "paid_different" }]);
        await amount(-48_000);
        await change("amount_minor");
        expect(await stored()).toMatchObject([
          { transactionId, status: kind === "series" ? "paid" : "paid_different" },
        ]);
      }),
    ),
);

test("[control:B20-HISTORY-UPDATE-DB] a date correction moves the last member and the next due month", () =>
  withProjection(async (db, spaceId) => {
    const { series } = await unpaidRent(db, spaceId, "auto");
    const transactionId = series.memberTransactionIds.at(-1);
    if (!transactionId) throw new Error("Missing August payment");
    await db
      .update(transactions)
      .set({ bookedDate: onTime.date })
      .where(eq(transactions.id, transactionId));
    await withPinnedDay(september.asOf, () =>
      deliverHistory(db, spaceId, "transaction.updated", {
        transactionId,
        diff: [{ field: "booked_date" }],
      }),
    );
    expect(
      await db.select().from(recurringSeries).where(eq(recurringSeries.id, series.id)),
    ).toMatchObject([{ lastSeen: onTime.date, nextExpected: octoberPayment }]);
  }));

test("[control:B20-CANONICAL-AMOUNT] an unchanged member keeps the series tolerance on a payment edit", () =>
  withProjection(async (db, spaceId) => {
    const { post, stored } = await unpaidRent(db, spaceId, "off");
    const { transactionId } = await post("Rent", rentDates.posted, -50_000);
    await detectSeries(db, spaceId, september.asOf, { transactionId });
    const other = await post("Rent", rentDates.posted, -50_000);
    for (const [amountMinor, status, event] of [
      [-51_001, "paid_different", "duplicate.merged"],
      [-51_000, "paid", "duplicate.unmerged"],
    ] as const) {
      await db.update(transactions).set({ amountMinor }).where(eq(transactions.id, transactionId));
      await deliverHistory(db, spaceId, event, {
        canonicalId: transactionId,
        loserId: other.transactionId,
      });
      expect(await stored()).toMatchObject([{ transactionId, status }]);
      expect((await recurringProjection(db, spaceId, september)).rows).toMatchObject([
        { transactionId, status },
      ]);
    }
  }));

test.each([
  { date: rentDates.posted, status: "paid" },
  { date: "2026-09-16", status: "late" },
])(
  "[control:B20-RELINK] undo returns the $status September payment to its series",
  ({ date, status }) =>
    withProjection(async (db, spaceId, userId) => {
      const asOf = "2026-09-17";
      await withPinnedDay(asOf, async () => {
        const { post, series, stored } = await unpaidRent(db, spaceId, "auto", [
          "2026-05-10",
          ...monthlyHistory,
        ]);
        expect(series.matchRule).toMatchObject({ day_window: 4 });
        const { transactionId: rent, accountId } = await post("Rent", date, -50_000);
        const events = await detectSeries(db, spaceId, asOf, { transactionId: rent });
        await emit(db, { spaceId, actorKind: "system", door: null, correlationId: uuid() }, events);
        const { transactionId: invoice } = await post("Rent", rentDates.posted, -50_000);
        const inboxItemId = await confirmInvoice(db, spaceId, invoice);
        const original = await stored();
        const bill = original.find((row) => row.source === "series");
        expect(bill).toMatchObject({ expectedDate: rentDates.posted, status, transactionId: rent });
        expect(original.find((row) => row.inboxItemId === inboxItemId)).toMatchObject({
          status: "paid",
          transactionId: invoice,
        });
        await db.insert(accountBalancesDaily).values({
          spaceId,
          accountId,
          date: asOf,
          balanceMinor: 80_000,
          currency: "EUR",
          source: "derived",
        });
        const project = () =>
          recurringProjection(db, spaceId, { asOf, from: "2026-10-01", to: "2026-10-31" });
        const before = await project();
        expect(before).toMatchObject({
          overdue: [],
          committed: committedPayment,
          rows: [{ projectedBalanceMinor: 30_000, mayNotBeCovered: false }],
        });
        const undo = await mergePayments(db, spaceId, userId, invoice, rent);
        const merged = await stored();
        expect(merged.find((row) => row.inboxItemId === inboxItemId)).toMatchObject({
          status,
          transactionId: rent,
        });
        expect(merged.find((row) => row.id === bill?.id)).toMatchObject({
          status: "overdue",
          transactionId: null,
        });
        await undo();
        const restored = await stored();
        expect(restored.find((row) => row.inboxItemId === inboxItemId)).toMatchObject({
          status: "paid",
          transactionId: invoice,
        });
        expect(restored.find((row) => row.id === bill?.id)).toMatchObject({
          status,
          transactionId: rent,
        });
        const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
        expect(audit.filter((row) => row.type === "bill_paid")).toHaveLength(2);
        expect(await project()).toEqual(before);
      });
    }),
);

test.each(["mature", "muted"] as const)(
  "[control:B20-RELINK-UNMATCH] an invoice releases a payment to a %s series only if eligible",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { post, series, stored } = await unpaidRent(db, spaceId, "auto");
      const { transactionId } = await post("Rent", rentDates.posted, -50_000);
      await detectSeries(db, spaceId, september.asOf, { transactionId });
      const inboxItemId = await confirmInvoice(db, spaceId, transactionId);
      const read = async () => (await stored()).find((row) => row.seriesId === series.id);
      expect(await read()).toMatchObject({ status: "overdue", transactionId: null });
      await db.update(recurringSeries).set({ status }).where(eq(recurringSeries.id, series.id));
      await db.delete(attachments).where(eq(attachments.inboxItemId, inboxItemId));
      await deliverHistory(db, spaceId, "receipt.unmatched", { inboxItemId, transactionId });
      expect(await read()).toMatchObject(
        status === "mature"
          ? { status: "paid", transactionId }
          : { status: "overdue", transactionId: null },
      );
    }),
);

test.each([
  { from: "2026-09-01", to: "2026-09-30", currency: null },
  { from: "2026-10-01", to: "2026-10-31", currency: null },
  { from: "2026-09-01", to: "2026-09-30", currency: "USD" },
])(
  "[control:B20-INVOICE-CURRENCY-DB] coverage for a future invoice payment from $from (%#)",
  ({ from, to, currency }) =>
    withProjection(async (db, spaceId, userId) => {
      const asOf = "2026-09-01";
      const dueDate = "2026-09-15";
      const post = await checking(db, spaceId);
      const { accountId, transactionId } = await post("Invoice", dueDate, -50_000);
      const inboxItemId = await confirmInvoice(db, spaceId, transactionId, dueDate, currency);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId,
        date: asOf,
        balanceMinor: 80_000,
        currency: "EUR",
        source: "derived",
      });
      await db.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
      const result = await recurringProjection(db, spaceId, { asOf, from, to });
      if (from === asOf)
        expect(result.rows).toMatchObject([
          {
            inboxItemId,
            status: "expected",
            transactionId: null,
            payingAccountId: accountId,
            currency,
          },
        ]);
      else expect(result.rows).toEqual([]);
      if (currency === null)
        expect(result.coverage).toEqual({ state: "partial", reasons: ["unknown_amount"] });
      else expect(result.coverage.reasons).toContain("currency_mismatch");
    }),
);

test.each([
  { mode: "suggest", date: "2026-09-16", settles: true },
  { mode: "auto", date: "2026-09-16", settles: true },
  { mode: "off", date: "2026-09-12", settles: true },
  { mode: "off", date: "2026-09-16", settles: false },
] as const)(
  "[control:B20-EARLIER] a late payment on $date follows the evidence under $mode",
  ({ mode, date, settles }) =>
    withProjection(async (db, spaceId) => {
      const { series, post, pay, stored } = await unpaidRent(db, spaceId, mode, [
        "2026-05-10",
        ...monthlyHistory,
      ]);
      expect(series).toMatchObject({
        nextExpected: rentDates.posted,
        matchRule: { day_window: 4 },
      });
      await db
        .update(recurringSeries)
        .set({ userConfirmed: true })
        .where(eq(recurringSeries.id, series.id));
      const octoberId = await pay();
      const [open] = await stored();
      expect(open).toMatchObject({
        expectedDate: rentDates.posted,
        status: "overdue",
        transactionId: null,
      });
      const { transactionId } = await post("Rent", date, -50_000);
      const run = () => detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
      const events = await run();
      const [current] = await db
        .select()
        .from(recurringSeries)
        .where(eq(recurringSeries.id, series.id));
      expect(current?.memberTransactionIds.includes(transactionId)).toBe(settles);
      expect(events.filter((e) => e.event === "bill.paid")).toMatchObject(
        settles ? [{ payload: { occurrenceId: open?.id, transactionId } }] : [],
      );
      expect(await run()).toEqual([]);
      expect(await stored()).toMatchObject([
        {
          id: open?.id,
          status: settles ? "late" : "overdue",
          transactionId: settles ? transactionId : null,
        },
        { expectedDate: octoberPayment, status: "paid", transactionId: octoberId },
      ]);
      const projected = await recurringProjection(db, spaceId, afterOctober);
      expect(projected.overdue).toHaveLength(settles ? 0 : 1);
      expect(projected.committed).toEqual([
        { currency: "EUR", amountMinor: settles ? 50_000 : 100_000 },
      ]);
    }),
);

const rentHistory = ["2026-05-10", ...monthlyHistory];
const septemberDebt = {
  dueDate: rentDates.posted,
  status: "overdue",
  transactionId: null,
  committedMinor: 50_000,
};
const overdueSeptember = { expectedDate: rentDates.posted, status: "overdue", transactionId: null };

for (const mode of ["suggest", "auto"] as const) {
  test.each(["skipped", "paid"] as const)(
    `[control:B20-CYCLE-DECISION] a %s October bill keeps September overdue under ${mode}`,
    (status) =>
      withProjection(async (db, spaceId) => {
        const { series, post, stored } = await unpaidRent(db, spaceId, mode, rentHistory);
        await db.insert(billOccurrences).values({
          spaceId,
          seriesId: series.id,
          source: "series",
          expectedDate: octoberPayment,
          status,
          currency: "EUR",
          expectedMinor: 50_000,
        });
        const asOf = "2026-11-11";
        const november = await post("Rent", "2026-11-10", -50_000);
        await detectSeries(db, spaceId, asOf, { transactionId: november.transactionId });
        const before = await stored();
        expect(before).toMatchObject([
          overdueSeptember,
          { expectedDate: octoberPayment, status, transactionId: null },
          { expectedDate: "2026-11-10", status: "paid", transactionId: november.transactionId },
        ]);
        const { transactionId } = await post("Rent", octoberPayment, -50_000);
        const events = await detectSeries(db, spaceId, asOf, { transactionId });
        expect(events.filter((e) => e.event === "bill.paid")).toEqual([]);
        expect(await stored()).toEqual(before);
        expect(await recurringProjection(db, spaceId, { ...afterOctober, asOf })).toMatchObject({
          overdue: [septemberDebt],
          committed: committedPayment,
        });
      }),
  );

  test.each(["2026-10-08", "2026-10-11"])(
    `[control:B20-CYCLE-DUPLICATE] a duplicate on %s leaves September due through merge and undo under ${mode}`,
    (date) =>
      withProjection(async (db, spaceId, userId) =>
        withPinnedDay(afterOctober.asOf, async () => {
          const { pay, post, stored } = await unpaidRent(db, spaceId, mode, rentHistory);
          const octoberId = await pay();
          const before = await stored();
          expect(before).toMatchObject([
            overdueSeptember,
            { expectedDate: octoberPayment, status: "paid", transactionId: octoberId },
          ]);
          const { transactionId } = await post("Rent", date, -50_000);
          const events = await detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
          expect(events.filter((e) => e.event === "bill.paid")).toEqual([]);
          expect(await stored()).toEqual(before);
          const undo = await mergePayments(db, spaceId, userId, transactionId, octoberId);
          expect(await stored()).toEqual(before);
          await undo();
          expect(await stored()).toEqual(before);
          expect((await recurringProjection(db, spaceId, afterOctober)).overdue).toMatchObject([
            septemberDebt,
          ]);
        }),
      ),
  );
}

test("[control:B20-CYCLE-STORED] a stored date between monthly bills can take its own payment", () =>
  withProjection(async (db, spaceId) => {
    const { pay, post, stored, series } = await unpaidRent(db, spaceId, "suggest", rentHistory);
    const octoberId = await pay();
    const expectedDate = "2026-09-22";
    await db.insert(billOccurrences).values({
      spaceId,
      seriesId: series.id,
      source: "series",
      expectedDate,
      status: "overdue",
      currency: "EUR",
      expectedMinor: 50_000,
    });
    const { transactionId } = await post("Rent", expectedDate, -50_000);
    await detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
    expect(await stored()).toMatchObject([
      overdueSeptember,
      { expectedDate, status: "paid", transactionId },
      { expectedDate: octoberPayment, status: "paid", transactionId: octoberId },
    ]);
  }));

async function postRent(
  db: Db,
  spaceId: string,
  rent: Awaited<ReturnType<typeof unpaidRent>>,
  date: string,
  asOf: string,
  path: "detection" | "reconciliation" = "detection",
) {
  const { transactionId } = await rent.post("Rent", date, -50_000);
  const events = await detectSeries(
    db,
    spaceId,
    asOf,
    path === "detection" ? { transactionId } : "history",
  );
  const [current] = await db
    .select()
    .from(recurringSeries)
    .where(eq(recurringSeries.id, rent.series.id));
  expect(current?.memberTransactionIds).toContain(transactionId);
  if (path === "reconciliation") {
    await withPinnedDay(asOf, () =>
      deliverHistory(db, spaceId, "transaction.updated", {
        transactionId,
        diff: [{ field: "status" }],
      }),
    );
  }
  return {
    transactionId,
    dayRule: current?.dayRule,
    paid: events.filter((e) => e.event === "bill.paid"),
  };
}

for (const mode of ["suggest", "auto"] as const) {
  for (const path of ["detection", "reconciliation"] as const) {
    test.each([
      { day: 12, duplicate: "2026-10-07" },
      { day: 14, duplicate: "2026-10-09" },
    ])(
      `[control:B20-STORED-DATE-LATE] October rent paid on day $day keeps September due during ${path} under ${mode}`,
      ({ day, duplicate }) =>
        withProjection(async (db, spaceId) => {
          const rent = await unpaidRent(db, spaceId, mode, rentHistory);
          const asOf = "2026-10-15";
          const october = await postRent(db, spaceId, rent, "2026-10-" + day, asOf);
          expect(october.dayRule).toMatchObject({ day });
          const before = await rent.stored();
          expect(before).toMatchObject([
            overdueSeptember,
            { expectedDate: octoberPayment, status: "late", transactionId: october.transactionId },
          ]);
          const { paid } = await postRent(db, spaceId, rent, duplicate, asOf, path);
          expect(paid).toEqual([]);
          expect(await rent.stored()).toEqual(before);
          expect(
            (await recurringProjection(db, spaceId, { ...afterOctober, asOf })).overdue,
          ).toMatchObject([septemberDebt]);
        }),
    );
  }

  for (const status of ["skipped", "paid"] as const) {
    test.each([
      { expectedDate: octoberPayment, payment: "2026-10-07", later: "2026-11-12", day: 12 },
      { expectedDate: "2026-09-22", payment: "2026-09-22", later: octoberPayment, day: 10 },
    ])(
      `[control:B20-STORED-DATE-CLOSED] a ${status} bill on $expectedDate keeps September due under ${mode}`,
      ({ expectedDate, payment, later, day }) =>
        withProjection(async (db, spaceId) => {
          const rent = await unpaidRent(db, spaceId, mode, rentHistory);
          await db.insert(billOccurrences).values({
            spaceId,
            seriesId: rent.series.id,
            source: "series",
            expectedDate,
            status,
            currency: "EUR",
            expectedMinor: 50_000,
          });
          const settled = await postRent(db, spaceId, rent, later, later);
          expect(settled.dayRule).toMatchObject({ day });
          const before = await rent.stored();
          expect(before).toMatchObject([
            overdueSeptember,
            { expectedDate, status, transactionId: null },
            { transactionId: settled.transactionId },
          ]);
          const { paid } = await postRent(db, spaceId, rent, payment, later);
          expect(paid).toEqual([]);
          expect(await rent.stored()).toEqual(before);
          expect(
            (await recurringProjection(db, spaceId, { ...afterOctober, asOf: later })).overdue,
          ).toMatchObject([septemberDebt]);
        }),
    );
  }
}

for (const path of ["detection", "reconciliation"] as const) {
  test.each(["suggest", "auto"] as const)(
    `[control:B20-NEAREST-STORED] ${path} pays the October 8 bill beside paid October 10 rent under %s`,
    (mode) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, rentHistory);
        const octoberId = await rent.pay();
        const expectedDate = "2026-10-08";
        await db.insert(billOccurrences).values({
          spaceId,
          seriesId: rent.series.id,
          source: "series",
          expectedDate,
          status: "overdue",
          currency: "EUR",
          expectedMinor: 50_000,
        });
        const { transactionId, paid } = await postRent(
          db,
          spaceId,
          rent,
          expectedDate,
          afterOctober.asOf,
          path,
        );
        const bills = await rent.stored();
        expect(bills).toMatchObject([
          overdueSeptember,
          { expectedDate, status: "paid", transactionId },
          { expectedDate: octoberPayment, status: "paid", transactionId: octoberId },
        ]);
        expect(paid).toMatchObject(
          path === "detection" ? [{ payload: { occurrenceId: bills[1]?.id, transactionId } }] : [],
        );
        expect((await recurringProjection(db, spaceId, afterOctober)).overdue).toMatchObject([
          septemberDebt,
        ]);
      }),
  );
}

test.each(["suggest", "auto", "off", "reconciliation"] as const)(
  "[control:B20-NEAREST-DRIFT] October 10 rent settles after the November 12 payment under %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(db, spaceId, mode === "auto" ? "auto" : "suggest", rentHistory);
      const asOf = "2026-11-13";
      const november = await postRent(db, spaceId, rent, "2026-11-12", asOf);
      expect(november.dayRule).toMatchObject({ day: 12 });
      const before = await rent.stored();
      expect(before).toMatchObject([
        overdueSeptember,
        { expectedDate: octoberPayment, status: "overdue", transactionId: null },
        { expectedDate: "2026-11-10", status: "late", transactionId: november.transactionId },
      ]);
      if (mode === "off") await setRecurringDetection(db, spaceId, "off");
      const { transactionId, paid } = await postRent(
        db,
        spaceId,
        rent,
        octoberPayment,
        asOf,
        mode === "reconciliation" ? mode : "detection",
      );
      expect(await rent.stored()).toMatchObject([
        overdueSeptember,
        { id: before[1]?.id, status: "paid", transactionId },
        { transactionId: november.transactionId },
      ]);
      expect(paid).toMatchObject(
        mode === "reconciliation"
          ? []
          : [{ payload: { occurrenceId: before[1]?.id, transactionId } }],
      );
      expect(
        (await recurringProjection(db, spaceId, { ...afterOctober, asOf })).overdue,
      ).toMatchObject([septemberDebt]);
    }),
);

const decemberRent = { asOf: "2026-11-16", from: "2026-12-01", to: "2026-12-31" };
const throughSeptember = [...rentHistory, rentDates.posted];

async function rentBalance(
  db: Db,
  rent: Awaited<ReturnType<typeof unpaidRent>>,
  date: string,
  balanceMinor: number,
) {
  await db.insert(accountBalancesDaily).values({
    spaceId: rent.series.spaceId,
    accountId: rent.series.primaryAccountId,
    date,
    balanceMinor,
    currency: "EUR",
    source: "derived",
  });
}

async function storeRent(
  db: Db,
  rent: Awaited<ReturnType<typeof unpaidRent>>,
  expectedDate: string,
  status: "expected" | "overdue" | "skipped" | "paid",
  overrideAmountMinor: number | null = null,
) {
  const id = uuid();
  await db.insert(billOccurrences).values({
    id,
    spaceId: rent.series.spaceId,
    seriesId: rent.series.id,
    source: "series",
    expectedDate,
    status,
    currency: "EUR",
    expectedMinor: 50_000,
    overrideAmountMinor,
  });
  return id;
}

for (const mode of ["suggest", "auto", "off"] as const) {
  test.each(["skipped", "paid"] as const)(
    `[control:B20-CLOSED-FIRST] a %s October 8 bill protects overdue October 10 rent under ${mode}`,
    (status) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, throughSeptember, "2026-09-11");
        const { transactionId: november } = await rent.post("Rent", "2026-11-10", -50_000);
        await detectSeries(db, spaceId, decemberRent.asOf, { transactionId: november });
        await storeRent(db, rent, "2026-10-08", status);
        await rentBalance(db, rent, decemberRent.asOf, 80_000);
        const before = await rent.stored();
        expect(before).toMatchObject([
          { expectedDate: "2026-10-08", status },
          { expectedDate: octoberPayment, status: "overdue", transactionId: null },
          { expectedDate: "2026-11-10", transactionId: november },
        ]);
        const shortfall = {
          overdue: [{ dueDate: octoberPayment, status: "overdue", transactionId: null }],
          committed: [{ currency: "EUR", amountMinor: 100_000 }],
          rows: [{ dueDate: "2026-12-10", projectedBalanceMinor: -20_000, mayNotBeCovered: true }],
        };
        expect(await recurringProjection(db, spaceId, decemberRent)).toMatchObject(shortfall);
        const { transactionId } = await rent.post("Rent", "2026-10-08", -50_000);
        const events = await detectSeries(db, spaceId, decemberRent.asOf, { transactionId });
        expect(events.filter((event) => event.event === "bill.paid")).toEqual([]);
        expect(await rent.stored()).toEqual(before);
        expect(await recurringProjection(db, spaceId, decemberRent)).toMatchObject(shortfall);
      }),
  );
}

for (const mode of ["suggest", "auto", "off", "reconciliation"] as const) {
  test.each(["2026-10-13", "2026-10-14"])(
    `[control:B20-LATE-DRIFT] a payment on %s settles October rent after November 15 under ${mode}`,
    (date) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(
          db,
          spaceId,
          mode === "auto" ? "auto" : "suggest",
          rentHistory,
        );
        const { asOf } = decemberRent;
        const november = await postRent(db, spaceId, rent, "2026-11-15", asOf);
        expect(november.dayRule).toMatchObject({ day: 15 });
        const before = await rent.stored();
        expect(before).toMatchObject([
          overdueSeptember,
          { expectedDate: octoberPayment, status: "overdue", transactionId: null },
          { expectedDate: "2026-11-10", status: "late", transactionId: november.transactionId },
        ]);
        if (mode === "off") await setRecurringDetection(db, spaceId, "off");
        const { transactionId, paid } = await postRent(
          db,
          spaceId,
          rent,
          date,
          asOf,
          mode === "reconciliation" ? mode : "detection",
        );
        expect(await rent.stored()).toMatchObject([
          overdueSeptember,
          { id: before[1]?.id, expectedDate: octoberPayment, status: "late", transactionId },
          { transactionId: november.transactionId },
        ]);
        expect(paid).toMatchObject(
          mode === "reconciliation"
            ? []
            : [{ payload: { occurrenceId: before[1]?.id, transactionId } }],
        );
        await rentBalance(db, rent, asOf, 120_000);
        expect(await recurringProjection(db, spaceId, decemberRent)).toMatchObject({
          overdue: [septemberDebt],
          committed: [{ currency: "EUR", amountMinor: 100_000 }],
          rows: [{ projectedBalanceMinor: 20_000, mayNotBeCovered: false }],
        });
      }),
  );
}

async function liveRent(db: Db, rent: Awaited<ReturnType<typeof unpaidRent>>, date: string) {
  const { transactionId } = await rent.post("Rent", date, -50_000);
  const events = await detectSeries(db, rent.series.spaceId, date, { transactionId });
  const [current] = await db
    .select()
    .from(recurringSeries)
    .where(eq(recurringSeries.id, rent.series.id));
  return {
    transactionId,
    paid: events.filter((e) => e.event === "bill.paid"),
    nextExpected: current?.nextExpected,
    dayRule: current?.dayRule,
  };
}

for (const mode of ["suggest", "auto", "off"] as const) {
  for (const status of ["expected", "skipped"] as const) {
    test.each([12, 14])(
      `[control:B20-FUTURE-DECISION] September %i keeps the ${status} October 10 bill under ${mode}`,
      (day) =>
        withProjection(async (db, spaceId) => {
          const rent = await unpaidRent(
            db,
            spaceId,
            mode === "off" ? "suggest" : mode,
            rentHistory,
          );
          const overrideAmountMinor = status === "expected" ? 55_000 : null;
          const id = await storeRent(db, rent, octoberPayment, status, overrideAmountMinor);
          const september = await liveRent(db, rent, "2026-09-" + day);
          expect(september).toMatchObject({ dayRule: { day }, nextExpected: "2026-10-" + day });
          if (mode === "off") await setRecurringDetection(db, spaceId, "off");
          const before = await recurringProjection(db, spaceId, {
            asOf: "2026-09-15",
            from: "2026-10-01",
            to: "2026-10-31",
          });
          const october = await liveRent(db, rent, octoberPayment);
          const settled = status === "expected";
          const decision = {
            id,
            expectedDate: octoberPayment,
            overrideAmountMinor,
            status: settled ? "paid_different" : "skipped",
            transactionId: settled ? october.transactionId : null,
          };
          const stored = await rent.stored();
          await rentBalance(db, rent, afterOctober.asOf, 80_000);
          const after = await recurringProjection(db, spaceId, afterOctober);
          const november = await liveRent(db, rent, "2026-11-" + day);
          expect(stored).toMatchObject([{ transactionId: september.transactionId }, decision]);
          expect(october.paid).toMatchObject(
            settled
              ? [{ payload: { occurrenceId: id, transactionId: october.transactionId } }]
              : [],
          );
          if (settled) expect(october.nextExpected).toStartWith("2026-11-");
          expect(before.rows).toMatchObject([
            {
              occurrenceId: id,
              dueDate: octoberPayment,
              amountMinor: overrideAmountMinor ?? 50_000,
              status,
            },
          ]);
          expect(after).toMatchObject({
            overdue: [],
            rows: [{ projectedBalanceMinor: 30_000, mayNotBeCovered: false }],
            committed: committedPayment,
          });
          expect(await rent.stored()).toMatchObject([
            { transactionId: september.transactionId },
            decision,
            { transactionId: november.transactionId },
          ]);
        }),
    );
  }

  test.each(["overdue", "skipped", "paid"] as const)(
    `[control:B20-EXTRA-STORED] a September 22 bill marked %s leaves September 10 due under ${mode}`,
    (status) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, rentHistory);
        const date = "2026-09-22";
        const id = await storeRent(db, rent, date, status);
        const { transactionId, paid } = await liveRent(db, rent, date);
        const settles = status === "overdue";
        expect(paid).toMatchObject(
          settles ? [{ payload: { occurrenceId: id, transactionId } }] : [],
        );
        expect((await rent.stored()).find((row) => row.id === id)).toMatchObject({
          status: settles ? "paid" : status,
          transactionId: settles ? transactionId : null,
        });
        const projected = await recurringProjection(db, spaceId, {
          asOf: date,
          from: "2026-10-01",
          to: "2026-10-31",
        });
        expect(projected.overdue).toMatchObject([septemberDebt]);
      }),
  );

  test.each(["expected", "skipped", "paid"] as const)(
    `[control:B20-EARLY-STORED] an October 8 bill marked %s replaces October 10 under ${mode}`,
    (status) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, throughSeptember, "2026-09-11");
        const expectedDate = "2026-10-08";
        const id = await storeRent(db, rent, expectedDate, status);
        const { transactionId, paid } = await liveRent(db, rent, expectedDate);
        const settles = status === "expected";
        expect(await rent.stored()).toMatchObject([
          {
            id,
            expectedDate,
            status: settles ? "paid" : status,
            transactionId: settles ? transactionId : null,
          },
        ]);
        expect(paid).toMatchObject(
          settles ? [{ payload: { occurrenceId: id, transactionId } }] : [],
        );
      }),
  );
}

test("[control:B20-CLOSED-HISTORY-DB] an unlinked October 8 payment leaves October 10 rent overdue", () =>
  withProjection(async (db, spaceId) => {
    const rent = await unpaidRent(db, spaceId, "suggest", throughSeptember, "2026-09-11");
    const october = await rent.post("Rent", "2026-10-08", -50_000);
    const november = await rent.post("Rent", "2026-11-10", -50_000);
    await detectSeries(db, spaceId, decemberRent.asOf, "history");
    const [current] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.id, rent.series.id));
    expect(current?.memberTransactionIds).toContain(october.transactionId);
    expect(current?.memberTransactionIds).toContain(november.transactionId);
    await storeRent(db, rent, "2026-10-08", "skipped");
    const occurrenceId = await storeRent(db, rent, octoberPayment, "overdue");
    const before = await rent.stored();
    expect(
      await recurringProjection(db, spaceId, { ...afterOctober, asOf: decemberRent.asOf }),
    ).toMatchObject({
      overdue: [
        {
          occurrenceId,
          dueDate: octoberPayment,
          status: "overdue",
          transactionId: null,
          committedMinor: 50_000,
        },
      ],
      committed: committedPayment,
    });
    expect(await rent.stored()).toEqual(before);
  }));

for (const mode of ["suggest", "auto", "off"] as const) {
  test.each([
    [
      "weekly",
      "2026-10-05",
      ["2026-08-31", "2026-09-07", "2026-09-14"],
      "2026-09-21",
      "2026-09-29",
      "2026-10-06",
      "2026-10-12",
      "2026-10-13",
    ],
    [
      "biweekly",
      "2026-09-29",
      ["2026-07-21", "2026-08-04", "2026-08-18"],
      "2026-09-01",
      "2026-09-17",
      "2026-10-01",
      "2026-10-13",
      "2026-10-15",
    ],
    [
      "biweekly",
      "2026-09-30",
      ["2026-07-21", "2026-08-04", "2026-08-18"],
      "2026-09-01",
      "2026-09-17",
      "2026-10-01",
      "2026-10-14",
      "2026-10-15",
    ],
  ] as const)(
    `[control:B20-SHIFTED-WEEK-DB] %s payment on %s settles the shifted date under ${mode}`,
    (cadence, date, history, first, late, due, detectedNext, confirmedNext) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(
          db,
          spaceId,
          mode === "off" ? "suggest" : mode,
          history,
          first,
        );
        expect(rent.series.cadence).toBe(cadence);
        await liveRent(db, rent, first);
        expect((await liveRent(db, rent, late)).nextExpected).toBe(due);
        if (mode === "off") await setRecurringDetection(db, spaceId, mode);
        const paid = await liveRent(db, rent, date);
        expect(paid.paid).toMatchObject([
          { payload: { transactionId: paid.transactionId, seriesId: rent.series.id } },
        ]);
        expect(paid.nextExpected).toBe(mode === "off" ? confirmedNext : detectedNext);
        expect((await rent.stored()).at(-1)).toMatchObject({
          expectedDate: due,
          transactionId: paid.transactionId,
          status: "paid",
        });
        const asOf = "2026-10-07";
        await rentBalance(db, rent, asOf, 40_000);
        expect(await recurringProjection(db, spaceId, { from: due, to: asOf, asOf })).toMatchObject(
          {
            rows: [{ dueDate: due, status: "paid", cashMinor: null, mayNotBeCovered: false }],
            overdue: [],
            committed: [],
          },
        );
      }),
  );
}

test.each(["skipped", "expected"] as const)(
  "[control:B20-WINDOW-DECISION] September respects the %s October 2 bill across the month end",
  (status) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(
        db,
        spaceId,
        "suggest",
        ["2026-05-02", "2026-06-02", "2026-07-02", "2026-08-02"],
        "2026-08-27",
      );
      const override = status === "expected" ? 55_000 : null;
      const id = await storeRent(db, rent, "2026-10-02", status, override);
      const paid = await liveRent(db, rent, "2026-08-28");
      expect(paid).toMatchObject({ dayRule: { day: 28 }, nextExpected: "2026-09-28" });
      const asOf = september.to;
      await rentBalance(db, rent, asOf, 40_000);
      const current = await recurringProjection(db, spaceId, { ...september, asOf });
      expect(current).toMatchObject({
        rows: [],
        overdue: [],
        committed: [],
        coverage: { state: "empty", reasons: [] },
      });
      const next = await recurringProjection(db, spaceId, {
        asOf,
        from: "2026-10-01",
        to: "2026-10-31",
      });
      expect(next.overdue).toEqual([]);
      expect(next.rows).toMatchObject([
        { occurrenceId: id, dueDate: "2026-10-02", status, amountMinor: override ?? 50_000 },
      ]);
      const november = await recurringProjection(db, spaceId, {
        asOf,
        from: "2026-11-01",
        to: "2026-11-30",
      });
      expect(november.rows.map((row) => row.dueDate)).toEqual(["2026-11-28"]);
      const { schedule } = await loan(db, spaceId);
      await db.insert(billOccurrences).values({
        spaceId,
        source: "loan_payment",
        targetAccountId: schedule.targetAccountId,
        cadence: "monthly",
        expectedDate: "2026-10-02",
        expectedMinor: 500,
        currency: "USD",
      });
      expect(await recurringProjection(db, spaceId, { ...september, asOf })).toEqual(current);
    }),
);

test("[control:B20-SHIFTED-FEED-DB] the loan schedule follows a shifted October payment", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const date of monthlyHistory) await pay(date);
    await detectSeries(db, spaceId, rentDates.reminder);
    const september = await pay("2026-09-12");
    await detectSeries(db, spaceId, "2026-09-12", { transactionId: september });
    const dueDate = "2026-10-12";
    expect(
      await db
        .update(recurringSeries)
        .set({ importance: "essential" })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning(),
    ).toMatchObject([{ dayRule: { day: 12 }, nextExpected: dueDate }]);
    const read = async (asOf: string, balanceMinor: number) => {
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor,
        currency: "EUR",
        source: "derived",
      });
      return recurringProjection(db, spaceId, { from: range.from, to: "2026-10-31", asOf }, [
        { ...schedule, dueDate: octoberPayment },
      ]);
    };
    expect(await read("2026-10-05", 80_000)).toMatchObject({
      rows: [{ dueDate, projectedBalanceMinor: 30_000, mayNotBeCovered: false }],
      overdue: [],
      committed: committedPayment,
    });
    const transactionId = await pay(dueDate);
    await detectSeries(db, spaceId, dueDate, { transactionId });
    expect(await read("2026-10-15", 40_000)).toMatchObject({
      rows: [
        {
          dueDate,
          transactionId,
          status: "paid",
          projectedBalanceMinor: 40_000,
          mayNotBeCovered: false,
        },
      ],
      overdue: [],
      committed: [],
    });
  }));

test("[control:B20-SHIFTED-TARGET-DB] a loan skip without a series replaces a nearby schedule", () =>
  withProjection(async (db, spaceId) => {
    const { schedule } = await loan(db, spaceId);
    const { targetAccountId, payingAccountId, currency, source, cadence } = schedule;
    await db.insert(billOccurrences).values({
      spaceId,
      targetAccountId,
      currency,
      source,
      cadence,
      expectedDate: "2026-10-12",
      expectedMinor: 50_000,
      status: "skipped",
    });
    const asOf = "2026-10-05";
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId: payingAccountId,
      date: asOf,
      balanceMinor: 40_000,
      currency,
      source: "derived",
    });
    const read = (to: string) =>
      recurringProjection(db, spaceId, { from: range.from, to, asOf }, [
        { ...schedule, dueDate: octoberPayment },
      ]);
    expect(await read("2026-10-31")).toMatchObject({
      rows: [{ dueDate: "2026-10-12", status: "skipped", mayNotBeCovered: false }],
      overdue: [],
      committed: [],
    });
    expect(await read(octoberPayment)).toMatchObject({
      rows: [],
      overdue: [],
      committed: [],
      coverage: { state: "empty" },
    });
  }));

test("[control:B20-REOPENED-DATE-DB] October 8 history leaves both rents due before the linked payment", () =>
  withProjection(async (db, spaceId) => {
    const rent = await unpaidRent(db, spaceId, "suggest", throughSeptember, "2026-09-11");
    const early = await rent.post("Rent", "2026-10-08", -50_000);
    await rent.post("Rent", "2026-11-10", -50_000);
    await detectSeries(db, spaceId, decemberRent.asOf, "history");
    const [series] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.id, rent.series.id));
    expect(series?.memberTransactionIds).toContain(early.transactionId);
    const later = await rent.post("Rent", "2026-10-12", -50_000);
    const id = await storeRent(db, rent, "2026-10-08", "expected");
    await db
      .update(billOccurrences)
      .set({ status: "late", transactionId: later.transactionId })
      .where(eq(billOccurrences.id, id));
    const open = await storeRent(db, rent, octoberPayment, "overdue");
    const stored = await rent.stored();
    expect(await recurringProjection(db, spaceId, afterOctober)).toMatchObject({
      overdue: [
        { occurrenceId: id, dueDate: "2026-10-08", status: "overdue", transactionId: null },
        { occurrenceId: open, dueDate: octoberPayment, status: "overdue", transactionId: null },
      ],
      committed: [{ currency: "EUR", amountMinor: 100_000 }],
    });
    expect(await rent.stored()).toEqual(stored);
  }));

test.each(["expected", "skipped"] as const)(
  "[control:B20-SHIFTED-REMINDER] only the stored %s date can produce a reminder after a shift",
  (status) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(db, spaceId, "suggest", rentHistory);
      const open = status === "expected";
      const id = await storeRent(db, rent, octoberPayment, status, open ? 55_000 : null);
      const shifted = "2026-10-14";
      expect(await liveRent(db, rent, "2026-09-14")).toMatchObject({ nextExpected: shifted });
      const before = await rent.stored();
      const onStoredDate = await reminderEvents(db, spaceId, "2026-10-07");
      const onShiftedDate = await reminderEvents(db, spaceId, "2026-10-11");
      expect(onShiftedDate).toEqual([]);
      expect(await rent.stored()).toEqual(before);
      expect(onStoredDate).toMatchObject(
        open
          ? [
              {
                event: "bill.due_soon",
                payload: {
                  occurrenceId: id,
                  dueDate: octoberPayment,
                  expected: { amountMinor: 55_000 },
                },
              },
            ]
          : [],
      );
      expect(await expectedBills(db, spaceId, { occurrenceId: id })).toMatchObject(
        open ? [{ id }] : [],
      );
      expect(await outstandingEssential(db, spaceId, rent.series.id, shifted)).toBe(false);
      expect(await outstandingEssential(db, spaceId, rent.series.id, octoberPayment)).toBe(open);
      await rentBalance(db, rent, range.asOf, 80_000);
      expect(await recurringProjection(db, spaceId, { ...range, to: "2026-10-31" })).toMatchObject({
        rows: [{ dueDate: octoberPayment, status, occurrenceId: id, mayNotBeCovered: false }],
        committed: open ? [{ currency: "EUR", amountMinor: 55_000 }] : [],
      });
    }),
);

test("[control:B20-SHIFTED-REMINDER-TARGET] a stored loan skip blocks a shifted series reminder", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const date of monthlyHistory) await pay(date);
    await detectSeries(db, spaceId, rentDates.reminder);
    const [series] = await db
      .update(recurringSeries)
      .set({ importance: "essential" })
      .where(eq(recurringSeries.spaceId, spaceId))
      .returning();
    if (!series) throw new Error("Missing loan series");
    await db.insert(billOccurrences).values({
      spaceId,
      targetAccountId: schedule.targetAccountId,
      cadence: schedule.cadence,
      source: schedule.source,
      currency: schedule.currency,
      expectedDate: "2026-09-12",
      expectedMinor: 50_000,
      status: "skipped",
    });
    expect(await outstandingEssential(db, spaceId, series.id, rentDates.posted)).toBe(false);
    expect(await reminderEvents(db, spaceId, rentDates.reminder)).toEqual([]);
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
    ).toMatchObject([{ expectedDate: "2026-09-12", status: "skipped" }]);
  }));

test.each(["skipped", "paid", "paid_different", "late"] as const)(
  "[control:B20-SHIFTED-ROLLBACK] removing November skips the shifted October slot marked %s",
  (status) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(db, spaceId, "suggest", rentHistory);
      await db.insert(billOccurrences).values({
        spaceId,
        source: "series",
        seriesId: rent.series.id,
        expectedDate: octoberPayment,
        status,
        expectedMinor: 50_000,
        currency: "EUR",
      });
      expect((await liveRent(db, rent, "2026-09-14")).nextExpected).toBe("2026-10-14");
      const november = await liveRent(db, rent, "2026-11-14");
      expect(november.paid).toHaveLength(1);
      await db
        .update(transactions)
        .set({ removedAt: decemberRent.asOf })
        .where(eq(transactions.id, november.transactionId));
      await withPinnedDay(decemberRent.asOf, () =>
        deliverHistory(db, spaceId, "transaction.updated", {
          transactionId: november.transactionId,
          diff: [{ field: "removed_at" }],
        }),
      );
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, rent.series.id)),
      ).toMatchObject([{ lastSeen: "2026-09-14", nextExpected: "2026-11-14" }]);
      expect(await rent.stored()).toMatchObject([
        { expectedDate: "2026-09-10", status: "late" },
        { expectedDate: octoberPayment, status },
        { expectedDate: "2026-11-14", status: "overdue", transactionId: null },
      ]);
    }),
);

test.each(["skipped", "expected"] as const)(
  "[control:B20-SHIFTED-RESTORE] restoring September respects the %s October date",
  (status) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(db, spaceId, "suggest", rentHistory);
      await storeRent(db, rent, octoberPayment, status);
      const { transactionId } = await liveRent(db, rent, "2026-09-14");
      await withPinnedDay(september.to, async () => {
        for (const removedAt of [september.to, null]) {
          await db
            .update(transactions)
            .set({ removedAt })
            .where(eq(transactions.id, transactionId));
          await deliverHistory(db, spaceId, "transaction.updated", {
            transactionId,
            diff: [{ field: "removed_at" }],
          });
        }
      });
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, rent.series.id)),
      ).toMatchObject([
        {
          lastSeen: "2026-09-14",
          nextExpected: status === "expected" ? octoberPayment : "2026-11-14",
        },
      ]);
    }),
);

for (const mode of ["suggest", "auto", "off"] as const) {
  test.each([
    {
      cadence: "weekly",
      history: ["2026-08-31", "2026-09-07", "2026-09-14"],
      first: "2026-09-21",
      late: "2026-09-30",
      secondDue: "2026-10-07",
      later: "2026-10-08",
      due: "2026-10-15",
      early: "2026-10-13",
      detectedNext: "2026-10-20",
      confirmedNext: "2026-10-22",
    },
    {
      cadence: "biweekly",
      history: ["2026-07-21", "2026-08-04", "2026-08-18"],
      first: "2026-09-01",
      late: "2026-09-18",
      secondDue: "2026-10-02",
      later: "2026-10-05",
      due: "2026-10-19",
      early: "2026-10-16",
      detectedNext: "2026-10-30",
      confirmedNext: "2026-11-02",
    },
  ])(
    `[control:B20-DRIFT-DB] two late $cadence payments leave the next bill payable under ${mode}`,
    ({
      cadence,
      history,
      first,
      late,
      secondDue,
      later,
      due,
      early,
      detectedNext,
      confirmedNext,
    }) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(
          db,
          spaceId,
          mode === "off" ? "suggest" : mode,
          history,
          first,
        );
        expect(rent.series.cadence).toBe(cadence);
        await liveRent(db, rent, first);
        expect((await liveRent(db, rent, late)).nextExpected).toBe(secondDue);
        expect((await liveRent(db, rent, later)).nextExpected).toBe(due);
        if (mode === "off") await setRecurringDetection(db, spaceId, mode);
        const paid = await liveRent(db, rent, early);
        expect(paid.paid).toMatchObject([
          { payload: { transactionId: paid.transactionId, seriesId: rent.series.id } },
        ]);
        expect(paid.nextExpected).toBe(mode === "off" ? confirmedNext : detectedNext);
        expect((await rent.stored()).at(-1)).toMatchObject({
          expectedDate: due,
          transactionId: paid.transactionId,
          status: "paid",
        });
        expect(
          await recurringProjection(db, spaceId, { from: due, to: due, asOf: due }),
        ).toMatchObject({
          rows: [{ dueDate: due, status: "paid", cashMinor: null }],
          overdue: [],
          committed: [],
        });
      }),
  );
}

async function shiftedOctober(db: Db, spaceId: string, mode: "suggest" | "auto" | "off") {
  const rent = await unpaidRent(
    db,
    spaceId,
    mode === "off" ? "suggest" : mode,
    ["2026-05-02", "2026-06-02", "2026-07-02", "2026-08-02"],
    "2026-08-27",
  );
  const id = await storeRent(db, rent, "2026-10-02", "skipped");
  const paid = await liveRent(db, rent, "2026-08-28");
  expect(paid).toMatchObject({ dayRule: { day: 28 }, nextExpected: "2026-09-28" });
  if (mode === "off") await setRecurringDetection(db, spaceId, mode);
  return { rent, id, transactionId: paid.transactionId };
}

test.each(["suggest", "auto", "off"] as const)(
  "[control:B20-MONTH-STEP-DB] the November payment leaves one skipped October bill under %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { rent, id } = await shiftedOctober(db, spaceId, mode);
      const paid = await liveRent(db, rent, "2026-11-28");
      expect(paid.paid).toMatchObject([{ payload: { transactionId: paid.transactionId } }]);
      expect((await rent.stored()).filter((bill) => bill.expectedDate >= range.from)).toMatchObject(
        [
          { id, expectedDate: "2026-10-02", status: "skipped" },
          { expectedDate: "2026-11-28", status: "paid", transactionId: paid.transactionId },
        ],
      );
      expect(
        await recurringProjection(db, spaceId, { ...afterOctober, asOf: "2026-11-30" }),
      ).toMatchObject({
        rows: [{ dueDate: "2026-11-28", status: "paid" }],
        overdue: [],
        committed: [],
      });
    }),
);

test("[control:B20-MONTH-STEP-RESTORE] restoring August advances past October's skipped bill", () =>
  withProjection(async (db, spaceId) => {
    const { rent, id, transactionId } = await shiftedOctober(db, spaceId, "suggest");
    await withPinnedDay(september.to, async () => {
      for (const removedAt of [september.to, null]) {
        await db.update(transactions).set({ removedAt }).where(eq(transactions.id, transactionId));
        await deliverHistory(db, spaceId, "transaction.updated", {
          transactionId,
          diff: [{ field: "removed_at" }],
        });
      }
    });
    expect(
      await db.select().from(recurringSeries).where(eq(recurringSeries.id, rent.series.id)),
    ).toMatchObject([{ lastSeen: "2026-08-28", nextExpected: "2026-11-28" }]);
    expect(
      await recurringProjection(db, spaceId, {
        from: range.from,
        to: "2026-10-31",
        asOf: september.to,
      }),
    ).toMatchObject({
      rows: [{ occurrenceId: id, dueDate: "2026-10-02", status: "skipped" }],
      overdue: [],
      committed: [],
    });
  }));

test.each([
  ["2026-10-10", "2026-10-12", "2026-10-05", "2026-10-01", "2026-10-10", "2026-10-11"],
  ["2026-09-28", "2026-10-02", "2026-09-25", "2026-09-01", "2026-09-30", "2026-10-01"],
] as const)(
  "[control:B20-SCHEDULE-CUTOFF-DB] the loan scheduled for %s counts once on %s across adjacent ranges",
  (scheduled, dueDate, asOf, start, cutoff, after) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      for (const month of ["07", "08", "09"]) await pay("2026-" + month + "-" + dueDate.slice(-2));
      await detectSeries(db, spaceId, asOf);
      expect(
        await db
          .update(recurringSeries)
          .set({ importance: "essential" })
          .where(eq(recurringSeries.spaceId, spaceId))
          .returning(),
      ).toMatchObject([{ nextExpected: dueDate }]);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor: 80_000,
        currency: "EUR",
        source: "derived",
      });
      const read = (from: string, to: string) =>
        recurringProjection(db, spaceId, { from, to, asOf }, [{ ...schedule, dueDate: scheduled }]);
      expect(await read(start, cutoff)).toMatchObject({
        rows: [],
        committed: [],
        overdue: [],
        coverage: { state: "empty", reasons: [] },
      });
      const whole = await read(start, "2026-10-31");
      expect(whole).toMatchObject({
        rows: [{ dueDate, projectedBalanceMinor: 30_000 }],
        committed: committedPayment,
      });
      expect(await read(after, "2026-10-31")).toEqual({ ...whole, from: after });
    }),
);

test.each(["expected", "paid"] as const)(
  "[control:B20-EXACT-REMINDER] the %s October 10 bill keeps its own status beside a skip",
  (status) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(db, spaceId, "suggest", throughSeptember, "2026-09-11");
      expect(rent.series.nextExpected).toBe(octoberPayment);
      await storeRent(db, rent, "2026-10-08", "skipped");
      const id = await storeRent(db, rent, octoberPayment, status, 55_000);
      const events = await reminderEvents(db, spaceId, "2026-10-07");
      const bills = await expectedBills(db, spaceId, { dueDate: octoberPayment });
      const current = await currentOccurrence(db, spaceId, id);
      const outstanding = await outstandingEssential(db, spaceId, rent.series.id, octoberPayment);
      const open = status === "expected";
      expect({ events, bills, current, outstanding }).toMatchObject({
        events: open
          ? [
              {
                event: "bill.due_soon",
                payload: {
                  occurrenceId: id,
                  dueDate: octoberPayment,
                  expected: { currency: "EUR", amountMinor: 55_000 },
                },
              },
            ]
          : [],
        bills: open ? [{ id, overrideAmountMinor: 55_000 }] : [],
        current: open ? { id, status: "expected", overrideAmountMinor: 55_000 } : null,
        outstanding: open,
      });
      expect(await recurringProjection(db, spaceId, { ...range, to: "2026-10-31" })).toMatchObject({
        rows: [{ status: "skipped" }, { occurrenceId: id, status, amountMinor: 55_000 }],
        committed: open ? [{ currency: "EUR", amountMinor: 55_000 }] : [],
      });
    }),
);

test("[control:B20-RESERVED-DB] September rent stays overdue beside an October skip in both ranges", () =>
  withProjection(async (db, spaceId) => {
    const rent = await unpaidRent(db, spaceId, "suggest", [
      "2026-06-30",
      "2026-07-30",
      "2026-08-30",
    ]);
    const { transactionId } = await rent.post("Rent", september.to, -50_000);
    await rent.post("Rent", "2026-10-30", -50_000);
    await detectSeries(db, spaceId, "2026-11-01", "history");
    const [series] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.id, rent.series.id));
    expect(series?.memberTransactionIds).toContain(transactionId);
    expect(series?.matchRule).toMatchObject({ day_window: 4 });
    const occurrenceId = await storeRent(db, rent, "2026-09-27", "overdue");
    await rentBalance(db, rent, september.to, 80_000);
    const read = (to: string) =>
      recurringProjection(db, spaceId, { ...september, asOf: september.to, to });
    expect((await read(september.to)).rows).toMatchObject([
      { occurrenceId, transactionId, status: "late" },
    ]);
    const skip = await storeRent(db, rent, "2026-10-01", "skipped");
    const before = await rent.stored();
    const overdue = {
      occurrenceId,
      dueDate: "2026-09-27",
      status: "overdue",
      transactionId: null,
      committedMinor: 50_000,
    };
    expect(await read("2026-10-31")).toMatchObject({
      rows: [overdue, { occurrenceId: skip, status: "skipped" }],
      committed: committedPayment,
    });
    expect(await read(september.to)).toMatchObject({
      rows: [overdue],
      overdue: [],
      committed: committedPayment,
      coverage: { state: "ready", reasons: [] },
    });
    expect(await rent.stored()).toEqual(before);
  }));

test.each(["loan_payment", "card_due"] as const)(
  "[control:B20-TARGET-CURRENCY] a skipped USD %s leaves the EUR reminder and debit intact",
  (source) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      for (const date of monthlyHistory) await pay(date);
      await detectSeries(db, spaceId, rentDates.reminder);
      const [series] = await db
        .update(recurringSeries)
        .set({ importance: "essential" })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      if (!series) throw new Error("Missing loan series");
      expect(series).toMatchObject({
        currency: "EUR",
        nextExpected: rentDates.posted,
        cadence: "monthly",
      });
      await db.insert(billOccurrences).values({
        spaceId,
        source,
        targetAccountId: schedule.targetAccountId,
        cadence: schedule.cadence,
        expectedDate: "2026-09-12",
        currency: "USD",
        expectedMinor: 50_000,
        status: "skipped",
      });
      const outstanding = await outstandingEssential(db, spaceId, series.id, rentDates.posted);
      const events = await reminderEvents(db, spaceId, rentDates.reminder);
      const projection = await recurringProjection(db, spaceId, {
        ...september,
        asOf: rentDates.reminder,
      });
      expect({ outstanding, events, committed: projection.committed }).toMatchObject({
        outstanding: true,
        events: [
          {
            event: "bill.due_soon",
            payload: {
              dueDate: rentDates.posted,
              expected: { currency: "EUR", amountMinor: 50_000 },
            },
          },
        ],
        committed: committedPayment,
      });
      const transactionId = await pay(rentDates.posted);
      const paid = await detectSeries(db, spaceId, rentDates.posted, { transactionId });
      expect(paid.filter((event) => event.event === "bill.paid")).toMatchObject([
        { payload: { seriesId: series.id, transactionId } },
      ]);
    }),
);

test("[control:B20-TARGET-CURRENCY-HISTORY] EUR history cannot settle an open USD loan bill", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const date of monthlyHistory) await pay(date);
    const transactionId = await pay(rentDates.posted);
    await detectSeries(db, spaceId, september.asOf, "history");
    const [series] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.spaceId, spaceId));
    expect(series?.memberTransactionIds).toContain(transactionId);
    await db.insert(billOccurrences).values({
      spaceId,
      source: schedule.source,
      targetAccountId: schedule.targetAccountId,
      cadence: schedule.cadence,
      expectedDate: "2026-09-12",
      currency: "USD",
      expectedMinor: 50_000,
    });
    const before = await recurringProjection(db, spaceId, september);
    await withPinnedDay(september.asOf, () =>
      deliverHistory(db, spaceId, "transaction.updated", {
        transactionId,
        diff: [{ field: "status" }],
      }),
    );
    const stored = await db
      .select()
      .from(billOccurrences)
      .where(eq(billOccurrences.spaceId, spaceId));
    const open = { currency: "USD", status: "expected", transactionId: null };
    expect({ rows: before.rows, stored }).toMatchObject({ rows: [open], stored: [open] });
  }));

test("[control:B20-TARGET-CURRENCY-RESTORE] a linked USD bill cannot advance the EUR cycle after removal", () =>
  withProjection(async (db, spaceId, userId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const date of ["2026-06-30", "2026-07-30"]) await pay(date);
    const august = await pay("2026-08-30");
    const importBatchId = uuid();
    await db.insert(importBatches).values({
      id: importBatchId,
      spaceId,
      accountId: schedule.payingAccountId,
      source: "csv",
      fileSha256: "f".repeat(64),
      signage: "outflow_negative",
      rowCount: 1,
      status: "completed",
    });
    const removed = await pay(september.to, importBatchId);
    await detectSeries(db, spaceId, range.asOf, "history");
    await db.insert(billOccurrences).values({
      spaceId,
      source: schedule.source,
      targetAccountId: schedule.targetAccountId,
      cadence: schedule.cadence,
      expectedDate: "2026-09-02",
      currency: "USD",
      expectedMinor: 50_000,
      status: "paid_different",
      transactionId: august,
    });
    await unlinkPayment(db, spaceId, userId, removed);
    await db
      .update(transactions)
      .set({ removedAt: range.asOf })
      .where(eq(transactions.id, removed));
    await withPinnedDay(range.asOf, () =>
      deliverHistory(db, spaceId, "import.undone", {
        importBatchId,
        softDeletedIds: [removed],
      }),
    );
    expect(
      await db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
    ).toMatchObject([{ currency: "EUR", lastSeen: "2026-08-30", nextExpected: september.to }]);
  }));

for (const mode of ["suggest", "auto", "off"] as const) {
  test.each([
    {
      cadence: "biweekly",
      history: ["2026-08-20", "2026-09-03", "2026-09-17", "2026-10-01"],
      nextExpected: "2026-10-15",
      skip: "2026-10-10",
      future: "2026-11-12",
      due: "2026-10-29",
    },
    {
      cadence: "weekly",
      history: ["2026-09-09", "2026-09-16", "2026-09-23", "2026-09-30"],
      nextExpected: "2026-10-07",
      skip: "2026-10-05",
      future: "2026-10-21",
      due: "2026-10-14",
    },
  ])(
    `[control:B20-OCCUPIED-ANCHOR-DB] a $cadence payment between decisions settles $due under ${mode}`,
    ({ cadence, history, nextExpected, skip, future, due }) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, history, "2026-10-02");
        expect(rent.series).toMatchObject({ cadence, nextExpected });
        await storeRent(db, rent, skip, "skipped");
        await storeRent(db, rent, future, "expected");
        const { paid, transactionId } = await liveRent(db, rent, due);
        expect(paid).toMatchObject([{ payload: { seriesId: rent.series.id, transactionId } }]);
        expect(await rent.stored()).toMatchObject([
          { expectedDate: skip, status: "skipped" },
          { expectedDate: due, status: "paid", transactionId },
          { expectedDate: future, status: "expected" },
        ]);
        expect(
          await recurringProjection(db, spaceId, { from: due, to: due, asOf: due }),
        ).toMatchObject({
          rows: [{ dueDate: due, status: "paid", cashMinor: null, transactionId }],
          overdue: [],
          committed: [],
        });
      }),
  );
}

for (const mode of ["suggest", "auto", "off"] as const) {
  test.each([
    {
      cadence: "quarterly",
      history: ["2025-09-28", "2025-12-28", "2026-03-28", "2026-06-28"],
      nextExpected: "2026-09-28",
      skip: "2026-10-02",
      due: "2026-12-28",
    },
    {
      cadence: "annual",
      history: ["2023-09-28", "2024-09-28", "2025-09-28"],
      nextExpected: "2026-09-28",
      skip: "2026-10-02",
      due: "2027-09-28",
    },
    {
      cadence: "biweekly",
      history: ["2026-08-06", "2026-08-20", "2026-09-03", "2026-09-17"],
      nextExpected: "2026-10-01",
      skip: "2026-10-06",
      due: "2026-10-15",
    },
  ])(
    `[control:B20-SKIP-STEP-DB] the $cadence skip preserves the payment on $due under ${mode}`,
    ({ cadence, history, nextExpected, skip, due }) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, history, "2026-09-25");
        expect(rent.series).toMatchObject({ cadence, nextExpected });
        await storeRent(db, rent, skip, "skipped");
        const before = await recurringProjection(db, spaceId, { from: due, to: due, asOf: skip });
        const { paid, transactionId } = await liveRent(db, rent, due);
        expect(before.rows).toMatchObject([{ dueDate: due, status: "expected" }]);
        expect(paid).toMatchObject([{ payload: { seriesId: rent.series.id, transactionId } }]);
        expect(await rent.stored()).toMatchObject([
          { expectedDate: skip, status: "skipped" },
          { expectedDate: due, status: "paid", transactionId },
        ]);
        expect(
          await recurringProjection(db, spaceId, { from: due, to: due, asOf: due }),
        ).toMatchObject({
          rows: [{ dueDate: due, status: "paid", cashMinor: null, transactionId }],
          overdue: [],
          committed: [],
        });
      }),
  );
}

const fortnightlyRent = {
  cadence: "biweekly",
  history: ["2026-08-06", "2026-08-20", "2026-09-03", "2026-09-17"],
  nextExpected: "2026-10-01",
  due: "2026-10-29",
};

for (const mode of ["suggest", "auto", "off"] as const) {
  test.each([
    { ...fortnightlyRent, skip: "2026-10-20" },
    { ...fortnightlyRent, skip: "2026-10-10" },
    {
      cadence: "quarterly",
      history: ["2025-09-28", "2025-12-28", "2026-03-28", "2026-06-28"],
      nextExpected: "2026-09-28",
      skip: "2027-01-02",
      due: "2027-03-28",
    },
    {
      cadence: "annual",
      history: ["2023-09-28", "2024-09-28", "2025-09-28"],
      nextExpected: "2026-09-28",
      skip: "2027-10-02",
      due: "2028-09-28",
    },
  ])(
    `[control:B20-LATER-SKIP-DB] skipping $nextExpected and $skip keeps $due payable under ${mode}`,
    ({ cadence, history, nextExpected, skip, due }) =>
      withProjection(async (db, spaceId) => {
        const rent = await unpaidRent(db, spaceId, mode, history, "2026-09-25");
        expect(rent.series).toMatchObject({ cadence, nextExpected });
        await storeRent(db, rent, nextExpected, "skipped");
        await storeRent(db, rent, skip, "skipped");
        const { paid, transactionId } = await liveRent(db, rent, due);
        expect(await rent.stored()).toMatchObject([
          { expectedDate: nextExpected, status: "skipped" },
          { expectedDate: skip, status: "skipped" },
          { expectedDate: due, status: "paid", transactionId },
        ]);
        expect(paid).toMatchObject([{ payload: { transactionId } }]);
        expect(
          await recurringProjection(db, spaceId, { from: due, to: due, asOf: due }),
        ).toMatchObject({
          rows: [{ dueDate: due, status: "paid", transactionId, cashMinor: null }],
          overdue: [],
          committed: [],
        });
      }),
  );
}

test.each(["suggest", "auto", "off"] as const)(
  "[control:B20-LATER-SKIP-CSV] one batch settles both sides of a shifted skip under %s",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { history, nextExpected, due } = fortnightlyRent;
      const rent = await unpaidRent(db, spaceId, mode, history, "2026-09-25");
      expect(rent.series.nextExpected).toBe(nextExpected);
      await storeRent(db, rent, "2026-10-20", "skipped");
      const importBatchId = uuid();
      const accountId = rent.series.primaryAccountId;
      await db.insert(importBatches).values({
        id: importBatchId,
        spaceId,
        accountId,
        source: "csv",
        fileSha256: "a".repeat(64),
        signage: "outflow_negative",
        rowCount: 2,
        status: "completed",
      });
      const first = uuid();
      const last = uuid();
      const rentRow = {
        spaceId,
        accountId,
        importBatchId,
        displayName: "Rent",
        currency: "EUR",
        amountMinor: -50_000,
        status: "posted",
      } as const;
      await db.insert(transactions).values([
        { ...rentRow, id: first, bookedDate: nextExpected },
        { ...rentRow, id: last, bookedDate: due },
      ]);
      const events = await detectSeries(db, spaceId, due, { importBatchId });
      expect(await rent.stored()).toMatchObject([
        { expectedDate: nextExpected, status: "paid", transactionId: first },
        { expectedDate: "2026-10-20", status: "skipped" },
        { expectedDate: due, status: "paid", transactionId: last },
      ]);
      expect(events.filter((e) => e.event === "bill.paid")).toMatchObject([
        { payload: { transactionId: first } },
        { payload: { transactionId: last } },
      ]);
    }),
);

test.each(["series", "loan_payment"] as const)(
  "[control:B20-LOOKAHEAD-DB] an October schedule funds the September %s override once",
  (source) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      const asOf = "2026-09-25";
      let seriesId = null;
      if (source === "series") {
        for (const date of ["2026-06-28", "2026-07-28", "2026-08-28"]) await pay(date);
        await detectSeries(db, spaceId, asOf);
        const [muted] = await db
          .update(recurringSeries)
          .set({ status: "muted" })
          .where(eq(recurringSeries.spaceId, spaceId))
          .returning();
        if (!muted) throw new Error("Missing loan series");
        seriesId = muted.id;
      }
      const { targetAccountId, payingAccountId, cadence, currency } = schedule;
      await db.insert(billOccurrences).values({
        spaceId,
        seriesId,
        source,
        targetAccountId,
        cadence,
        currency,
        expectedDate: "2026-09-28",
        expectedMinor: 50_000,
        overrideAmountMinor: 55_000,
        status: "expected",
      });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: payingAccountId,
        date: asOf,
        balanceMinor: 40_000,
        currency,
        source: "derived",
      });
      const read = (from: string, to: string) =>
        recurringProjection(db, spaceId, { from, to, asOf }, [
          { ...schedule, dueDate: "2026-10-02" },
        ]);
      const first = await read(september.from, september.to);
      expect(first).toMatchObject({
        rows: [
          {
            dueDate: "2026-09-28",
            payingAccountId,
            importance: "essential",
            projectedBalanceMinor: -15_000,
            mayNotBeCovered: true,
          },
        ],
        committed: [{ currency, amountMinor: 55_000 }],
        coverage: { state: "ready", reasons: [] },
      });
      expect(await read(range.from, "2026-10-31")).toMatchObject({ rows: [], committed: [] });
      expect(await read(september.from, "2026-10-31")).toEqual({ ...first, to: "2026-10-31" });
    }),
);

test.each(["schedule", "skip"] as const)(
  "[control:B20-LOOKAHEAD-RESERVE-DB] the October %s keeps the September 28 loan overdue at either cutoff",
  (source) =>
    withProjection(async (db, spaceId) => {
      const { pay, schedule } = await loan(db, spaceId);
      for (const date of ["2026-09-09", "2026-09-16", "2026-09-23"]) await pay(date);
      const transactionId = await pay(september.to);
      await detectSeries(db, spaceId, september.to, "history");
      const [series] = await db
        .update(recurringSeries)
        .set({ importance: "essential" })
        .where(eq(recurringSeries.spaceId, spaceId))
        .returning();
      if (!series) throw new Error("Missing weekly loan");
      expect(series).toMatchObject({ cadence: "weekly", nextExpected: "2026-10-07" });
      expect(series.memberTransactionIds).toContain(transactionId);
      const bill = {
        spaceId,
        seriesId: series.id,
        source: "series",
        targetAccountId: schedule.targetAccountId,
        cadence: "weekly",
        currency: "EUR",
        expectedMinor: 50_000,
      } as const;
      const due = "2026-09-28";
      await db.insert(billOccurrences).values({ ...bill, expectedDate: due, status: "overdue" });
      const period = { ...september, asOf: september.to };
      expect((await recurringProjection(db, spaceId, period)).rows).toMatchObject([
        { status: "late", transactionId },
      ]);
      if (source === "skip")
        await db
          .insert(billOccurrences)
          .values({ ...bill, expectedDate: range.from, status: "skipped" });
      const next = { ...schedule, cadence: bill.cadence, dueDate: range.from };
      const read = (to: string) =>
        recurringProjection(db, spaceId, { ...period, to }, source === "schedule" ? [next] : []);
      const full = await read(september.to);
      expect(full).toMatchObject({
        rows: [{ dueDate: due, status: "overdue", transactionId: null, committedMinor: 50_000 }],
        overdue: [],
        committed: committedPayment,
      });
      expect(await read(due)).toEqual({ ...full, to: due });
    }),
);

test.each(["active", "empty"] as const)(
  "[control:B20-CARD-LOOKAHEAD] an October payer leaves an %s card-only September unchanged",
  (month) =>
    withProjection(async (db, spaceId) => {
      const card = {
        spaceId,
        kind: "credit_card",
        classification: "liability",
        currency: "EUR",
      } as const;
      const deep = uuid();
      const payingAccountId = month === "active" ? uuid() : deep;
      await db.insert(accounts).values({
        ...card,
        id: deep,
        name: "Card A",
        historyCompleteFrom: "2025-01-01",
      });
      if (month === "active") {
        await db.insert(accounts).values({ ...card, id: payingAccountId, name: "Card B" });
        await db.insert(transactions).values(
          ["2026-06-12", "2026-07-12", "2026-08-12"].map((bookedDate) => ({
            spaceId,
            accountId: deep,
            bookedDate,
            manual: true,
            status: "posted" as const,
            currency: "EUR",
            displayName: "Streaming",
            amountMinor: -1200,
          })),
        );
        await detectSeries(db, spaceId, september.asOf);
      }
      const before = await recurringProjection(db, spaceId, september);
      if (month === "active") {
        expect(before.rows).toMatchObject([{ dueDate: "2026-09-12", payingAccountId: deep }]);
        expect(before.coverage).toEqual({ state: "ready", reasons: [] });
      } else {
        expect(before.rows).toEqual([]);
        expect(before.coverage).toEqual({ state: "partial", reasons: ["history_shallow"] });
      }
      const after = await recurringProjection(db, spaceId, september, [
        {
          spaceId,
          payingAccountId,
          targetAccountId: uuid(),
          source: "loan_payment",
          cadence: "monthly",
          currency: "EUR",
          amountMinor: 50_000n,
          importance: "essential",
          dueDate: "2026-10-05",
        },
      ]);
      expect(after).toEqual(before);
    }),
);

test("[control:B20-LOOKAHEAD-EMPTY-DB] a later USD schedule leaves September rates and coverage unchanged", () =>
  withProjection(async (db, spaceId) => {
    const { schedule } = await loan(db, spaceId);
    const before = await recurringProjection(db, spaceId, september);
    expect(before).toMatchObject({
      rows: [],
      committed: [],
      rates: [],
      coverage: { state: "empty", reasons: [] },
    });
    for (const payingAccountId of [uuid(), schedule.payingAccountId]) {
      const later = { ...schedule, currency: "USD", dueDate: "2026-10-05", payingAccountId };
      expect(await recurringProjection(db, spaceId, september, [later])).toEqual(before);
    }
  }));

for (const source of ["loan_payment", "card_due"] as const) {
  test.each(["skipped", "expected"] as const)(
    `[control:B20-SAME-DATE-CURRENCY-DB] a USD ${source} marked %s stays separate from the EUR bill`,
    (status) =>
      withProjection(async (db, spaceId) => {
        const { schedule, pay } = await loan(db, spaceId);
        for (const date of monthlyHistory) await pay(date);
        const dueDate = rentDates.posted;
        const transactionId = status === "expected" ? await pay(dueDate) : null;
        await detectSeries(db, spaceId, dueDate, "history");
        const [series] = await db
          .update(recurringSeries)
          .set({ importance: "essential" })
          .where(eq(recurringSeries.spaceId, spaceId))
          .returning();
        if (!series) throw new Error("Missing loan series");
        expect(series).toMatchObject({
          currency: "EUR",
          cadence: "monthly",
          nextExpected: transactionId ? octoberPayment : dueDate,
        });
        if (transactionId) expect(series.memberTransactionIds).toContain(transactionId);
        await db.insert(billOccurrences).values({
          spaceId,
          source,
          status,
          targetAccountId: schedule.targetAccountId,
          cadence: schedule.cadence,
          expectedDate: dueDate,
          currency: "USD",
          expectedMinor: 50_000,
        });
        const result = await recurringProjection(
          db,
          spaceId,
          { ...september, asOf: dueDate },
          transactionId ? [{ ...schedule, dueDate }] : [],
        );
        expect(result).toMatchObject({
          rows: [
            {
              dueDate,
              currency: "EUR",
              seriesId: series.id,
              status: transactionId ? "paid" : "expected",
              transactionId,
            },
            {
              dueDate,
              currency: "USD",
              status,
              seriesId: null,
              payingAccountId: null,
              transactionId: null,
            },
          ],
          committed: transactionId ? [{ currency: "USD", amountMinor: 50_000 }] : committedPayment,
        });
      }),
  );
}

test.each([
  {
    cadence: "biweekly",
    history: ["2026-08-06", "2026-08-20", "2026-09-03"],
    nextExpected: "2026-09-17",
    overdue: "2026-09-22",
    payment: "2026-10-01",
    later: "2026-10-15",
  },
  {
    cadence: "weekly",
    history: ["2026-09-03", "2026-09-10", "2026-09-17"],
    nextExpected: "2026-09-24",
    overdue: "2026-09-26",
    payment: "2026-09-30",
    later: "2026-10-08",
  },
  {
    cadence: "quarterly",
    history: ["2025-06-28", "2025-09-28", "2025-12-28"],
    nextExpected: "2026-03-28",
    overdue: "2026-04-02",
    payment: "2026-06-28",
    later: "2026-09-28",
  },
  {
    cadence: "annual",
    history: ["2022-09-28", "2023-09-28"],
    nextExpected: "2024-09-28",
    overdue: "2024-10-02",
    payment: "2025-09-28",
    later: "2026-09-28",
  },
])(
  "[control:B20-RESTORE-CYCLE-DB] restoring the $cadence payment leaves $overdue open",
  ({ cadence, history, nextExpected, overdue, payment, later }) =>
    withProjection(async (db, spaceId) => {
      const rent = await unpaidRent(db, spaceId, "suggest", history, nextExpected);
      expect(rent.series).toMatchObject({ cadence, nextExpected });
      const id = await storeRent(db, rent, overdue, "overdue");
      const { transactionId } = await rent.post("Rent", payment, -50_000);
      await rent.post("Rent", later, -50_000);
      await detectSeries(db, spaceId, later, "history");
      await withPinnedDay(later, async () => {
        for (const removedAt of [later, null]) {
          await db
            .update(transactions)
            .set({ removedAt })
            .where(eq(transactions.id, transactionId));
          await deliverHistory(db, spaceId, "transaction.updated", {
            transactionId,
            diff: [{ field: "removed_at" }],
          });
        }
      });
      expect((await rent.stored()).find((row) => row.id === id)).toMatchObject({
        status: "overdue",
        transactionId: null,
      });
    }),
);

const lateSeptember = { ...september, asOf: "2026-09-25" };

async function cardPayers(db: Db, spaceId: string) {
  const { pay, schedule } = await loan(db, spaceId);
  const deep = schedule.payingAccountId;
  const shallow = uuid();
  const card = { kind: "credit_card", classification: "liability" } as const;
  await db.update(accounts).set(card).where(eq(accounts.id, deep));
  await db
    .insert(accounts)
    .values({ ...card, id: shallow, spaceId, currency: "EUR", name: "Card B" });
  return { deep, shallow, pay, schedule: { ...schedule, payingAccountId: shallow } };
}

test.each(["2026-09-28", "2026-10-02"])(
  "[control:B20-RESOLVED-PAYER] the loan series supplies the payer for the %s schedule",
  (dueDate) =>
    withProjection(async (db, spaceId) => {
      const { deep, pay, schedule } = await cardPayers(db, spaceId);
      for (const date of ["2026-06-28", "2026-07-28", "2026-08-28"]) await pay(date);
      await detectSeries(db, spaceId, lateSeptember.asOf);
      await db.insert(billOccurrences).values({
        spaceId,
        source: schedule.source,
        targetAccountId: schedule.targetAccountId,
        cadence: schedule.cadence,
        expectedDate: "2026-09-28",
        currency: "EUR",
        expectedMinor: 50_000,
      });
      const result = await recurringProjection(db, spaceId, lateSeptember, [
        { ...schedule, dueDate },
      ]);
      expect(result).toMatchObject({
        rows: [{ payingAccountId: deep, dueDate: "2026-09-28" }],
        coverage: { state: "ready", reasons: [] },
        accounts: [{ accountId: deep }],
      });
    }),
);

test.each(["active", "empty", "past"] as const)(
  "[control:B20-RESOLVED-PAYER-SKIP] the %s range ignores a payer for a skip outside the range",
  (scenario) =>
    withProjection(async (db, spaceId) => {
      const { deep, schedule } = await cardPayers(db, spaceId);
      if (scenario !== "empty") {
        await db.insert(transactions).values(
          ["2026-06-20", "2026-07-20", "2026-08-20"].map((bookedDate) => ({
            spaceId,
            bookedDate,
            accountId: deep,
            manual: true,
            status: "posted" as const,
            displayName: "Streaming",
            currency: "EUR",
            amountMinor: -1200,
          })),
        );
        await detectSeries(db, spaceId, lateSeptember.asOf);
      }
      const past = scenario === "past";
      const dueDate = past ? "2026-09-05" : "2026-10-02";
      const period = past ? { ...lateSeptember, from: "2026-09-15" } : lateSeptember;
      await db.insert(billOccurrences).values(
        (past ? [dueDate] : [lateSeptember.asOf, dueDate]).map((expectedDate) => ({
          spaceId,
          expectedDate,
          source: schedule.source,
          targetAccountId: schedule.targetAccountId,
          cadence: schedule.cadence,
          currency: "EUR",
          expectedMinor: 50_000,
          status: "skipped" as const,
        })),
      );
      const result = await recurringProjection(db, spaceId, period, [
        {
          ...schedule,
          dueDate,
          payingAccountId: scenario === "empty" ? deep : schedule.payingAccountId,
        },
      ]);
      expect({
        coverage: result.coverage,
        payers: result.accounts.map((a) => a.accountId),
      }).toEqual(
        scenario === "empty"
          ? { coverage: { state: "partial", reasons: ["history_shallow"] }, payers: [] }
          : { coverage: { state: "ready", reasons: [] }, payers: [deep] },
      );
    }),
);

test.each(["checking", "credit_card"] as const)(
  "[control:B20-RESOLVED-PAYER-CASH] the %s payer funds an intervening bill and a bill in the range",
  (kind) =>
    withProjection(async (db, spaceId) => {
      const { schedule } =
        kind === "checking" ? await loan(db, spaceId) : await cardPayers(db, spaceId);
      const { payingAccountId, targetAccountId, currency, cadence, source } = schedule;
      if (kind === "checking")
        await db.insert(accountBalancesDaily).values({
          spaceId,
          accountId: payingAccountId,
          date: lateSeptember.asOf,
          balanceMinor: 40_000,
          currency,
          source: "derived",
        });
      await db.insert(billOccurrences).values({
        spaceId,
        source,
        targetAccountId,
        cadence,
        expectedDate: "2026-09-28",
        currency,
        expectedMinor: 50_000,
      });
      const read = (from: string) =>
        recurringProjection(db, spaceId, { ...lateSeptember, from }, [
          { ...schedule, dueDate: "2026-10-02" },
        ]);
      const coverage =
        kind === "checking"
          ? { state: "ready", reasons: [] }
          : { state: "partial", reasons: ["history_shallow"] };
      expect(await read(september.from)).toMatchObject({
        coverage,
        accounts: [{ accountId: payingAccountId }],
        rows: [
          {
            dueDate: "2026-09-28",
            payingAccountId,
            projectedBalanceMinor: kind === "checking" ? -10_000 : null,
            mayNotBeCovered: kind === "checking" ? true : null,
          },
        ],
      });
      expect(await read(september.to)).toMatchObject({
        rows: [],
        accounts: [{ accountId: payingAccountId }],
        coverage: kind === "checking" ? { state: "empty", reasons: [] } : coverage,
      });
    }),
);

async function loanSeriesWithBalance(
  db: Db,
  spaceId: string,
  accountId: string,
  date: string,
  balanceMinor: number,
) {
  await db.insert(accountBalancesDaily).values({
    spaceId,
    accountId,
    date,
    balanceMinor,
    currency: "EUR",
    source: "derived",
  });
  await detectSeries(db, spaceId, date, "history");
  return db
    .update(recurringSeries)
    .set({ importance: "essential" })
    .where(eq(recurringSeries.spaceId, spaceId))
    .returning();
}

test("[control:B20-SIBLING-OWNER-DB] the smaller monthly loan keeps its own unpaid bill", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const month of ["06", "07", "08"]) {
      await pay("2026-" + month + "-10");
      await pay("2026-" + month + "-12", undefined, 15_000);
    }
    await pay("2026-09-10");
    const asOf = "2026-09-13";
    const series = await loanSeriesWithBalance(db, spaceId, schedule.payingAccountId, asOf, 10_000);
    expect(series).toHaveLength(2);
    const second = series.find((row) => row.nextExpected === "2026-09-12");
    if (!second) throw new Error("Missing monthly loan");
    await db.insert(billOccurrences).values({
      spaceId,
      seriesId: second.id,
      source: "series",
      targetAccountId: schedule.targetAccountId,
      cadence: schedule.cadence,
      expectedDate: "2026-09-12",
      currency: "EUR",
      expectedMinor: 15_000,
    });
    const result = await recurringProjection(db, spaceId, { ...september, asOf });
    expect(result.rows).toMatchObject([
      {
        seriesId: second.id,
        dueDate: "2026-09-12",
        status: "overdue",
        transactionId: null,
        committedMinor: 15_000,
        projectedBalanceMinor: -5_000,
        mayNotBeCovered: true,
      },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000 }]);
  }));

test("[control:B20-SIBLING-SCHEDULE-DB] the matching schedule preserves the next weekly debit", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay } = await loan(db, spaceId);
    for (const date of ["2026-09-09", "2026-09-16", "2026-09-23", september.to]) await pay(date);
    for (const date of ["2026-09-10", "2026-09-17", "2026-09-24"])
      await pay(date, undefined, 15_000);
    const series = await loanSeriesWithBalance(
      db,
      spaceId,
      schedule.payingAccountId,
      september.to,
      10_000,
    );
    expect(series).toHaveLength(2);
    const second = series.find((row) => row.nextExpected === range.from);
    if (!second) throw new Error("Missing weekly loan");
    const result = await recurringProjection(
      db,
      spaceId,
      { ...september, asOf: september.to, to: "2026-10-31" },
      [{ ...schedule, cadence: "weekly", dueDate: range.from }],
    );
    const sameDay = result.rows.filter((row) => row.dueDate === range.from);
    expect(sameDay.map((row) => row.seriesId)).toEqual(series.map((row) => row.id).sort());
    expect(sameDay.find((row) => row.seriesId !== second.id)).toMatchObject({
      status: "paid",
      amountMinor: 50_000,
      committedMinor: null,
    });
    expect(sameDay.find((row) => row.seriesId === second.id)).toMatchObject({
      seriesId: second.id,
      dueDate: range.from,
      status: "expected",
      transactionId: null,
      committedMinor: 15_000,
      projectedBalanceMinor: -5_000,
      mayNotBeCovered: true,
    });
  }));

async function weeklyLoanReservation(db: Db, spaceId: string) {
  const { schedule, pay } = await loan(db, spaceId);
  for (const date of ["2026-09-09", "2026-09-16", "2026-09-23"]) await pay(date);
  const transactionId = await pay(september.to);
  for (const date of ["2026-09-08", "2026-09-15", "2026-09-22"]) await pay(date, undefined, 15_000);
  const series = await loanSeriesWithBalance(
    db,
    spaceId,
    schedule.payingAccountId,
    september.to,
    40_000,
  );
  const weekly = {
    targetAccountId: schedule.targetAccountId,
    cadence: "weekly",
    status: "mature",
  };
  expect(series).toMatchObject([weekly, weekly]);
  const primary = series.find((s) => s.memberTransactionIds.includes(transactionId));
  if (!primary) throw new Error("Missing weekly payment");
  const due = "2026-09-28";
  await db.insert(billOccurrences).values({
    spaceId,
    seriesId: primary.id,
    source: "series",
    targetAccountId: schedule.targetAccountId,
    cadence: "weekly",
    expectedDate: due,
    status: "overdue",
    currency: "EUR",
    expectedMinor: 50_000,
  });
  const second = series.find((row) => row.nextExpected === "2026-09-29");
  if (!second) throw new Error("Missing second weekly loan");
  return { schedule, pay, transactionId, primary, second, due };
}

test("[control:B20-SHARED-RESERVE-DB] only the October schedule keeps September 28 overdue across cutoffs", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, transactionId, primary, second, due } = await weeklyLoanReservation(
      db,
      spaceId,
    );
    const alone = await recurringProjection(db, spaceId, { ...september, asOf: september.to });
    expect(alone.rows).toMatchObject([
      { seriesId: primary.id, dueDate: due, status: "late", transactionId, committedMinor: null },
      {
        seriesId: second.id,
        dueDate: "2026-09-29",
        status: "overdue",
        transactionId: null,
        committedMinor: 15_000,
        projectedBalanceMinor: 25_000,
        mayNotBeCovered: false,
      },
    ]);
    expect(alone.committed).toEqual([{ currency: "EUR", amountMinor: 15_000 }]);
    for (const to of [september.to, due]) {
      const result = await recurringProjection(
        db,
        spaceId,
        { ...september, asOf: september.to, to },
        [{ ...schedule, cadence: "weekly", dueDate: "2026-10-01" }],
      );
      expect(
        result.rows.find((row) => row.dueDate === due),
        to,
      ).toMatchObject({
        status: "overdue",
        transactionId: null,
        committedMinor: 50_000,
      });
    }
  }));

test.each(["stored", "series", "September"] as const)(
  "[control:B20-NEAREST-LOOKAHEAD-DB] the October schedule uses the nearest %s date at either cutoff",
  (nearest) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      const { source, targetAccountId, cadence, currency } = schedule;
      let payingAccountId = schedule.payingAccountId;
      if (nearest === "series") {
        for (const month of ["07", "08", "09"]) {
          await pay("2026-" + month + "-12");
          await pay("2026-" + month + "-15", undefined, 15_000);
        }
        await detectSeries(db, spaceId, lateSeptember.asOf, "history");
        const series = await db
          .select()
          .from(recurringSeries)
          .where(eq(recurringSeries.spaceId, spaceId))
          .orderBy(recurringSeries.nextExpected);
        expect(series).toMatchObject([
          { status: "mature", targetAccountId, nextExpected: "2026-10-12" },
          { status: "mature", targetAccountId, nextExpected: "2026-10-15" },
        ]);
        payingAccountId = uuid();
        await db.insert(accounts).values({
          spaceId,
          id: payingAccountId,
          kind: "checking",
          classification: "asset",
          historyCompleteFrom: "2025-01-01",
          name: "Checking B",
          currency,
        });
      }
      const row = { spaceId, source, targetAccountId, cadence, currency, expectedMinor: 50_000 };
      const expectedDate = "2026-09-28";
      await db.insert(billOccurrences).values({ ...row, expectedDate, status: "expected" });
      if (nearest === "stored")
        await db
          .insert(billOccurrences)
          .values({ ...row, expectedDate: "2026-10-12", status: "skipped" });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: payingAccountId,
        date: lateSeptember.asOf,
        balanceMinor: 40_000,
        currency,
        source: "derived",
      });
      for (const to of ["2026-10-31", september.to]) {
        const result = await recurringProjection(db, spaceId, { ...lateSeptember, to }, [
          { ...schedule, payingAccountId, dueDate: "2026-10-08" },
        ]);
        expect(
          result.rows.find((bill) => bill.dueDate === expectedDate),
          to,
        ).toMatchObject(
          nearest === "September"
            ? {
                payingAccountId,
                importance: "essential",
                projectedBalanceMinor: -10_000,
                mayNotBeCovered: true,
              }
            : {
                payingAccountId: null,
                importance: "other",
                projectedBalanceMinor: null,
                mayNotBeCovered: null,
              },
        );
      }
    }),
);

test.each(["backward", "forward"])(
  "[control:B20-MUTED-SLOT-DB] only the matching October schedule moves %s at both cutoffs",
  (match) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      const { targetAccountId, cadence, currency } = schedule;
      const asOf = "2026-10-03";
      for (const month of ["06", "07", "08"]) {
        await pay("2026-" + month + "-30");
        await pay("2026-" + month + "-05", undefined, 15_000);
      }
      const transactionId = await pay(asOf);
      const series = await loanSeriesWithBalance(
        db,
        spaceId,
        schedule.payingAccountId,
        asOf,
        40_000,
      );
      expect(series).toHaveLength(2);
      const active = series.find((row) => row.memberTransactionIds.includes(transactionId));
      const muted = series.find((row) => row.id !== active?.id);
      if (!active || !muted) throw new Error("Missing monthly loan");
      expect(active.matchRule).toMatchObject({ day_window: 4 });
      await db
        .update(recurringSeries)
        .set({ status: "muted" })
        .where(eq(recurringSeries.id, muted.id));
      const bill = { spaceId, targetAccountId, cadence, currency, source: "series" } as const;
      await db.insert(billOccurrences).values({
        ...bill,
        seriesId: active.id,
        expectedDate: september.to,
        expectedMinor: 50_000,
        status: "overdue",
      });
      const dates = match === "backward" ? ["2026-10-05"] : ["2026-10-05", "2026-10-18"];
      await db.insert(billOccurrences).values(
        dates.map((expectedDate) => ({
          ...bill,
          seriesId: muted.id,
          expectedDate,
          expectedMinor: 15_000,
          status: "skipped" as const,
        })),
      );
      for (const to of ["2026-10-31", september.to]) {
        const range = { ...september, asOf, to };
        const activeSchedule = { ...schedule, dueDate: "2026-10-12" };
        const mutedSchedule = { ...activeSchedule, amountMinor: 15_000n };
        const alone = await recurringProjection(db, spaceId, range, [activeSchedule]);
        const result = await recurringProjection(db, spaceId, range, [
          activeSchedule,
          mutedSchedule,
        ]);
        const reversed = await recurringProjection(db, spaceId, range, [
          mutedSchedule,
          activeSchedule,
        ]);
        expect(reversed.rows).toEqual(result.rows);
        expect(alone.rows[0], to).toMatchObject({
          dueDate: september.to,
          status: "late",
          transactionId,
          committedMinor: null,
          projectedBalanceMinor: 40_000,
          mayNotBeCovered: false,
        });
        expect(result.rows.filter((row) => row.status !== "skipped")).toEqual(alone.rows);
        if (to === september.to) expect(result.rows).toHaveLength(1);
        else {
          expect(alone.rows[1]).toMatchObject({
            dueDate: activeSchedule.dueDate,
            status: "expected",
            committedMinor: 50_000,
            projectedBalanceMinor: -10_000,
            mayNotBeCovered: true,
          });
          expect(result.rows.filter((row) => row.status === "skipped")).toMatchObject([
            { dueDate: dates.at(-1), amountMinor: 15_000 },
          ]);
        }
      }
    }),
);

async function monthlyLoans(db: Db, spaceId: string, months = ["06", "07", "08"]) {
  const { schedule, pay } = await loan(db, spaceId);
  const { targetAccountId, cadence, currency, payingAccountId, source } = schedule;
  async function series(
    id: string,
    anchor: string,
    septemberDay?: string,
    expectedMinor = anchor === "10" ? 50_000 : 15_000,
    paidMinor = expectedMinor,
    expectedTolerancePct = 2,
  ) {
    const members: string[] = [];
    for (const month of months) {
      members.push(await pay("2026-" + month + "-" + anchor, undefined, expectedMinor));
    }
    const lastSeen = septemberDay ? "2026-09-" + septemberDay : "2026-08-" + anchor;
    if (septemberDay) members.push(await pay(lastSeen, undefined, paidMinor));
    const [amountClusterId] = members;
    if (!amountClusterId) throw new Error("Missing loan history");
    await db.insert(recurringSeries).values({
      id,
      spaceId,
      cadence,
      currency,
      expectedMinor,
      amountClusterId,
      direction: "outflow",
      status: "mature",
      importance: "essential",
      expectedTolerancePct,
      lastSeen,
      nextExpected: (septemberDay ? "2026-10-" : "2026-09-") + anchor,
      matchRule: {
        target_account_id: targetAccountId,
        account_id: payingAccountId,
        day_window: 4,
        amount_min_minor: expectedMinor,
        amount_max_minor: expectedMinor,
      },
      dayRule: { day: Number(anchor) },
      primaryAccountId: payingAccountId,
      evidenceIds: members,
      memberTransactionIds: members,
    });
    const payment = members.at(-1);
    if (!payment) throw new Error("Missing loan payment");
    return payment;
  }

  const bill = { spaceId, targetAccountId, cadence, currency, source };
  async function dueInOctober(day: string) {
    const id = uuid();
    await series(id, day, undefined, 50_000);
    await db
      .update(recurringSeries)
      .set({ nextExpected: "2026-10-" + day })
      .where(eq(recurringSeries.id, id));
  }
  return { series, bill, pay, schedule, dueInOctober };
}

test("[control:B20-SCHEDULE-COPIES-DB] two October loans keep the same balance with zero to three copies of a schedule", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, dueInOctober } = await monthlyLoans(db, spaceId);
    await dueInOctober("10");
    await dueInOctober("10");
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId: schedule.payingAccountId,
      date: range.asOf,
      balanceMinor: 80_000,
      currency: "EUR",
      source: "derived",
    });
    const read = (schedules: ScheduleRow[]) =>
      recurringProjection(db, spaceId, { ...range, to: "2026-10-31" }, schedules);
    const original = await read([]);
    expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
    expect(original.rows.map((row) => row.projectedBalanceMinor)).toEqual([30_000, -20_000]);
    const due = { ...schedule, dueDate: "2026-10-10" };
    for (const count of [1, 2, 3]) {
      const copies = Array.from({ length: count }, () => ({ ...due }));
      expect(await read(copies)).toEqual(original);
      const mixed = [...copies, { ...due, spaceId: uuid() }];
      expect(await read(mixed)).toEqual(original);
      expect(await read(mixed.reverse())).toEqual(original);
    }
  }));

test.each([false, true])(
  "[control:B20-SINGLE-USE-COPIES-DB] a stored skip covers one amount with an October series %s",
  (active) =>
    withProjection(async (db, spaceId) => {
      const { schedule, bill, dueInOctober } = await monthlyLoans(db, spaceId);
      if (active) await dueInOctober("01");
      const dueDate = "2026-09-16";
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: dueDate,
        expectedMinor: 15_000,
        status: "skipped",
      });
      const small = { ...schedule, dueDate, amountMinor: 15_000n };
      const large = { ...schedule, dueDate, amountMinor: 25_000n };
      const read = (schedules: ScheduleRow[]) =>
        recurringProjection(db, spaceId, september, schedules);
      const original = await read([small, large]);
      expect(original.rows).toHaveLength(2);
      expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 25_000 }]);
      expect(await read([large, small, { ...small }, { ...large }])).toEqual(original);
      expect(await read([small, { ...small }, large, { ...large }])).toEqual(original);
    }),
);

test.each([
  { scenario: "on time", day: "12", paid: "12", status: "paid" },
  { scenario: "five days late", day: "10", paid: "15", status: "late" },
  { scenario: "beside a backfill", day: "12", paid: "12", status: "paid" },
  { scenario: "on a joint restore", day: "12", paid: "12", status: "paid" },
] as const)(
  "[control:B20-TARGET-RECLAIM-DB] a shared loan returns to the second series $scenario",
  ({ scenario, day, paid, status }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const [first, second] = orderedIds(uuid(), uuid());
      const siblingDay = day === "12" ? "10" : "12";
      const asOf = "2026-09-17";
      const joint = scenario === "on a joint restore";
      const withSiblingPayment = joint || scenario === "beside a backfill";
      const sibling = await series(first, siblingDay, withSiblingPayment ? siblingDay : undefined);
      const transactionId = await series(second, day, paid);
      const ids = joint ? [sibling, transactionId] : [transactionId];
      const expectedDate = "2026-09-" + day;
      const id = uuid();
      await db.insert(billOccurrences).values({
        id,
        ...bill,
        expectedDate,
        status,
        expectedMinor: day === "12" ? 15_000 : 50_000,
        transactionId,
      });
      const stored = () => db.select().from(billOccurrences).where(eq(billOccurrences.id, id));
      const importBatchId = uuid();
      await withPinnedDay(asOf, async () => {
        for (const txn of ids)
          await db.update(transactions).set({ removedAt: asOf }).where(eq(transactions.id, txn));
        await deliverHistory(db, spaceId, "import.undone", { importBatchId, softDeletedIds: ids });
        expect(await stored()).toMatchObject([
          { seriesId: null, transactionId: null, status: "overdue" },
        ]);
        for (const txn of ids)
          await db.update(transactions).set({ removedAt: null }).where(eq(transactions.id, txn));
        await deliverHistory(db, spaceId, "import.restored", { importBatchId, restoredIds: ids });
        expect(await stored()).toMatchObject([{ seriesId: null, transactionId, status }]);
        const projection = await recurringProjection(db, spaceId, { ...september, asOf });
        expect(projection.rows.find((row) => row.occurrenceId === id)).toMatchObject({
          dueDate: expectedDate,
          status,
          transactionId,
          committedMinor: null,
        });
        const dates = await db
          .select({ next: recurringSeries.nextExpected })
          .from(recurringSeries)
          .where(eq(recurringSeries.spaceId, spaceId))
          .orderBy(recurringSeries.id);
        expect(dates).toEqual([
          { next: (withSiblingPayment ? "2026-10-" : "2026-09-") + siblingDay },
          { next: "2026-10-" + day },
        ]);
      });
    }),
);

async function excludeLoan(db: Db, spaceId: string, transactionId: string) {
  await db
    .update(transactions)
    .set({ status: "excluded" })
    .where(eq(transactions.id, transactionId));
  await deliverHistory(db, spaceId, "transaction.updated", {
    transactionId,
    diff: [{ field: "status" }],
  });
}

test.each([
  { scenario: "another series", kind: "series", amount: 15_000 },
  { scenario: "a payment within tolerance", kind: "series", amount: 15_400 },
  { scenario: "a one-off payment", kind: "manual", amount: 15_000 },
  { scenario: "a one-off payment on full replay", kind: "replay", amount: 15_400 },
])("[control:B20-TARGET-UNTOUCHED-DB] a loan change preserves $scenario", ({ kind, amount }) =>
  withProjection(async (db, spaceId, userId) => {
    const { series, bill, pay } = await monthlyLoans(db, spaceId);
    const first = await series(uuid(), "10", "10");
    const manual = kind !== "series";
    const expectedDate = manual ? "2026-09-20" : "2026-09-12";
    const transactionId = manual
      ? await pay(expectedDate, undefined, amount)
      : await series(uuid(), "12", "12", 15_000, amount, 5);
    await db
      .insert(billOccurrences)
      .values({ ...bill, expectedDate, expectedMinor: 15_000, status: "paid", transactionId });
    await withPinnedDay(lateSeptember.asOf, async () => {
      await unlinkPayment(db, spaceId, userId, first);
      if (kind === "replay") {
        await db.update(transactions).set({ status: "excluded" }).where(eq(transactions.id, first));
        await recheckHistory(db, spaceId);
      } else await excludeLoan(db, spaceId, first);
    });
    const stored = await db
      .select()
      .from(billOccurrences)
      .where(eq(billOccurrences.spaceId, spaceId));
    expect(stored).toMatchObject([{ seriesId: null, transactionId, status: "paid" }]);
  }),
);

async function undoLoans(db: Db, spaceId: string, ids: string[]) {
  const importBatchId = uuid();
  const mark = async (removedAt: string | null) => {
    for (const id of ids)
      await db.update(transactions).set({ removedAt }).where(eq(transactions.id, id));
  };
  await mark(lateSeptember.asOf);
  await deliverHistory(db, spaceId, "import.undone", { importBatchId, softDeletedIds: ids });
  return async () => {
    await mark(null);
    await deliverHistory(db, spaceId, "import.restored", { importBatchId, restoredIds: ids });
  };
}

test.each([
  { scenario: "two late payments", secondDay: "14", firstBill: false, secondAmount: 15_000 },
  { scenario: "equal distances", secondDay: "11", firstBill: false, secondAmount: 15_000 },
  { scenario: "two open bills", secondDay: "12", firstBill: true, secondAmount: 15_000 },
  { scenario: "a skipped bill", secondDay: null, firstBill: true, secondAmount: 15_000 },
  { scenario: "equal amounts", secondDay: "12", firstBill: true, secondAmount: 50_000 },
  { scenario: "overlapping tolerances", secondDay: "14", firstBill: false, secondAmount: 48_000 },
])(
  "[control:B20-TARGET-RESTORE-DB] restore matches shared loans with $scenario",
  ({ secondDay, firstBill, secondAmount }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const [low, high] = orderedIds(uuid(), uuid());
      const first = await series(secondDay === "14" ? high : low, "10", "13");
      const other = await series(
        secondDay === "14" ? low : high,
        "12",
        secondDay ?? undefined,
        secondAmount,
      );
      const second = secondDay ? other : null;
      const firstDue = {
        expectedDate: "2026-09-10",
        transactionId: first,
        status: "late",
      } as const;
      const secondDue = {
        expectedDate: "2026-09-12",
        transactionId: second,
        status: secondDay === null ? "skipped" : secondDay > "12" ? "late" : "paid",
      } as const;
      if (firstBill)
        await db.insert(billOccurrences).values({ ...bill, ...firstDue, expectedMinor: 50_000 });
      await db
        .insert(billOccurrences)
        .values({ ...bill, ...secondDue, expectedMinor: secondAmount });
      const stored = () =>
        db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.spaceId, spaceId))
          .orderBy(billOccurrences.expectedDate);
      await withPinnedDay(lateSeptember.asOf, async () => {
        const restore = await undoLoans(db, spaceId, second ? [first, second] : [first]);
        const open = { status: "overdue", transactionId: null };
        expect(await stored()).toMatchObject([
          ...(firstBill ? [open] : []),
          second ? open : secondDue,
        ]);
        await restore();
        expect(await stored()).toMatchObject([...(firstBill ? [firstDue] : []), secondDue]);
      });
    }),
);

async function excludeSecondLoan(
  db: Db,
  spaceId: string,
  userId: string,
  status: "overdue" | "skipped",
  amount: number,
) {
  const { series, bill } = await monthlyLoans(db, spaceId);
  await series(uuid(), "10");
  const second = uuid();
  const transactionId = await series(second, "12", "12", amount);
  await db
    .insert(billOccurrences)
    .values({ ...bill, expectedDate: "2026-09-10", expectedMinor: 50_000, status });
  await unlinkPayment(db, spaceId, userId, transactionId);
  await withPinnedDay(lateSeptember.asOf, () => excludeLoan(db, spaceId, transactionId));
  return second;
}

test.each([
  { status: "overdue", amount: 15_000 },
  { status: "skipped", amount: 15_000 },
  { status: "skipped", amount: 50_000 },
] as const)(
  "[control:B20-TARGET-DECISION-DB] the $status bill leaves the second loan of $amount due on its own date",
  ({ status, amount }) =>
    withProjection(async (db, spaceId, userId) => {
      const second = await excludeSecondLoan(db, spaceId, userId, status, amount);
      const [row] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, second));
      expect(row?.nextExpected).toBe("2026-09-12");
    }),
);

test("[control:B20-TARGET-UNDO-DB] undo reopens each loan on its own date", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill } = await monthlyLoans(db, spaceId);
    const [first, second] = orderedIds(uuid(), uuid());
    const one = await series(first, "10", "10");
    const two = await series(second, "12", "12");
    await db.insert(billOccurrences).values([
      {
        ...bill,
        expectedDate: "2026-09-10",
        expectedMinor: 50_000,
        transactionId: one,
        status: "paid",
      },
      {
        ...bill,
        expectedDate: "2026-09-12",
        expectedMinor: 15_000,
        transactionId: two,
        status: "paid",
      },
    ]);
    await withPinnedDay(lateSeptember.asOf, async () => {
      const restore = await undoLoans(db, spaceId, [one, two]);
      const dates = await db
        .select({ next: recurringSeries.nextExpected })
        .from(recurringSeries)
        .where(eq(recurringSeries.spaceId, spaceId))
        .orderBy(recurringSeries.id);
      expect(dates).toEqual([{ next: "2026-09-10" }, { next: "2026-09-12" }]);
      await restore();
    });
  }));

test.each([
  { status: "overdue", total: 65_000 },
  { status: "skipped", total: 15_000 },
] as const)(
  "[control:B20-TARGET-TOTAL-DB] the first $status loan leaves the second debit in the projection",
  ({ status, total }) =>
    withProjection(async (db, spaceId, userId) => {
      const second = await excludeSecondLoan(db, spaceId, userId, status, 15_000);
      const result = await recurringProjection(db, spaceId, lateSeptember);
      expect(result.rows).toMatchObject([
        { dueDate: "2026-09-10", status, amountMinor: 50_000 },
        { seriesId: second, dueDate: "2026-09-12", status: "overdue", committedMinor: 15_000 },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: total }]);
    }),
);

async function sharedLoanBill(db: Db, spaceId: string, status: "paid" | "expected") {
  const { pay, schedule } = await loan(db, spaceId);
  for (const month of ["06", "07", "08"]) {
    await pay("2026-" + month + "-10");
    await pay("2026-" + month + "-12", undefined, 15_000);
  }
  const transactionId = status === "paid" ? await pay("2026-09-12", undefined, 15_000) : null;
  const series = await loanSeriesWithBalance(
    db,
    spaceId,
    schedule.payingAccountId,
    "2026-09-13",
    40_000,
  );
  expect(series).toHaveLength(2);
  const first = series.find((s) => s.nextExpected === "2026-09-10");
  if (!first) throw new Error("Missing first loan");
  const second = series.find((s) => s.id !== first.id);
  if (!second) throw new Error("Missing second loan");
  const { targetAccountId, source, cadence, currency } = schedule;
  const id = uuid();
  await db.insert(billOccurrences).values({
    id,
    spaceId,
    targetAccountId,
    source,
    cadence,
    currency,
    status,
    transactionId,
    expectedDate: "2026-09-12",
    expectedMinor: 15_000,
  });
  return { id, first: first.id, second: second.id, pay, transactionId };
}

test("[control:B20-TARGET-PROJECTION-DB] the first loan remains due when the second is paid", () =>
  withProjection(async (db, spaceId) => {
    const { id, first, transactionId } = await sharedLoanBill(db, spaceId, "paid");
    const result = await recurringProjection(db, spaceId, lateSeptember);
    expect(result.rows).toMatchObject([
      { seriesId: first, dueDate: "2026-09-10", status: "overdue", committedMinor: 50_000 },
      { occurrenceId: id, dueDate: "2026-09-12", status: "paid", transactionId },
    ]);
    expect(result.committed).toEqual(committedPayment);
  }));

test("[control:B20-TARGET-REMINDER-DB] the first loan still gets a reminder when the second is paid", () =>
  withProjection(async (db, spaceId) => {
    const { first } = await sharedLoanBill(db, spaceId, "paid");
    const events = await reminderEvents(db, spaceId, "2026-09-07");
    expect(events).toMatchObject([
      {
        event: "bill.due_soon",
        payload: { dueDate: "2026-09-10", expected: { amountMinor: 50_000 } },
      },
    ]);
    const rows = await db.select().from(billOccurrences).where(eq(billOccurrences.seriesId, first));
    expect(rows).toMatchObject([{ expectedDate: "2026-09-10", status: "expected" }]);
  }));

test.each(["paid", "expected"] as const)(
  "[control:B20-TARGET-LIVE-DB] a live payment leaves the second %s loan alone",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { id, first, pay, transactionId } = await sharedLoanBill(db, spaceId, status);
      const payment = await pay("2026-09-10");
      const events = await detectSeries(db, spaceId, "2026-09-13", { transactionId: payment });
      expect(events.filter((e) => e.event === "bill.paid")).toMatchObject([
        { payload: { seriesId: first, transactionId: payment } },
      ]);
      const rows = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.spaceId, spaceId))
        .orderBy(billOccurrences.expectedDate);
      expect(rows).toMatchObject([
        { seriesId: first, expectedDate: "2026-09-10", status: "paid", transactionId: payment },
        { id, seriesId: null, expectedDate: "2026-09-12", status, transactionId },
      ]);
    }),
);

test("[control:B20-TARGET-MEMBER-DB] the first loan's history cannot pay the second loan", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill } = await monthlyLoans(db, spaceId);
    await series(uuid(), "10", "10");
    await series(uuid(), "12");
    await db
      .insert(billOccurrences)
      .values({ ...bill, expectedDate: "2026-09-13", expectedMinor: 15_000 });
    const result = await recurringProjection(db, spaceId, lateSeptember);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-13", status: "overdue", transactionId: null, committedMinor: 15_000 },
    ]);
  }));

test("[control:B20-TARGET-AMBIGUOUS-DB] equal loan amounts reserve only the exact skipped date", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill } = await monthlyLoans(db, spaceId);
    const first = uuid();
    await series(first, "10");
    await series(uuid(), "12", undefined, 50_000);
    await db
      .insert(billOccurrences)
      .values({ ...bill, expectedDate: "2026-09-12", expectedMinor: 50_000, status: "skipped" });
    const result = await recurringProjection(db, spaceId, lateSeptember);
    expect(result.rows).toMatchObject([
      { seriesId: first, dueDate: "2026-09-10", status: "overdue" },
      { dueDate: "2026-09-12", status: "skipped" },
    ]);
    expect(await reminderEvents(db, spaceId, "2026-09-07")).toMatchObject([
      { event: "bill.due_soon", payload: { dueDate: "2026-09-10" } },
    ]);
    expect(await reminderEvents(db, spaceId, "2026-09-09")).toEqual([]);
  }));

test("[control:B20-SHARED-CUTOFF-DB] a future payment leaves the earlier weekly shortfall unchanged", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, pay, primary, second, due } = await weeklyLoanReservation(db, spaceId);
    const read = async () => {
      const result = await recurringProjection(db, spaceId, { ...september, asOf: september.to }, [
        { ...schedule, cadence: "weekly", dueDate: "2026-10-01" },
      ]);
      return result.rows.find((row) => row.seriesId === primary.id && row.dueDate === due);
    };
    const before = await read();
    expect(before).toMatchObject({
      status: "overdue",
      transactionId: null,
      committedMinor: 50_000,
      projectedBalanceMinor: -10_000,
      mayNotBeCovered: true,
    });
    const transactionId = await pay("2026-10-02", undefined, 15_000);
    await detectSeries(db, spaceId, "2026-10-02", { transactionId });
    const stored = await db
      .select()
      .from(billOccurrences)
      .where(eq(billOccurrences.transactionId, transactionId));
    expect(stored).toMatchObject([
      { seriesId: second.id, expectedDate: "2026-09-29", status: "late" },
    ]);
    expect(await read()).toEqual(before);
  }));

const midSeptember = { ...september, asOf: "2026-09-15" };

test.each([
  { expectedDate: "2026-09-12", overrideAmountMinor: 50_000, total: 100_000 },
  { expectedDate: "2026-09-13", overrideAmountMinor: 30_000, total: 80_000 },
])(
  "[control:B20-EDIT-OWNER-DB] the second loan keeps its edited bill on $expectedDate",
  ({ expectedDate, overrideAmountMinor, total }) =>
    withProjection(async (db, spaceId) => {
      const { id, first } = await sharedLoanBill(db, spaceId, "expected");
      await db
        .update(billOccurrences)
        .set({ expectedDate, overrideAmountMinor })
        .where(eq(billOccurrences.id, id));
      const result = await recurringProjection(db, spaceId, midSeptember);
      expect(result.rows).toMatchObject([
        { seriesId: first, dueDate: "2026-09-10", amountMinor: 50_000 },
        { occurrenceId: id, dueDate: expectedDate, amountMinor: overrideAmountMinor },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: total }]);
    }),
);

test("[control:B20-EDIT-REMINDER-DB] an edit to the second loan keeps the first reminder", () =>
  withProjection(async (db, spaceId) => {
    const { id, first } = await sharedLoanBill(db, spaceId, "expected");
    await db
      .update(billOccurrences)
      .set({ overrideAmountMinor: 50_000 })
      .where(eq(billOccurrences.id, id));
    expect(await reminderEvents(db, spaceId, "2026-09-07")).toMatchObject([
      { event: "bill.due_soon", payload: { dueDate: "2026-09-10" } },
    ]);
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.seriesId, first)),
    ).toMatchObject([{ expectedDate: "2026-09-10", status: "expected" }]);
  }));

test("[control:B20-EDIT-PAYMENT-DB] the first loan payment leaves the edited bill open", () =>
  withProjection(async (db, spaceId) => {
    const { id, first, pay } = await sharedLoanBill(db, spaceId, "expected");
    await db
      .update(billOccurrences)
      .set({ overrideAmountMinor: 50_000 })
      .where(eq(billOccurrences.id, id));
    const transactionId = await pay("2026-09-10");
    await detectSeries(db, spaceId, midSeptember.asOf, { transactionId });
    const rows = await db
      .select()
      .from(billOccurrences)
      .where(eq(billOccurrences.spaceId, spaceId))
      .orderBy(billOccurrences.expectedDate);
    expect(rows).toMatchObject([
      { seriesId: first, expectedDate: "2026-09-10", status: "paid", transactionId },
      { id, seriesId: null, expectedDate: "2026-09-12", status: "expected", transactionId: null },
    ]);
  }));

test.each([
  { expectedDate: "2026-09-12", status: "overdue", nextExpected: "2026-10-12" },
  { expectedDate: "2026-09-13", status: "expected", nextExpected: "2026-09-12" },
] as const)(
  "[control:B20-EQUAL-HISTORY-DB] the first loan payment leaves the equal bill on $expectedDate open",
  ({ expectedDate, status, nextExpected }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const second = uuid();
      await series(uuid(), "10", "10");
      await series(second, "12", undefined, 50_000);
      await db.update(recurringSeries).set({ nextExpected }).where(eq(recurringSeries.id, second));
      const occurrenceId = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id: occurrenceId,
        expectedDate,
        expectedMinor: 50_000,
        status,
      });
      const result = await recurringProjection(db, spaceId, midSeptember);
      expect(result.rows.find((row) => row.occurrenceId === occurrenceId)).toMatchObject({
        status: "overdue",
        transactionId: null,
        committedMinor: 50_000,
      });
      expect(result.committed).toEqual(committedPayment);
    }),
);

test.each([15_000, 50_000])(
  "[control:B20-SCHEDULE-OWNER-DB] a schedule for %i leaves the first loan's late payment in place",
  (amountMinor) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const first = uuid();
      const transactionId = await series(first, "10", "12");
      await series(uuid(), "12", undefined, amountMinor);
      await db.insert(billOccurrences).values({
        ...bill,
        source: "series",
        seriesId: first,
        expectedDate: "2026-09-10",
        expectedMinor: 50_000,
        status: "overdue",
      });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: midSeptember.asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      const result = await recurringProjection(db, spaceId, midSeptember, [
        { ...schedule, dueDate: "2026-09-12", amountMinor: BigInt(amountMinor) },
      ]);
      expect(result.rows).toMatchObject([
        {
          seriesId: first,
          dueDate: "2026-09-10",
          status: "late",
          transactionId,
          committedMinor: null,
          mayNotBeCovered: false,
          projectedBalanceMinor: 40_000,
        },
        {
          dueDate: "2026-09-12",
          committedMinor: amountMinor,
          projectedBalanceMinor: amountMinor === 15_000 ? 25_000 : -10_000,
          mayNotBeCovered: amountMinor === 50_000,
        },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor }]);
    }),
);

test.each(["skipped", "overdue"] as const)(
  "[control:B20-EQUAL-RESTORE-DB] a late payment returns to the first loan when the other bill is %s",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const transactionId = await series(uuid(), "10", "13");
      await series(uuid(), "12", undefined, 50_000);
      const first = { ...bill, expectedDate: "2026-09-10", expectedMinor: 50_000 };
      const second = {
        ...bill,
        expectedDate: "2026-09-12",
        expectedMinor: 50_000,
        status,
        transactionId: null,
      };
      await db
        .insert(billOccurrences)
        .values([{ ...first, transactionId, status: "late" }, second]);
      const stored = () =>
        db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.spaceId, spaceId))
          .orderBy(billOccurrences.expectedDate);
      await withPinnedDay(midSeptember.asOf, async () => {
        const restore = await undoLoans(db, spaceId, [transactionId]);
        expect(await stored()).toMatchObject([
          { ...first, transactionId: null, status: "overdue" },
          second,
        ]);
        await restore();
        expect(await stored()).toMatchObject([{ ...first, transactionId, status: "late" }, second]);
      });
    }),
);

test("[control:B20-EQUAL-SKIP-DB] a shifted skip replaces the closest monthly debit across a month end", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill } = await monthlyLoans(db, spaceId);
    await series(uuid(), "05", undefined, 50_000);
    await series(uuid(), "25", undefined, 50_000);
    await db.insert(billOccurrences).values({
      ...bill,
      expectedDate: "2026-09-26",
      expectedMinor: 50_000,
      status: "skipped",
    });
    const result = await recurringProjection(db, spaceId, { ...september, asOf: september.to });
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-05", status: "overdue", amountMinor: 50_000 },
      { dueDate: "2026-09-26", status: "skipped", amountMinor: 50_000 },
    ]);
    expect(result.committed).toEqual(committedPayment);
  }));

async function loanWithOctoberPayment(db: Db, spaceId: string) {
  const loans = await monthlyLoans(db, spaceId);
  const members = [];
  for (const date of ["2026-06-10", "2026-07-10", "2026-08-10", octoberPayment])
    members.push(await loans.pay(date));
  const october = members.at(-1);
  if (!october) throw new Error("Missing October payment");
  await detectSeries(db, spaceId, afterOctober.asOf, "history");
  const [active] = await db
    .select()
    .from(recurringSeries)
    .where(eq(recurringSeries.spaceId, spaceId));
  if (!active) throw new Error("Missing active loan");
  expect(active.memberTransactionIds).toEqual(members);
  const septemberBill = { ...loans.bill, expectedDate: "2026-09-10", expectedMinor: 50_000 };
  return { ...loans, active, october, septemberBill };
}

test.each(["transaction.updated", "import.undone"])(
  "[control:B20-MANUAL-ROLLBACK-DB] a manual payment keeps September closed after %s",
  (event) =>
    withProjection(async (db, spaceId, userId) => {
      const { pay, active, october, septemberBill } = await loanWithOctoberPayment(db, spaceId);
      const transactionId = await pay(septemberBill.expectedDate);
      await db.insert(billOccurrences).values({ ...septemberBill, status: "paid", transactionId });
      await withPinnedDay(afterOctober.asOf, async () => {
        await unlinkPayment(db, spaceId, userId, october);
        if (event === "transaction.updated") await excludeLoan(db, spaceId, october);
        else await undoLoans(db, spaceId, [october]);
      });
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, active.id)),
      ).toMatchObject([{ lastSeen: "2026-08-10", nextExpected: octoberPayment }]);
      expect(await reminderEvents(db, spaceId, "2026-10-07")).toMatchObject([
        { event: "bill.due_soon", payload: { dueDate: octoberPayment } },
      ]);
    }),
);

test("[control:B20-MANUAL-LATE-DB] a manual payment keeps its link when its date moves past the bill", () =>
  withProjection(async (db, spaceId) => {
    const { pay, septemberBill } = await loanWithOctoberPayment(db, spaceId);
    const transactionId = await pay(septemberBill.expectedDate);
    await db.insert(billOccurrences).values({ ...septemberBill, status: "paid", transactionId });
    await db
      .update(transactions)
      .set({ authorizedDate: midSeptember.asOf })
      .where(eq(transactions.id, transactionId));
    await withPinnedDay(afterOctober.asOf, () => recheckHistory(db, spaceId));
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
    ).toMatchObject([{ ...septemberBill, status: "late", transactionId }]);
  }));

test.each(["tombstoned", "muted", "rejected"] as const)(
  "[control:B20-INACTIVE-ROLLBACK-DB] a %s loan cannot reopen a skipped date on the active loan",
  (status) =>
    withProjection(async (db, spaceId, userId) => {
      const { active, series, septemberBill, october } = await loanWithOctoberPayment(db, spaceId);
      const oldId = uuid();
      await series(oldId, "10");
      if (status === "rejected") {
        const [old] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, oldId));
        if (!old) throw new Error("Missing rejected loan");
        const { direction, currency, matchRule, evidenceIds, memberTransactionIds } = old;
        await db.insert(recurringRejections).values({
          spaceId,
          direction,
          currency,
          matchRule,
          evidenceIds,
          memberTransactionIds,
        });
      } else await db.update(recurringSeries).set({ status }).where(eq(recurringSeries.id, oldId));
      await db.insert(billOccurrences).values({ ...septemberBill, status: "skipped" });
      await unlinkPayment(db, spaceId, userId, october);
      await withPinnedDay(afterOctober.asOf, () => excludeLoan(db, spaceId, october));
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, active.id)),
      ).toMatchObject([{ lastSeen: "2026-08-10", nextExpected: octoberPayment }]);
    }),
);

test("[control:B20-SUGGEST-OWNER-DB] only the confirmed loan can settle its shifted bill in suggest mode", () =>
  withProjection(async (db, spaceId) => {
    const { id, first, second, pay } = await sharedLoanBill(db, spaceId, "expected");
    await setRecurringDetection(db, spaceId, "suggest");
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.id, first));
    await db
      .update(recurringSeries)
      .set({ status: "early_detection", userConfirmed: false, amountAgnostic: true })
      .where(eq(recurringSeries.id, second));
    await db
      .update(billOccurrences)
      .set({ expectedMinor: 50_000 })
      .where(eq(billOccurrences.id, id));
    const before = await recurringProjection(db, spaceId, midSeptember);
    expect(before.committed).toEqual(committedPayment);
    expect(before.rows).toMatchObject([
      { occurrenceId: id, dueDate: "2026-09-12", transactionId: null },
    ]);
    const transactionId = await pay("2026-09-10");
    await detectSeries(db, spaceId, midSeptember.asOf, { transactionId });
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
    ).toMatchObject([
      { id, seriesId: null, expectedDate: "2026-09-12", status: "paid", transactionId },
    ]);
    const after = await recurringProjection(db, spaceId, midSeptember);
    expect(after.committed).toEqual([]);
    expect(after.rows).toMatchObject([{ occurrenceId: id, status: "paid", transactionId }]);
  }));

test.each(["open", "paid"])(
  "[control:B20-OWNER-SLOT-DB] the second schedule survives when the first loan is %s",
  (state) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const first = uuid();
      const paid = state === "paid";
      const transactionId = await series(first, "10", paid ? "10" : undefined);
      await series(uuid(), "12", "12");
      if (paid)
        await db.insert(billOccurrences).values({
          ...bill,
          seriesId: first,
          source: "series",
          expectedDate: "2026-09-10",
          expectedMinor: 50_000,
          status: "paid",
          transactionId,
        });
      const result = await recurringProjection(db, spaceId, september, [
        { ...schedule, dueDate: "2026-09-12", amountMinor: 15_000n },
      ]);
      expect(result.rows).toMatchObject([
        { dueDate: "2026-09-10", amountMinor: 50_000, status: paid ? "paid" : "overdue" },
        { dueDate: "2026-09-12", amountMinor: 15_000, status: "expected" },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: paid ? 15_000 : 65_000 }]);
    }),
);

test.each(["2026-09-29", "2026-09-30"])(
  "[control:B20-OWNER-WEEK-DB] the closest weekly bill on the same loan takes the payment on %s",
  (effectiveDate) =>
    withProjection(async (db, spaceId) => {
      const { schedule, transactionId, primary, due } = await weeklyLoanReservation(db, spaceId);
      const later = effectiveDate === september.to;
      if (!later)
        await db
          .update(transactions)
          .set({ authorizedDate: effectiveDate })
          .where(eq(transactions.id, transactionId));
      const result = await recurringProjection(
        db,
        spaceId,
        { ...september, asOf: september.to, to: later ? "2026-10-05" : september.to },
        [{ ...schedule, cadence: "weekly", dueDate: "2026-10-01" }],
      );
      expect(result.rows.find((row) => row.transactionId === transactionId)).toMatchObject({
        seriesId: primary.id,
        dueDate: later ? "2026-10-01" : due,
        status: later ? "paid" : "late",
      });
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: later ? 65_000 : 15_000 }]);
    }),
);

test.each([
  {
    day: "10",
    paid: "13",
    other: "12",
    dueDate: "2026-09-14",
    amount: 50_000,
    remaining: 15_000,
    status: "late",
  },
  {
    day: "12",
    paid: "10",
    other: "10",
    dueDate: "2026-09-11",
    amount: 15_000,
    remaining: 50_000,
    status: "paid",
  },
])(
  "[control:B20-OWNER-SHIFT-DB] the shifted schedule on $dueDate leaves the other loan due",
  ({ day, paid, other, dueDate, amount, remaining, status }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const seriesId = uuid();
      const transactionId = await series(seriesId, day, paid);
      await series(uuid(), other);
      const expectedDate = "2026-09-" + day;
      await db.insert(billOccurrences).values({
        ...bill,
        seriesId,
        source: "series",
        expectedDate,
        expectedMinor: amount,
        status: "overdue",
      });
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: midSeptember.asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      const result = await recurringProjection(db, spaceId, midSeptember, [
        { ...schedule, dueDate, amountMinor: BigInt(amount) },
      ]);
      expect(result.rows.find((row) => row.seriesId === seriesId)).toMatchObject({
        dueDate: expectedDate,
        status,
        transactionId,
        mayNotBeCovered: false,
      });
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: remaining }]);
    }),
);

test.each(["muted", "tombstoned", "suggest"] as const)(
  "[control:B20-RESTORE-OWNER-DB] a loan outside the calendar (%s) reclaims its payment after import restore",
  (mode) =>
    withProjection(async (db, spaceId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const first = uuid();
      const transactionId = await series(first, "10", "10");
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate: "2026-09-10",
        expectedMinor: 50_000,
        status: "paid",
        transactionId,
      });
      const second = uuid();
      if (mode === "suggest") {
        await setRecurringDetection(db, spaceId, mode);
        await series(second, "12");
        await db
          .update(recurringSeries)
          .set({ userConfirmed: true })
          .where(eq(recurringSeries.id, second));
        await db.insert(billOccurrences).values({
          ...bill,
          seriesId: second,
          source: "series",
          expectedDate: "2026-09-12",
          expectedMinor: 15_000,
        });
      } else
        await db.update(recurringSeries).set({ status: mode }).where(eq(recurringSeries.id, first));
      const stored = () => db.select().from(billOccurrences).where(eq(billOccurrences.id, id));
      await withPinnedDay(lateSeptember.asOf, async () => {
        const restore = await undoLoans(db, spaceId, [transactionId]);
        expect(await stored()).toMatchObject([
          { seriesId: null, status: "overdue", transactionId: null },
        ]);
        await restore();
        expect(await stored()).toMatchObject([{ seriesId: null, status: "paid", transactionId }]);
      });
      const result = await recurringProjection(db, spaceId, lateSeptember);
      expect(result.committed).toEqual(
        mode === "suggest" ? [{ currency: "EUR", amountMinor: 15_000 }] : [],
      );
      if (mode === "suggest")
        expect(
          result.rows.find((row) => row.seriesId === second && row.dueDate === "2026-09-12"),
        ).toMatchObject({
          amountMinor: 15_000,
          status: "overdue",
          transactionId: null,
        });
    }),
);

async function monthlyPayment(db: Db, spaceId: string, kind: "rent" | "loan") {
  if (kind === "loan") return (await loan(db, spaceId)).pay;
  const post = await checking(db, spaceId);
  return async (date: string) => (await post("Rent", date, -50_000)).transactionId;
}

async function manualSeptember(db: Db, spaceId: string, kind: "rent" | "loan") {
  const pay = await monthlyPayment(db, spaceId, kind);
  const members = [];
  for (const date of monthlyHistory) members.push(await pay(date));
  await detectSeries(db, spaceId, rentDates.reminder);
  expect(await reminderEvents(db, spaceId, rentDates.reminder)).toMatchObject([
    { event: "bill.due_soon", payload: { dueDate: rentDates.posted } },
  ]);
  const october = await pay(octoberPayment);
  await detectSeries(db, spaceId, afterOctober.asOf, "history");
  const series = () =>
    db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
  const [active] = await series();
  if (!active) throw new Error("Missing monthly series");
  expect(active.memberTransactionIds).toEqual([...members, october]);
  const transactionId = await pay(rentDates.posted);
  const [bill] = await db
    .update(billOccurrences)
    .set({ transactionId, status: "paid" })
    .where(eq(billOccurrences.seriesId, active.id))
    .returning();
  if (!bill) throw new Error("Missing September reminder");
  expect(bill).toMatchObject({
    source: "series",
    expectedDate: rentDates.posted,
    seriesId: active.id,
  });
  const stored = () => db.select().from(billOccurrences).where(eq(billOccurrences.id, bill.id));
  return { october, transactionId, stored, series };
}

async function rollBackOctober(
  db: Db,
  spaceId: string,
  userId: string,
  kind: "rent" | "loan",
  october: string,
  asOf: string,
) {
  await withPinnedDay(asOf, async () => {
    if (kind === "loan") {
      await unlinkPayment(db, spaceId, userId, october);
      await excludeLoan(db, spaceId, october);
    } else {
      await db.update(transactions).set({ removedAt: asOf }).where(eq(transactions.id, october));
      await deliverHistory(db, spaceId, "import.undone", {
        importBatchId: uuid(),
        softDeletedIds: [october],
      });
    }
  });
}

test.each(["rent", "loan"] as const)(
  "[control:B20-SERIES-MANUAL-DB] September stays paid after the October %s payment leaves the series",
  (kind) =>
    withProjection(async (db, spaceId, userId) => {
      const { october, transactionId, stored, series } = await manualSeptember(db, spaceId, kind);
      await rollBackOctober(db, spaceId, userId, kind, october, afterOctober.asOf);
      expect({ bills: await stored(), series: await series() }).toMatchObject({
        bills: [{ status: "paid", transactionId }],
        series: [{ lastSeen: "2026-08-10", nextExpected: octoberPayment }],
      });
    }),
);

test.each(
  (["rent", "loan"] as const).flatMap((kind) => [
    { kind, scenario: "a late July payment", late: true, augustBill: false },
    {
      kind,
      scenario: "an October prepayment with a paid August bill",
      late: false,
      augustBill: true,
    },
    {
      kind,
      scenario: "an October prepayment without an August bill",
      late: false,
      augustBill: false,
    },
  ]),
)(
  "[control:B20-MANUAL-ANCHOR-DB] $scenario on the last $kind payment date keeps September due",
  ({ kind, late, augustBill }) =>
    withProjection(async (db, spaceId, userId) => {
      const asOf = "2026-10-15";
      const pay = await monthlyPayment(db, spaceId, kind);
      const members = [];
      for (const date of monthlyHistory) members.push(await pay(date));
      const august = members.at(-1);
      if (!august) throw new Error("Missing August payment");
      const october = await pay(octoberPayment);
      await detectSeries(db, spaceId, asOf, "history");
      const series = () =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
      const [active] = await series();
      if (!active) throw new Error("Missing monthly series");
      expect(active.memberTransactionIds).toEqual([...members, october]);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: active.primaryAccountId,
        date: asOf,
        balanceMinor: 80_000,
        currency: "EUR",
        source: "derived",
      });
      const bill = {
        spaceId,
        seriesId: active.id,
        currency: "EUR",
        expectedMinor: 50_000,
        source: "series",
      } as const;
      const augustDate = "2026-08-10";
      if (augustBill) {
        await db.insert(billOccurrences).values({
          ...bill,
          expectedDate: augustDate,
          status: "paid",
          transactionId: august,
        });
      }
      const transactionId = await pay(augustDate);
      const expectedDate = late ? "2026-07-10" : octoberPayment;
      const status = late ? "late" : "paid";
      await db.insert(billOccurrences).values({ ...bill, expectedDate, status, transactionId });
      await rollBackOctober(db, spaceId, userId, kind, october, asOf);
      const projection = await recurringProjection(db, spaceId, {
        asOf,
        from: "2026-08-01",
        to: afterOctober.to,
      });
      expect({
        series: await series(),
        committed: projection.committed,
        debits: projection.rows
          .filter((row) => row.cashMinor !== null && row.dueDate <= asOf)
          .map((row) => row.dueDate),
      }).toMatchObject({
        series: [
          { lastSeen: augustDate, nextExpected: rentDates.posted, memberTransactionIds: members },
        ],
        committed: [{ currency: "EUR", amountMinor: late ? 150_000 : 100_000 }],
        debits: late ? [rentDates.posted, octoberPayment] : [rentDates.posted],
      });
      expect(projection.rows.find((row) => row.dueDate === rentDates.posted)).toMatchObject({
        status: "overdue",
        projectedBalanceMinor: 30_000,
      });
      expect(projection.rows.at(-1)).toMatchObject({
        projectedBalanceMinor: late ? -70_000 : -20_000,
        mayNotBeCovered: true,
      });
      expect(
        await db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.transactionId, transactionId)),
      ).toMatchObject([{ expectedDate, status }]);
    }),
);

test.each(["rent", "loan"] as const)(
  "[control:B20-SERIES-MANUAL-CHANGE-DB] a late manual %s payment keeps its link until removal",
  (kind) =>
    withProjection(async (db, spaceId, userId) => {
      const { transactionId, stored } = await manualSeptember(db, spaceId, kind);
      await withPinnedDay(afterOctober.asOf, async () => {
        await db
          .update(transactions)
          .set({ authorizedDate: midSeptember.asOf })
          .where(eq(transactions.id, transactionId));
        await recheckHistory(db, spaceId);
        expect(await stored()).toMatchObject([{ status: "late", transactionId }]);
        if (kind === "loan") {
          await unlinkPayment(db, spaceId, userId, transactionId);
          await excludeLoan(db, spaceId, transactionId);
        } else await removeOctober(db, spaceId, transactionId);
        expect(await stored()).toMatchObject([{ status: "overdue", transactionId: null }]);
      });
    }),
);

test.each(["skipped", "paid", "smaller loan"] as const)(
  "[control:B20-MULTI-TIE-STORED-DB] a shifted schedule meets a bill between two loan dates (%s)",
  (scenario) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule, pay } = await monthlyLoans(db, spaceId);
      const first = uuid();
      await series(first, "10");
      await db
        .update(recurringSeries)
        .set({ nextExpected: "2026-10-10" })
        .where(eq(recurringSeries.id, first));
      const secondPayment = await series(uuid(), "20", "20", 50_000);
      const smaller = scenario === "smaller loan";
      if (smaller) {
        const third = uuid();
        await series(third, "15", undefined, 15_000);
        await db
          .update(recurringSeries)
          .set({ nextExpected: "2026-10-15" })
          .where(eq(recurringSeries.id, third));
      }
      const expectedDate = "2026-09-15";
      const status = scenario === "paid" ? "paid" : "skipped";
      const transactionId = status === "paid" ? await pay(expectedDate) : null;
      const occurrenceId = uuid();
      await db.insert(billOccurrences).values([
        { ...bill, id: occurrenceId, expectedDate, expectedMinor: 50_000, status, transactionId },
        {
          ...bill,
          expectedDate: "2026-09-20",
          expectedMinor: 50_000,
          status: "paid",
          transactionId: secondPayment,
        },
      ]);
      const result = await recurringProjection(db, spaceId, lateSeptember, [
        smaller
          ? { ...schedule, dueDate: "2026-09-13", amountMinor: 15_000n }
          : { ...schedule, dueDate: "2026-09-14" },
      ]);
      expect(result.committed).toEqual(smaller ? [{ currency: "EUR", amountMinor: 15_000 }] : []);
      expect(result.rows).toMatchObject([
        ...(smaller ? [{ dueDate: "2026-09-13", committedMinor: 15_000 }] : []),
        { occurrenceId, dueDate: expectedDate, status, transactionId, cashMinor: null },
        { dueDate: "2026-09-20", status: "paid", transactionId: secondPayment },
      ]);
    }),
);

function skippedLoanRollback(mode: "suggest" | "muted") {
  return withProjection(async (db, spaceId, userId) => {
    const { active, series, septemberBill, october } = await loanWithOctoberPayment(db, spaceId);
    if (mode === "suggest") {
      await setRecurringDetection(db, spaceId, mode);
      const confirmed = uuid();
      await series(confirmed, "12", undefined, 15_000);
      await db
        .update(recurringSeries)
        .set({ userConfirmed: true })
        .where(eq(recurringSeries.id, confirmed));
      expect(active.userConfirmed).toBe(false);
    } else {
      await db
        .update(recurringSeries)
        .set({ status: "muted" })
        .where(eq(recurringSeries.id, active.id));
    }
    await db.insert(billOccurrences).values({ ...septemberBill, status: "skipped" });
    await unlinkPayment(db, spaceId, userId, october);
    await withPinnedDay(afterOctober.asOf, () => excludeLoan(db, spaceId, october));
    const [rolledBack] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.id, active.id));
    await db
      .update(recurringSeries)
      .set(mode === "suggest" ? { userConfirmed: true } : { status: "mature" })
      .where(eq(recurringSeries.id, active.id));
    expect({
      lastSeen: rolledBack?.lastSeen,
      nextExpected: rolledBack?.nextExpected,
      reminders: await reminderEvents(db, spaceId, "2026-10-07"),
    }).toMatchObject({
      lastSeen: "2026-08-10",
      nextExpected: octoberPayment,
      reminders: [
        {
          event: "bill.due_soon",
          payload: { dueDate: octoberPayment, expected: { amountMinor: 50_000, currency: "EUR" } },
        },
      ],
    });
  });
}

test("[control:B20-SUGGEST-SKIP-DECISION-DB] confirming the second loan restores its October reminder after a September skip", () =>
  skippedLoanRollback("suggest"));

test("[control:B20-MUTED-SKIP-DECISION-DB] unmuting the only loan restores its October reminder after a September skip", () =>
  skippedLoanRollback("muted"));

async function skippedMidmonthLoan(db: Db, spaceId: string) {
  const { series, bill, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
  await db.insert(billOccurrences).values({
    ...bill,
    expectedDate: midSeptember.asOf,
    expectedMinor: 50_000,
    status: "skipped",
  });
  return { series, bill, schedule, dueInOctober };
}

test.each([
  {
    first: "11",
    second: "19",
    third: "25",
    asOf: "2026-09-20",
    dueDate: "2026-09-25",
    paid: false,
  },
  { first: "10", second: "20", third: "26", asOf: "2026-09-20", dueDate: "2026-09-24", paid: true },
])(
  "[control:B20-TIE-DISTANCE-DB] a skip between two loans leaves the $dueDate shortfall",
  ({ first, second, third, asOf, dueDate, paid }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule, dueInOctober } = await skippedMidmonthLoan(db, spaceId);
      await dueInOctober(first);
      const transactionId = await series(uuid(), second, second, 50_000);
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: "2026-09-" + second,
        expectedMinor: 50_000,
        status: "paid",
        transactionId,
      });
      if (paid) await series(uuid(), third, third, 50_000);
      else await dueInOctober(third);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      const result = await recurringProjection(db, spaceId, { ...september, asOf }, [
        { ...schedule, dueDate },
      ]);
      expect(result.committed).toEqual(committedPayment);
      expect(result.rows.at(-1)).toMatchObject({ ...shortfall, dueDate, status: "expected" });
    }),
);

test("[control:B20-TIE-OUTSIDE-DB] a skip outside both loan windows leaves both schedules due", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, dueInOctober } = await skippedMidmonthLoan(db, spaceId);
    await dueInOctober("03");
    await dueInOctober("27");
    const result = await recurringProjection(db, spaceId, midSeptember, [
      { ...schedule, dueDate: "2026-09-05" },
      { ...schedule, dueDate: "2026-09-25" },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-05", committedMinor: 50_000 },
      { dueDate: midSeptember.asOf, status: "skipped" },
      { dueDate: "2026-09-25", committedMinor: 50_000 },
    ]);
  }));

test("[control:B20-PEER-MUTED-DB] unmuting a loan keeps September due when a smaller muted loan skipped it", () =>
  withProjection(async (db, spaceId, userId) => {
    const { active, series, septemberBill, october } = await loanWithOctoberPayment(db, spaceId);
    const smaller = uuid();
    await series(smaller, "10", undefined, 15_000);
    await db
      .update(recurringSeries)
      .set({ status: "muted" })
      .where(eq(recurringSeries.spaceId, spaceId));
    await db
      .insert(billOccurrences)
      .values({ ...septemberBill, expectedMinor: 15_000, status: "skipped" });
    await rollBackOctober(db, spaceId, userId, "loan", october, afterOctober.asOf);
    const [resumed] = await db
      .update(recurringSeries)
      .set({ status: "mature" })
      .where(eq(recurringSeries.id, active.id))
      .returning();
    expect(resumed?.nextExpected).toBe("2026-09-10");
    const period = { ...september, asOf: afterOctober.asOf, to: "2026-10-31" };
    const result = await recurringProjection(db, spaceId, period);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-10", status: "overdue", committedMinor: 50_000 },
      { dueDate: octoberPayment, committedMinor: 50_000 },
    ]);
    await db
      .update(recurringSeries)
      .set({ status: "muted" })
      .where(eq(recurringSeries.id, active.id));
    await db
      .update(recurringSeries)
      .set({ status: "mature" })
      .where(eq(recurringSeries.id, smaller));
    expect((await recurringProjection(db, spaceId, period)).rows).toMatchObject([
      { dueDate: "2026-09-10", status: "skipped", amountMinor: 15_000 },
      { dueDate: octoberPayment, committedMinor: 15_000 },
    ]);
  }));

async function suggestedLoanPeers(
  db: Db,
  spaceId: string,
  series: Awaited<ReturnType<typeof monthlyLoans>>["series"],
  amount: number,
) {
  await setRecurringDetection(db, spaceId, "suggest");
  const confirmed = uuid();
  await series(confirmed, "25", undefined, 25_000);
  await db
    .update(recurringSeries)
    .set({ userConfirmed: true })
    .where(eq(recurringSeries.id, confirmed));
  await series(uuid(), "12", undefined, amount);
}

test.each([50_000, 15_000])(
  "[control:B20-PEER-SKIP-DB] a suggested loan keeps September due when another skips %i on the 12th",
  (expectedMinor) =>
    withProjection(async (db, spaceId, userId) => {
      const { active, series, bill, october } = await loanWithOctoberPayment(db, spaceId);
      await suggestedLoanPeers(db, spaceId, series, expectedMinor);
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedDate: "2026-09-12", expectedMinor, status: "skipped" });
      await rollBackOctober(db, spaceId, userId, "loan", october, afterOctober.asOf);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, active.id)),
      ).toMatchObject([
        { lastSeen: "2026-08-10", nextExpected: "2026-09-10", userConfirmed: false },
      ]);
    }),
);

test("[control:B20-PEER-OPEN-DB] restoring a suggested loan payment leaves the smaller loan overdue", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill } = await monthlyLoans(db, spaceId);
    const transactionId = await series(uuid(), "10", "10");
    await suggestedLoanPeers(db, spaceId, series, 15_000);
    const id = uuid();
    await db.insert(billOccurrences).values({
      ...bill,
      id,
      expectedDate: "2026-09-12",
      expectedMinor: 15_000,
      status: "overdue",
    });
    await withPinnedDay(lateSeptember.asOf, async () => {
      const restore = await undoLoans(db, spaceId, [transactionId]);
      await restore();
    });
    expect(await db.select().from(billOccurrences).where(eq(billOccurrences.id, id))).toMatchObject(
      [{ seriesId: null, status: "overdue", transactionId: null }],
    );
  }));

test("[control:B20-LOAN-MERGE-DUE-DB] a loan payment already linked to July keeps August due after a merge", () =>
  withProjection(async (db, spaceId, userId) => {
    const { pay, bill } = await monthlyLoans(db, spaceId);
    const june = await pay("2026-06-10");
    const july = await pay("2026-07-10");
    const loserId = await pay("2026-08-11");
    await detectSeries(db, spaceId, september.asOf, "history");
    const history = () =>
      db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
    expect(await history()).toMatchObject([
      { nextExpected: "2026-09-11", memberTransactionIds: [june, july, loserId] },
    ]);
    const canonicalId = await pay("2026-08-10");
    const id = uuid();
    await db.insert(billOccurrences).values({
      ...bill,
      id,
      expectedDate: "2026-07-10",
      expectedMinor: 50_000,
      status: "late",
      transactionId: canonicalId,
    });
    await unlinkPayment(db, spaceId, userId, loserId);
    await db
      .update(transactions)
      .set({ mergedIntoId: canonicalId })
      .where(eq(transactions.id, loserId));
    await withPinnedDay(september.asOf, () =>
      deliverHistory(db, spaceId, "duplicate.merged", { loserId, canonicalId }),
    );
    expect(await history()).toMatchObject([
      {
        lastSeen: "2026-08-10",
        nextExpected: "2026-08-11",
        memberTransactionIds: [june, july, canonicalId],
      },
    ]);
    expect(await db.select().from(billOccurrences).where(eq(billOccurrences.id, id))).toMatchObject(
      [{ seriesId: null, status: "late", transactionId: canonicalId, expectedDate: "2026-07-10" }],
    );
  }));

test("[control:B20-TIE-SMALLER-DB] a schedule between two loans leaves the smaller loan due the next day", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
    await dueInOctober("11");
    await dueInOctober("19");
    await series(uuid(), "16", undefined, 15_000);
    const asOf = "2026-09-10";
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId: schedule.payingAccountId,
      date: asOf,
      balanceMinor: 40_000,
      currency: "EUR",
      source: "derived",
    });
    const result = await recurringProjection(db, spaceId, { ...september, asOf }, [
      { ...schedule, dueDate: "2026-09-15" },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 65_000 }]);
    expect(result.rows).toMatchObject([
      { ...shortfall, dueDate: "2026-09-15", status: "expected" },
      { dueDate: "2026-09-16", committedMinor: 15_000 },
    ]);
  }));

test("[control:B20-OUTSIDE-PAID-DB] a smaller schedule outside both windows stays due beside a shifted payment", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
    await dueInOctober("26");
    const seriesId = uuid();
    const transactionId = await series(seriesId, "04", "14", 50_000);
    await db.insert(billOccurrences).values({
      ...bill,
      source: "series",
      seriesId,
      expectedDate: "2026-09-14",
      expectedMinor: 50_000,
      status: "paid",
      transactionId,
    });
    const result = await recurringProjection(db, spaceId, lateSeptember, [
      { ...schedule, dueDate: "2026-09-15", amountMinor: 15_000n },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000 }]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-14", status: "paid", transactionId },
      { dueDate: "2026-09-15", committedMinor: 15_000 },
    ]);
  }));

test.each([false, true])(
  "[control:B20-TIE-ONE-SKIP-DB] one skip covers one loan with schedules in reverse order %s",
  (reverse) =>
    withProjection(async (db, spaceId) => {
      const { bill, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
      await dueInOctober("11");
      await dueInOctober("19");
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: "2026-09-15",
        expectedMinor: 50_000,
        status: "skipped",
      });
      const schedules = ["2026-09-11", "2026-09-19"].map((dueDate) => ({ ...schedule, dueDate }));
      const result = await recurringProjection(
        db,
        spaceId,
        lateSeptember,
        reverse ? schedules.reverse() : schedules,
      );
      expect(result.committed).toEqual(committedPayment);
      expect(result.rows).toMatchObject([
        { dueDate: "2026-09-15", status: "skipped" },
        { dueDate: "2026-09-19", committedMinor: 50_000 },
      ]);
    }),
);

async function smallerPeer(
  db: Db,
  spaceId: string,
  loans: Awaited<ReturnType<typeof monthlyLoans>>,
  mode: "auto" | "suggest",
) {
  const active = uuid();
  const peer = uuid();
  await loans.series(active, "10");
  await loans.series(peer, "10", undefined, 15_000);
  if (mode === "suggest") {
    await setRecurringDetection(db, spaceId, mode);
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.id, active));
  } else {
    await db.update(recurringSeries).set({ status: "muted" }).where(eq(recurringSeries.id, peer));
  }
  return active;
}

test.each([
  { scenario: "a shifted skip", date: "2026-09-12" },
  { scenario: "an October skip", date: "2026-10-10" },
  { scenario: "a suggestion", date: "2026-09-10" },
  { scenario: "a card skip", date: "2026-09-10" },
  { scenario: "a payment", date: "2026-09-12" },
])(
  "[control:B20-OTHER-CYCLES-DB] the active loan keeps both months beside $scenario on the smaller loan",
  ({ scenario, date }) =>
    withProjection(async (db, spaceId) => {
      const loans = await monthlyLoans(db, spaceId);
      const active = await smallerPeer(
        db,
        spaceId,
        loans,
        scenario === "a suggestion" ? "suggest" : "auto",
      );
      const paid = scenario === "a payment";
      await db.insert(billOccurrences).values({
        ...loans.bill,
        source: scenario === "a card skip" ? "card_due" : "loan_payment",
        expectedDate: date,
        expectedMinor: 15_000,
        status: paid ? "paid" : "skipped",
        transactionId: paid ? await loans.pay(date, undefined, 15_000) : null,
      });
      const result = await recurringProjection(db, spaceId, { ...lateSeptember, to: "2026-10-31" });
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
      expect(result.rows).toMatchObject([
        { seriesId: active, dueDate: "2026-09-10", committedMinor: 50_000 },
        { seriesId: active, dueDate: octoberPayment, committedMinor: 50_000 },
      ]);
    }),
);

test("[control:B20-OTHER-SCHEDULE-DB] a muted skip applies only to the smaller loan schedule", () =>
  withProjection(async (db, spaceId) => {
    const loans = await monthlyLoans(db, spaceId);
    const active = await smallerPeer(db, spaceId, loans, "auto");
    await db
      .update(recurringSeries)
      .set({ nextExpected: octoberPayment })
      .where(eq(recurringSeries.id, active));
    await db.insert(billOccurrences).values({
      ...loans.bill,
      expectedDate: "2026-09-10",
      expectedMinor: 15_000,
      status: "skipped",
    });
    const schedule = { ...loans.schedule, dueDate: "2026-09-11" };
    const result = await recurringProjection(db, spaceId, lateSeptember, [schedule]);
    expect(result.committed).toEqual(committedPayment);
    expect(result.rows).toMatchObject([{ dueDate: schedule.dueDate, committedMinor: 50_000 }]);
    const both = await recurringProjection(db, spaceId, lateSeptember, [
      schedule,
      { ...schedule, dueDate: "2026-09-10", amountMinor: 15_000n },
    ]);
    expect(both.committed).toEqual(committedPayment);
    expect(both.rows).toMatchObject([
      { dueDate: "2026-09-10", status: "skipped" },
      { dueDate: schedule.dueDate, committedMinor: 50_000 },
    ]);
  }));

test("[control:B20-OTHER-OPEN-DB] an overdue bill on a muted loan stays visible beside the active loan", () =>
  withProjection(async (db, spaceId) => {
    const loans = await monthlyLoans(db, spaceId);
    const active = await smallerPeer(db, spaceId, loans, "auto");
    await db.insert(billOccurrences).values({
      ...loans.bill,
      expectedDate: "2026-09-12",
      expectedMinor: 15_000,
      status: "overdue",
    });
    const result = await recurringProjection(db, spaceId, lateSeptember);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 65_000 }]);
    expect(result.rows).toMatchObject([
      { seriesId: active, dueDate: "2026-09-10", committedMinor: 50_000 },
      { dueDate: "2026-09-12", committedMinor: 15_000 },
    ]);
  }));

test.each(["with", "without"])(
  "[control:B20-OTHER-REMINDER-DB] September stays overdue %s a reminder when a muted loan skips that date",
  (notice) =>
    withProjection(async (db, spaceId, userId) => {
      const { active, series, septemberBill, october, pay } = await loanWithOctoberPayment(
        db,
        spaceId,
      );
      await series(uuid(), "10", undefined, 15_000);
      await db
        .update(recurringSeries)
        .set({ status: "muted" })
        .where(eq(recurringSeries.spaceId, spaceId));
      await db
        .insert(billOccurrences)
        .values({ ...septemberBill, expectedMinor: 15_000, status: "skipped" });
      await rollBackOctober(db, spaceId, userId, "loan", october, afterOctober.asOf);
      await db
        .update(recurringSeries)
        .set({ status: "mature" })
        .where(eq(recurringSeries.id, active.id));
      if (notice === "with") {
        expect(await reminderEvents(db, spaceId, "2026-09-07")).toMatchObject([
          {
            event: "bill.due_soon",
            payload: { dueDate: "2026-09-10", expected: { currency: "EUR", amountMinor: 50_000 } },
          },
        ]);
      }
      const transactionId = await pay(octoberPayment);
      await detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
      const result = await recurringProjection(db, spaceId, {
        ...september,
        asOf: afterOctober.asOf,
        to: "2026-10-31",
      });
      expect(result.committed).toEqual(committedPayment);
      expect(result.rows).toMatchObject([
        { seriesId: active.id, dueDate: "2026-09-10", status: "overdue", committedMinor: 50_000 },
        { dueDate: octoberPayment, transactionId, status: "paid" },
      ]);
      expect(
        await db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.seriesId, active.id))
          .orderBy(billOccurrences.expectedDate),
      ).toMatchObject([
        {
          expectedDate: "2026-09-10",
          expectedMinor: 50_000,
          transactionId: null,
          status: notice === "with" ? "expected" : "overdue",
        },
        { expectedDate: octoberPayment, transactionId },
      ]);
    }),
);

test.each(["auto", "suggest"] as const)(
  "[control:B20-RELINK-SKIP-DB] removing October in %s mode leaves the smaller muted loan its skip",
  (mode) =>
    withProjection(async (db, spaceId, userId) => {
      const { active, series, bill, october } = await loanWithOctoberPayment(db, spaceId);
      if (mode === "suggest") {
        await setRecurringDetection(db, spaceId, mode);
        const confirmed = uuid();
        await series(confirmed, "25", undefined, 25_000);
        await db
          .update(recurringSeries)
          .set({ userConfirmed: true })
          .where(eq(recurringSeries.id, confirmed));
      }
      const peer = uuid();
      const day = mode === "auto" ? "10" : "12";
      await series(peer, day, undefined, 15_000);
      await db.update(recurringSeries).set({ status: "muted" }).where(eq(recurringSeries.id, peer));
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: "2026-09-" + day,
        expectedMinor: 15_000,
        status: "skipped",
      });
      await rollBackOctober(db, spaceId, userId, "loan", october, afterOctober.asOf);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, active.id)),
      ).toMatchObject([{ lastSeen: "2026-08-10", nextExpected: "2026-09-10" }]);
    }),
);

test("[control:B20-RELINK-RESTORE-DB] restoring a confirmed loan payment leaves the suggested loan overdue", () =>
  withProjection(async (db, spaceId) => {
    await setRecurringDetection(db, spaceId, "suggest");
    const { series, bill } = await monthlyLoans(db, spaceId);
    const confirmed = uuid();
    const transactionId = await series(confirmed, "10", "10");
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.id, confirmed));
    await series(uuid(), "12", undefined, 15_000);
    const id = uuid();
    await db.insert(billOccurrences).values({
      ...bill,
      id,
      expectedDate: "2026-09-12",
      expectedMinor: 15_000,
      status: "overdue",
    });
    await withPinnedDay(lateSeptember.asOf, async () => {
      const restore = await undoLoans(db, spaceId, [transactionId]);
      await restore();
    });
    expect(await db.select().from(billOccurrences).where(eq(billOccurrences.id, id))).toMatchObject(
      [{ seriesId: null, status: "overdue", transactionId: null }],
    );
    expect(
      await db.select().from(recurringSeries).where(eq(recurringSeries.id, confirmed)),
    ).toMatchObject([{ lastSeen: "2026-09-10", nextExpected: octoberPayment }]);
  }));

async function sameDayLoanMerge(db: Db, spaceId: string, userId: string, scenario: string) {
  const { series, pay, bill } = await monthlyLoans(
    db,
    spaceId,
    scenario === "no July member" ? ["05", "06", "08"] : undefined,
  );
  const id = uuid();
  const loserId = await series(id, "10");
  const history = () => db.select().from(recurringSeries).where(eq(recurringSeries.id, id));
  const lastSeen = "2026-08-10";
  const septemberDue = "2026-09-10";
  const [before] = await history();
  if (!before) throw new Error("Missing loan");
  expect(before).toMatchObject({ lastSeen, nextExpected: septemberDue });
  const canonicalId = await pay(lastSeen);
  const july = {
    ...bill,
    id: uuid(),
    expectedDate: "2026-07-10",
    expectedMinor: 50_000,
    status: "late",
    transactionId: canonicalId,
  } satisfies typeof billOccurrences.$inferInsert;
  const linked = scenario === "series";
  await db
    .insert(billOccurrences)
    .values(linked ? { ...july, source: "series", seriesId: id } : july);
  const skipped = scenario === "August skipped";
  if (skipped)
    await db.insert(billOccurrences).values({
      ...bill,
      expectedDate: lastSeen,
      expectedMinor: 50_000,
      status: "skipped",
    });
  await unlinkPayment(db, spaceId, userId, loserId);
  await db
    .update(transactions)
    .set({ mergedIntoId: canonicalId })
    .where(eq(transactions.id, loserId));
  const asOf = "2026-09-01";
  await withPinnedDay(asOf, () =>
    deliverHistory(db, spaceId, "duplicate.merged", { loserId, canonicalId }),
  );
  expect(await history()).toMatchObject([
    {
      lastSeen,
      nextExpected: skipped ? septemberDue : lastSeen,
      memberTransactionIds: [...before.memberTransactionIds.slice(0, 2), canonicalId],
    },
  ]);
  expect(
    await db.select().from(billOccurrences).where(eq(billOccurrences.id, july.id)),
  ).toMatchObject([
    {
      seriesId: linked ? id : null,
      expectedDate: july.expectedDate,
      transactionId: canonicalId,
      status: "late",
    },
  ]);
  const august = await recurringProjection(db, spaceId, {
    from: "2026-08-01",
    to: "2026-08-31",
    asOf,
  });
  expect(august.committed).toEqual(skipped ? [] : committedPayment);
  expect(august.rows).toMatchObject([
    skipped
      ? { dueDate: lastSeen, status: "skipped" }
      : { dueDate: lastSeen, status: "overdue", committedMinor: 50_000 },
  ]);
  return { history, before, july, canonicalId, loserId, asOf };
}

test.each(["loan_payment", "series", "August skipped"])(
  "[control:B20-SAME-DAY-LOAN-DB] a same-day merge keeps the July payment and the August decision for %s",
  (scenario) =>
    withProjection(async (db, spaceId, userId) => {
      await sameDayLoanMerge(db, spaceId, userId, scenario);
    }),
);

test.each(["loan_payment", "series", "no July member", "August skipped", "canonical move first"])(
  "[control:B20-UNMERGE-LIVE-DB] undo keeps the July payment and restores September for %s",
  (scenario) =>
    withProjection(async (db, spaceId, userId) => {
      const { history, before, july, canonicalId, loserId, asOf } = await sameDayLoanMerge(
        db,
        spaceId,
        userId,
        scenario,
      );
      await db.update(transactions).set({ mergedIntoId: null }).where(eq(transactions.id, loserId));
      if (scenario === "canonical move first") {
        await withPinnedDay(asOf, () =>
          deliverHistory(db, spaceId, "transaction.canonical_moved", {
            loserId: canonicalId,
            canonicalId: loserId,
            direction: "undo",
          }),
        );
      }
      await withPinnedDay(asOf, () =>
        deliverHistory(db, spaceId, "duplicate.unmerged", { loserId, canonicalId }),
      );
      const [stored] = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.id, july.id));
      expect({ series: await history(), july: stored }).toMatchObject({
        series: [
          {
            lastSeen: "2026-08-10",
            nextExpected: "2026-09-10",
            memberTransactionIds: before.memberTransactionIds,
          },
        ],
        july: { transactionId: canonicalId, status: "late", expectedDate: "2026-07-10" },
      });
      const restored = await recurringProjection(db, spaceId, {
        from: "2026-07-01",
        to: "2026-08-31",
        asOf,
      });
      expect(restored.committed).toEqual([]);
      expect(restored.overdue).toEqual([]);
    }),
);

test.each([
  { scenario: "overdue", day: "10", scheduleDay: null },
  { scenario: "overdue beside a stored series", day: "10", scheduleDay: null },
  { scenario: "skipped on the active date", day: "10", scheduleDay: "10" },
  { scenario: "skipped later", day: "25", scheduleDay: "25" },
  { scenario: "skipped with a shifted schedule", day: "25", scheduleDay: "24" },
])(
  "[control:B20-PEER-DATE-DB] the active loan stays due when a muted loan is $scenario",
  ({ scenario, day, scheduleDay }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const active = uuid();
      const peer = uuid();
      await series(active, "10");
      await series(peer, day, undefined, 15_000);
      await db.update(recurringSeries).set({ status: "muted" }).where(eq(recurringSeries.id, peer));
      const expectedDate = "2026-09-" + day;
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate,
        expectedMinor: 15_000,
        status: scheduleDay ? "skipped" : "overdue",
      });
      if (scenario === "overdue beside a stored series") {
        await db.insert(billOccurrences).values({
          ...bill,
          ...seriesBillTarget(bill, true),
          source: "series",
          seriesId: active,
          expectedDate,
          expectedMinor: 50_000,
          status: "expected",
        });
      }
      const result = await recurringProjection(
        db,
        spaceId,
        lateSeptember,
        scheduleDay
          ? [{ ...schedule, dueDate: "2026-09-" + scheduleDay, amountMinor: 15_000n }]
          : [],
      );
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: scheduleDay ? 50_000 : 65_000 },
      ]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows.find((row) => row.seriesId === active)).toMatchObject({
        dueDate: "2026-09-10",
        committedMinor: 50_000,
      });
      expect(result.rows.find((row) => row.seriesId === null)).toMatchObject({
        dueDate: expectedDate,
        amountMinor: 15_000,
        status: scheduleDay ? "skipped" : "overdue",
        payingAccountId: scheduleDay ? schedule.payingAccountId : null,
      });
    }),
);

test.each(["projected", "stored", "scheduled"])(
  "[control:B20-SHARED-DATE-DB] two active loans keep both amounts on one date when %s",
  (state) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const first = uuid();
      const second = uuid();
      await series(first, "10");
      await series(second, "10", undefined, 15_000);
      const expectedDate = "2026-09-10";
      if (state !== "projected") {
        await db.insert(billOccurrences).values([
          {
            ...bill,
            expectedDate,
            expectedMinor: 50_000,
            status: "expected",
            ...(state === "stored" && { source: "series" as const, seriesId: first }),
          },
          {
            ...bill,
            ...seriesBillTarget(bill, true),
            source: "series",
            seriesId: second,
            expectedDate,
            expectedMinor: 15_000,
            status: "expected",
          },
        ]);
      }
      const result = await recurringProjection(
        db,
        spaceId,
        lateSeptember,
        state === "scheduled"
          ? [50_000n, 15_000n].map((amountMinor) => ({
              ...schedule,
              amountMinor,
              dueDate: expectedDate,
            }))
          : [],
      );
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 65_000 }]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows.map((row) => row.committedMinor).sort()).toEqual([15_000, 50_000]);
    }),
);

test.each([
  { occupant: "muted series", action: "remind" },
  { occupant: "muted series", action: "pay September" },
  { occupant: "muted series", action: "pay October" },
  { occupant: "active loan", action: "remind" },
  { occupant: "active loan", action: "pay October" },
  { occupant: "active loan", action: "pay October with the skip first" },
  { occupant: "USD loan", action: "remind" },
  { occupant: "USD loan", action: "pay September" },
])(
  "[control:B20-OCCUPIED-DATE-DB] $action when the $occupant holds the target date",
  ({ occupant, action }) =>
    withProjection(async (db, spaceId) => {
      const { pay, bill, series } = await monthlyLoans(db, spaceId);
      for (const month of ["06", "07", "08"]) await pay("2026-" + month + "-10");
      await detectSeries(db, spaceId, "2026-09-01", "history");
      const [active] = await db
        .select()
        .from(recurringSeries)
        .where(eq(recurringSeries.spaceId, spaceId));
      if (!active) throw new Error("Missing active loan");
      const peer = uuid();
      const muted = occupant === "muted series";
      if (occupant !== "USD loan") await series(peer, muted ? "10" : "12", undefined, 15_000);
      if (muted)
        await db
          .update(recurringSeries)
          .set({ status: "muted" })
          .where(eq(recurringSeries.id, peer));
      const expectedDate = "2026-09-10";
      const [first, second] = orderedIds(uuid(), uuid());
      const skipFirst = action === "pay October with the skip first";
      await db.insert(billOccurrences).values({
        ...bill,
        id: skipFirst ? first : second,
        ...(muted && { source: "series" as const, seriesId: peer }),
        currency: occupant === "USD loan" ? "USD" : "EUR",
        expectedDate,
        expectedMinor: 15_000,
        status: "skipped",
      });
      const stored = () =>
        db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.seriesId, active.id))
          .orderBy(billOccurrences.expectedDate);
      const septemberRow = {
        expectedDate,
        targetAccountId: null,
        cadence: null,
        expectedMinor: 50_000,
      };
      if (action === "remind") {
        expect(await reminderEvents(db, spaceId, "2026-09-07")).toMatchObject([
          {
            event: "bill.due_soon",
            payload: { dueDate: expectedDate, expected: { amountMinor: 50_000 } },
          },
        ]);
        expect(await stored()).toMatchObject([{ ...septemberRow, status: "expected" }]);
        return;
      }
      const october = action.startsWith("pay October");
      const transactionId = await pay(october ? octoberPayment : expectedDate);
      const events = await detectSeries(
        db,
        spaceId,
        october ? afterOctober.asOf : lateSeptember.asOf,
        { transactionId },
      );
      expect(events.filter((row) => row.event === "bill.paid")).toHaveLength(1);
      if (october) {
        const rows = await stored();
        expect(rows).toMatchObject([
          { ...septemberRow, status: "overdue", transactionId: null },
          { expectedDate: octoberPayment, status: "paid", transactionId },
        ]);
        if (occupant === "active loan") {
          const [overdue] = rows;
          if (!overdue) throw new Error("Missing September bill");
          await db
            .update(billOccurrences)
            .set({ id: skipFirst ? second : first })
            .where(eq(billOccurrences.id, overdue.id));
        }
        const result = await recurringProjection(db, spaceId, {
          ...september,
          asOf: afterOctober.asOf,
        });
        expect(result.committed).toEqual(committedPayment);
        if (occupant === "active loan") {
          expect(result.rows).toHaveLength(2);
          expect(result.rows.find((row) => row.seriesId === active.id)).toMatchObject({
            status: "overdue",
            committedMinor: 50_000,
          });
          expect(result.rows.find((row) => row.seriesId === null)).toMatchObject({
            status: "skipped",
            amountMinor: 15_000,
          });
        }
      } else {
        expect(await stored()).toMatchObject([{ ...septemberRow, status: "paid", transactionId }]);
      }
    }),
);

test("[control:B20-OCCUPIED-BATCH-DB] two loans due together each get a reminder and a stored date", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill } = await monthlyLoans(db, spaceId);
    const [first, second] = orderedIds(uuid(), uuid());
    await series(first, "10");
    await series(second, "10", undefined, 15_000);
    const notices = await reminderEvents(db, spaceId, "2026-09-07");
    expect(notices).toHaveLength(2);
    expect(
      await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.spaceId, spaceId))
        .orderBy(billOccurrences.seriesId),
    ).toMatchObject([
      { seriesId: first, targetAccountId: bill.targetAccountId, cadence: "monthly" },
      { seriesId: second, targetAccountId: null, cadence: null },
    ]);
  }));

test.each([
  { smaller: "14", larger: "18" },
  { smaller: "18", larger: "14" },
  { smaller: "16", larger: "16" },
])(
  "[control:B20-SINGLE-USE-DB] the September skip covers the smaller schedule on $smaller and leaves $larger due",
  ({ smaller, larger }) =>
    withProjection(async (db, spaceId) => {
      const { bill, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
      await dueInOctober("01");
      await dueInOctober("30");
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: "2026-09-16",
        expectedMinor: 15_000,
        status: "skipped",
      });
      const large = { ...schedule, dueDate: "2026-09-" + larger, amountMinor: 25_000n };
      const result = await recurringProjection(db, spaceId, lateSeptember, [
        large,
        { ...schedule, dueDate: "2026-09-" + smaller, amountMinor: 15_000n },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_000 }]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows.find((row) => row.status === "skipped")).toMatchObject({
        dueDate: "2026-09-16",
        amountMinor: 15_000,
      });
      expect(result.rows.find((row) => row.status === "overdue")).toMatchObject({
        dueDate: large.dueDate,
        committedMinor: 25_000,
      });
    }),
);

test.each(["with", "without"])(
  "[control:B20-SPECIFIC-SKIP-DB] a suggested loan keeps its matching skip %s a confirmed loan",
  (sibling) =>
    withProjection(async (db, spaceId, userId) => {
      const { active, series, bill, october } = await loanWithOctoberPayment(db, spaceId);
      await setRecurringDetection(db, spaceId, "suggest");
      if (sibling === "with") {
        const confirmed = uuid();
        await series(confirmed, "25", undefined, 25_000);
        await db
          .update(recurringSeries)
          .set({ userConfirmed: true })
          .where(eq(recurringSeries.id, confirmed));
      }
      const peer = uuid();
      await series(peer, "12", undefined, 15_000);
      await db
        .update(recurringSeries)
        .set({ status: "muted", amountAgnostic: true })
        .where(eq(recurringSeries.id, peer));
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: "2026-09-12",
        expectedMinor: 50_000,
        status: "skipped",
      });
      await rollBackOctober(db, spaceId, userId, "loan", october, afterOctober.asOf);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, active.id)),
      ).toMatchObject([
        {
          lastSeen: "2026-08-10",
          nextExpected: "2026-10-10",
          userConfirmed: false,
          amountAgnostic: false,
        },
      ]);
    }),
);

test.each(["alone", "with its schedule", "after a reminder", "after the active date"])(
  "[control:B20-MUTED-SERIES-DB] a muted series skip leaves the active loan due %s",
  (scenario) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const active = uuid();
      const peer = uuid();
      const shifted = scenario === "after the active date";
      const scheduled = scenario === "with its schedule";
      await series(active, "10");
      await series(peer, shifted ? "12" : "10", undefined, 15_000);
      await db.update(recurringSeries).set({ status: "muted" }).where(eq(recurringSeries.id, peer));
      await db.insert(billOccurrences).values({
        ...bill,
        source: "series",
        seriesId: peer,
        expectedDate: shifted ? "2026-09-12" : "2026-09-10",
        expectedMinor: 15_000,
        status: "skipped",
      });
      if (scenario === "after a reminder") {
        expect(await reminderEvents(db, spaceId, "2026-09-07")).toHaveLength(1);
        await db
          .update(billOccurrences)
          .set({ status: "skipped" })
          .where(eq(billOccurrences.seriesId, peer));
      }
      const result = await recurringProjection(
        db,
        spaceId,
        lateSeptember,
        scheduled || shifted
          ? [{ ...schedule, dueDate: "2026-09-10", amountMinor: scheduled ? 15_000n : 50_000n }]
          : [],
      );
      expect(result.committed).toEqual(committedPayment);
      expect(result.rows).toHaveLength(scheduled ? 2 : 1);
      expect(result.rows.find((row) => row.seriesId === active)).toMatchObject({
        dueDate: "2026-09-10",
        committedMinor: 50_000,
      });
      if (scheduled)
        expect(result.rows.find((row) => row.status === "skipped")).toMatchObject({
          dueDate: "2026-09-10",
          amountMinor: 15_000,
          seriesId: null,
        });
    }),
);

test.each(["equal distance", "same date with a variable amount"])(
  "[control:B20-TIED-PEERS-DB] a skip shared by muted loans at %s leaves the active loan due",
  (scenario) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule, pay } = await monthlyLoans(db, spaceId);
      const sameDay = scenario !== "equal distance";
      for (const variable of [false, true]) {
        const peer = uuid();
        await series(
          peer,
          sameDay ? "10" : variable ? "12" : "08",
          undefined,
          sameDay && variable ? 25_000 : 15_000,
        );
        await db
          .update(recurringSeries)
          .set({ status: "muted", amountAgnostic: sameDay && variable })
          .where(eq(recurringSeries.id, peer));
      }
      const active = uuid();
      await series(active, "10");
      const expectedDate = "2026-09-10";
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedDate, expectedMinor: 15_000, status: "skipped" });
      const result = await recurringProjection(db, spaceId, lateSeptember);
      const supplied = await recurringProjection(db, spaceId, lateSeptember, [
        { ...schedule, dueDate: expectedDate, amountMinor: 15_000n },
      ]);
      const notices = await reminderEvents(db, spaceId, "2026-09-07");
      const events = sameDay
        ? await detectSeries(db, spaceId, lateSeptember.asOf, {
            transactionId: await pay(expectedDate),
          })
        : [];
      expect({
        committed: result.committed,
        scheduled: supplied.committed,
        reminders: notices.length,
        paid: events.filter((row) => row.event === "bill.paid").length,
      }).toEqual({
        committed: committedPayment,
        scheduled: committedPayment,
        reminders: 1,
        paid: sameDay ? 1 : 0,
      });
      expect(supplied.rows).toHaveLength(2);
      expect(supplied.rows.find((row) => row.seriesId === active)).toMatchObject({
        committedMinor: 50_000,
      });
    }),
);

test.each(["paid", "paid_different", "late"] as const)(
  "[control:B20-PEER-AS-OF-DB] a peer bill marked %s still counts before the payment date",
  (status) =>
    withProjection(async (db, spaceId) => {
      const loans = await monthlyLoans(db, spaceId);
      await smallerPeer(db, spaceId, loans, "auto");
      const id = uuid();
      const range = { ...september, asOf: "2026-09-01" };
      await db.insert(billOccurrences).values({
        ...loans.bill,
        id,
        expectedDate: "2026-09-10",
        expectedMinor: 15_000,
        status: "expected",
      });
      const open = await recurringProjection(db, spaceId, range);
      expect(open.committed).toEqual([{ currency: "EUR", amountMinor: 65_000 }]);
      expect(open.rows).toHaveLength(2);
      const transactionId = await loans.pay("2026-09-12", undefined, 15_000);
      await db
        .update(billOccurrences)
        .set({ status, transactionId })
        .where(eq(billOccurrences.id, id));
      const earlier = await recurringProjection(db, spaceId, range);
      expect(earlier.committed).toEqual(open.committed);
      expect(open.rows.find((row) => row.occurrenceId === id)?.payingAccountId).toBeNull();
      expect(earlier.rows).toEqual(
        open.rows.map((row) =>
          row.occurrenceId === id
            ? { ...row, payingAccountId: loans.schedule.payingAccountId }
            : row,
        ),
      );
      const posted = await recurringProjection(db, spaceId, { ...range, asOf: "2026-09-12" });
      expect(posted.committed).toEqual(committedPayment);
      expect(posted.rows).toHaveLength(1);
    }),
);

test("[control:B20-LOAN-ORDER-DB] updating a same-day bill leaves balances and warnings in order", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill, schedule } = await monthlyLoans(db, spaceId);
    const [first, second] = orderedIds(uuid(), uuid());
    const range = { ...september, asOf: "2026-09-01" };
    await series(first, "10");
    await series(second, "10", undefined, 15_000);
    await db
      .update(recurringSeries)
      .set({ nextExpected: "2026-10-10" })
      .where(eq(recurringSeries.spaceId, spaceId));
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId: schedule.payingAccountId,
      date: range.asOf,
      balanceMinor: 50_000,
      currency: "EUR",
      source: "derived",
    });
    const stored = {
      ...bill,
      source: "series",
      expectedDate: "2026-09-10",
      status: "expected",
    } as const;
    await db.insert(billOccurrences).values([
      { ...stored, seriesId: first, expectedMinor: 50_000 },
      { ...stored, ...seriesBillTarget(bill, true), seriesId: second, expectedMinor: 15_000 },
    ]);
    await db.execute(sql`set local enable_indexscan = off`);
    await db.execute(sql`set local enable_bitmapscan = off`);
    const before = await recurringProjection(db, spaceId, range);
    await db
      .update(billOccurrences)
      .set({ status: "expected" })
      .where(eq(billOccurrences.seriesId, first));
    const after = await recurringProjection(db, spaceId, range);
    expect(JSON.stringify(after.rows)).toBe(JSON.stringify(before.rows));
    expect(after.rows).toMatchObject([
      { seriesId: first, projectedBalanceMinor: 0, mayNotBeCovered: false },
      { seriesId: second, projectedBalanceMinor: -15_000, mayNotBeCovered: true },
    ]);
  }));

test.each([
  { variable: true, count: 1, total: 65_000 },
  { variable: false, count: 1, total: 100_000 },
  { variable: false, count: 2, total: 100_000 },
])(
  "[control:B20-TIED-SCHEDULE-DB] two loans keep their amounts with $count schedules and a variable loan $variable",
  ({ variable, count, total }) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule } = await monthlyLoans(db, spaceId);
      const [first, second] = orderedIds(uuid(), uuid());
      await series(first, "10", undefined, total - 50_000);
      await series(second, "10");
      if (variable)
        await db
          .update(recurringSeries)
          .set({ amountAgnostic: true })
          .where(eq(recurringSeries.id, first));
      const schedules = Array.from({ length: count }, () => ({
        ...schedule,
        dueDate: "2026-09-10",
      }));
      const result = await recurringProjection(db, spaceId, lateSeptember, schedules);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: total }]);
      expect(result.rows.map((row) => row.seriesId)).toEqual([first, second]);
    }),
);

test("[control:B20-SINGLE-LOAN-SKIP-DB] an unrelated October loan leaves the second September schedule due", () =>
  withProjection(async (db, spaceId) => {
    const { bill, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
    await dueInOctober("01");
    await db.insert(billOccurrences).values({
      ...bill,
      expectedDate: "2026-09-16",
      expectedMinor: 15_000,
      status: "skipped",
    });
    const result = await recurringProjection(db, spaceId, lateSeptember, [
      { ...schedule, dueDate: "2026-09-14", amountMinor: 15_000n },
      { ...schedule, dueDate: "2026-09-18", amountMinor: 25_000n },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_000 }]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-16", status: "skipped" },
      { dueDate: "2026-09-18", committedMinor: 25_000 },
    ]);
  }));

test.each(["monthly late", "weekly late", "second merge", "prior bill", "changed amount"])(
  "[control:B20-MERGE-CYCLE-DB] the payment stays with its own cycle for %s",
  (scenario) =>
    withProjection(async (db, spaceId, userId) => {
      const weekly = scenario === "weekly late";
      const asOf = weekly ? "2026-08-14" : "2026-09-01";
      const dates = weekly ? ["2026-07-27", "2026-08-03", "2026-08-10"] : monthlyHistory;
      const { series, post, stored } = await unpaidRent(db, spaceId, "auto", dates, asOf);
      const original = series.memberTransactionIds.at(-1);
      if (!original) throw new Error("Missing August payment");
      expect(series.nextExpected).toBe(weekly ? "2026-08-17" : "2026-09-10");
      const due = "2026-08-10";
      const posted = weekly ? "2026-08-13" : scenario === "monthly late" ? "2026-08-25" : due;
      if (posted !== due) {
        await db
          .update(transactions)
          .set({ bookedDate: posted })
          .where(eq(transactions.id, original));
        await db
          .update(recurringSeries)
          .set({ lastSeen: posted })
          .where(eq(recurringSeries.id, series.id));
      }
      const { transactionId: survivor } = await post("Rent", posted, -50_000);
      const prior = scenario === "prior bill";
      const expectedDate = prior ? "2026-08-01" : due;
      const status = expectedDate < posted ? "late" : "paid";
      await db.insert(billOccurrences).values({
        spaceId,
        seriesId: series.id,
        source: "series",
        expectedDate,
        status,
        transactionId: prior ? survivor : original,
        expectedMinor: 50_000,
        currency: "EUR",
      });
      await withPinnedDay(asOf, async () => {
        const undo = await mergePayments(db, spaceId, userId, original, survivor);
        expect(await stored()).toMatchObject([{ expectedDate, status, transactionId: survivor }]);
        if (scenario === "changed amount") {
          await db
            .update(transactions)
            .set({ amountMinor: -60_000 })
            .where(eq(transactions.id, survivor));
          await recheckHistory(db, spaceId, survivor);
          expect(await stored()).toMatchObject([
            { expectedDate, transactionId: survivor, status: "paid_different" },
          ]);
          return;
        }
        if (scenario === "second merge") {
          const { transactionId: next } = await post("Rent", posted, -50_000);
          const undoSecond = await mergePayments(db, spaceId, userId, survivor, next);
          expect(await stored()).toMatchObject([{ expectedDate, status, transactionId: next }]);
          await undoSecond();
          expect(await stored()).toMatchObject([{ expectedDate, status, transactionId: survivor }]);
          return;
        }
        await undo();
        const restored = await stored();
        if (!prior) {
          await db
            .update(transactions)
            .set({ removedAt: asOf })
            .where(eq(transactions.id, survivor));
          await deliverHistory(db, spaceId, "transaction.updated", {
            transactionId: survivor,
            diff: [{ field: "removed_at" }],
          });
        }
        const settled = [{ expectedDate, status, transactionId: prior ? survivor : original }];
        expect({ restored, current: await stored() }).toMatchObject({
          restored: settled,
          current: settled,
        });
      });
    }),
);

test.each([
  { confirmed: false, expectedMinor: 50_000, nextExpected: "2026-10-10" },
  { confirmed: true, expectedMinor: 50_000, nextExpected: "2026-10-10" },
  { confirmed: false, expectedMinor: 15_000, nextExpected: "2026-09-10" },
  { confirmed: true, expectedMinor: 15_000, nextExpected: "2026-09-10" },
])(
  "[control:B20-ACTIVE-SUGGESTION-DB] a skip of $expectedMinor keeps its owner with another confirmed loan $confirmed",
  ({ confirmed, expectedMinor, nextExpected }) =>
    withProjection(async (db, spaceId, userId) => {
      const { active, series, bill, october } = await loanWithOctoberPayment(db, spaceId);
      await setRecurringDetection(db, spaceId, "suggest");
      const peer = uuid();
      await series(peer, "12", undefined, 15_000);
      await db
        .update(recurringSeries)
        .set({ amountAgnostic: true })
        .where(eq(recurringSeries.id, peer));
      if (confirmed) {
        const other = uuid();
        await series(other, "25", undefined, 25_000);
        await db
          .update(recurringSeries)
          .set({ userConfirmed: true })
          .where(eq(recurringSeries.id, other));
      }
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: "2026-09-12",
        expectedMinor,
        status: "skipped",
      });
      await rollBackOctober(db, spaceId, userId, "loan", october, afterOctober.asOf);
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.id, active.id)),
      ).toMatchObject([
        { lastSeen: "2026-08-10", nextExpected, userConfirmed: false, amountAgnostic: false },
      ]);
    }),
);

test.each([
  { owner: "midpoint", status: "skipped" },
  { owner: "midpoint", status: "paid" },
  { owner: "midpoint", status: "expected" },
  { owner: "member", status: "late" },
  { owner: "series", status: "skipped" },
  { owner: "series", status: "paid" },
  { owner: "two schedules", status: "skipped" },
] as const)(
  "[control:B20-PEER-PAIR-DB] the $status bill for $owner matches one schedule across tied loans",
  ({ owner, status }) =>
    withProjection(async (db, spaceId) => {
      const { series, pay, bill, schedule } = await monthlyLoans(db, spaceId);
      const sameDay = owner === "member" || owner === "series";
      const first = uuid();
      const second = uuid();
      await series(uuid(), "10");
      const member = await series(
        first,
        sameDay ? "10" : "08",
        owner === "member" ? "12" : undefined,
        15_000,
      );
      await series(second, sameDay ? "10" : "12", undefined, sameDay ? 25_000 : 15_000);
      await db
        .update(recurringSeries)
        .set({ status: "muted" })
        .where(eq(recurringSeries.id, first));
      await db
        .update(recurringSeries)
        .set({ status: "muted", amountAgnostic: sameDay })
        .where(eq(recurringSeries.id, second));
      const expectedDate = "2026-09-10";
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        ...(owner === "series" && { source: "series" as const, seriesId: first }),
        expectedDate,
        expectedMinor: 15_000,
        status,
        transactionId:
          status === "late"
            ? member
            : status === "paid"
              ? await pay(expectedDate, undefined, 15_000)
              : null,
      });
      const supplied = {
        ...schedule,
        amountMinor: 15_000n,
        dueDate: sameDay ? expectedDate : "2026-09-08",
      };
      const both = owner === "two schedules";
      const schedules = both ? [supplied, { ...supplied, dueDate: "2026-09-12" }] : [supplied];
      const read = (asOf: string) =>
        recurringProjection(db, spaceId, { ...september, asOf }, schedules);
      const result = await read("2026-09-12");
      const withPeer = [{ currency: "EUR", amountMinor: 65_000 }];
      expect(result.committed).toEqual(status === "expected" || both ? withPeer : committedPayment);
      expect(result.rows).toHaveLength(both ? 3 : 2);
      expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
        dueDate: expectedDate,
        status: status === "expected" ? "overdue" : status,
      });
      if (both) {
        expect(result.rows.map((row) => row.dueDate)).toEqual([
          expectedDate,
          expectedDate,
          "2026-09-12",
        ]);
        schedules.reverse();
        expect(await read("2026-09-12")).toEqual(result);
      }
      if (status === "late") {
        const earlier = await read("2026-09-01");
        expect(earlier.committed).toEqual(withPeer);
        expect(earlier.rows).toHaveLength(2);
      }
    }),
);

test("[control:B20-PEER-COPIES-DB] a repeated schedule selects only the closest skip from a muted loan", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill, schedule } = await monthlyLoans(db, spaceId);
    await series(uuid(), "10");
    const peer = uuid();
    await series(peer, "12");
    await db.update(recurringSeries).set({ status: "muted" }).where(eq(recurringSeries.id, peer));
    const first = { ...schedule, amountMinor: 15_000n, dueDate: "2026-09-12" };
    const next = { ...first, dueDate: "2026-09-16" };
    for (const { dueDate } of [first, next])
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: dueDate,
        expectedMinor: 15_000,
        status: "skipped",
      });
    const read = (schedules: ScheduleRow[]) =>
      recurringProjection(db, spaceId, september, schedules);
    const original = await read([first]);
    expect(original.rows.map((row) => row.dueDate)).toEqual(["2026-09-10", first.dueDate]);
    expect(await read([first, { ...first }])).toEqual(original);
    const both = await read([first, next]);
    expect(both.rows.map((row) => row.dueDate)).toEqual([
      "2026-09-10",
      first.dueDate,
      next.dueDate,
    ]);
    expect(await read([next, first, { ...next }, { ...first }])).toEqual(both);
  }));

function paidPeerReminder(status: "muted" | "tombstoned") {
  return withProjection(async (db, spaceId) => {
    const { series, pay, schedule } = await monthlyLoans(db, spaceId);
    const [active, peer] = orderedIds(uuid(), uuid());
    await series(active, "10", undefined, 15_000);
    await series(peer, "10");
    expect(await reminderEvents(db, spaceId, "2026-09-07")).toHaveLength(2);
    const stored = () =>
      db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.spaceId, spaceId))
        .orderBy(billOccurrences.seriesId);
    expect(await stored()).toMatchObject([
      { seriesId: active, targetAccountId: schedule.targetAccountId },
      { seriesId: peer, targetAccountId: null, cadence: null },
    ]);
    const dueDate = "2026-09-10";
    const transactionId = await pay(dueDate);
    const range = { ...september, asOf: "2026-09-12" };
    await detectSeries(db, spaceId, range.asOf, { transactionId });
    expect(await stored()).toMatchObject([
      { seriesId: active, transactionId: null },
      { seriesId: peer, targetAccountId: null, transactionId, status: "paid" },
    ]);
    await db.update(recurringSeries).set({ status }).where(eq(recurringSeries.id, peer));
    const due = { ...schedule, dueDate };
    const read = (schedules: ScheduleRow[]) => recurringProjection(db, spaceId, range, schedules);
    const result = await read([due]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000 }]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.find((row) => row.seriesId === active)).toMatchObject({
      status: "overdue",
      committedMinor: 15_000,
    });
    expect(result.rows.find((row) => row.transactionId === transactionId)).toMatchObject({
      targetAccountId: schedule.targetAccountId,
      cadence: "monthly",
      status: "paid",
    });
    expect(await read([due, { ...due }])).toEqual(result);
    expect(await read([due, { ...due }, { ...due }])).toEqual(result);
    const activeDue = { ...due, amountMinor: 15_000n };
    expect(await read([due, activeDue, { ...due }])).toEqual(result);
    expect(await read([activeDue, due, { ...due }])).toEqual(result);
  });
}

test("[control:B20-DETACHED-PEER-PAYMENT-DB] muting a loan keeps its paid reminder with its schedule", () =>
  paidPeerReminder("muted"));

test("[control:B20-TOMBSTONED-SIBLING-DB] a paid reminder stays with its schedule beside an active loan", () =>
  paidPeerReminder("tombstoned"));

function singlePeerDecision(state: "muted" | "tombstoned", status: "paid" | "skipped") {
  return withProjection(async (db, spaceId) => {
    const { series, bill, schedule, pay } = await monthlyLoans(db, spaceId);
    const peer = uuid();
    await series(peer, "10", undefined, 15_000);
    await db.update(recurringSeries).set({ status: state }).where(eq(recurringSeries.id, peer));
    const expectedDate = "2026-09-10";
    const id = uuid();
    await db.insert(billOccurrences).values({
      ...bill,
      ...seriesBillTarget(bill, true),
      id,
      source: "series",
      seriesId: peer,
      expectedDate,
      expectedMinor: 15_000,
      transactionId: status === "paid" ? await pay(expectedDate, undefined, 15_000) : null,
      status,
    });
    const supplied = { ...schedule, amountMinor: 15_000n, dueDate: expectedDate };
    const result = await recurringProjection(db, spaceId, lateSeptember, [supplied]);
    expect(result.committed).toEqual([]);
    expect(result.rows).toMatchObject([
      { occurrenceId: id, status, targetAccountId: bill.targetAccountId, cadence: bill.cadence },
    ]);
    expect((await recurringProjection(db, spaceId, lateSeptember)).rows).toEqual([]);
  });
}

test.each(["paid", "skipped"] as const)(
  "[control:B20-DETACHED-PEER-SOLO-DB] the only muted loan keeps its %s bill with the supplied schedule",
  (status) => singlePeerDecision("muted", status),
);

test.each(["paid", "skipped"] as const)(
  "[control:B20-TOMBSTONED-SOLO-DB] the only tombstoned loan keeps its %s bill with the supplied schedule",
  (status) => singlePeerDecision("tombstoned", status),
);

test.each([
  { state: "open", amountMinor: 65_000 },
  { state: "paid", amountMinor: 15_000 },
  { state: "next month", amountMinor: 50_000 },
  { state: "shifted", amountMinor: 65_000 },
])(
  "[control:B20-INDEPENDENT-SLOT-DB] a third loan's skip leaves the series schedule separate when $state",
  ({ state, amountMinor }) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, pay, schedule } = await monthlyLoans(db, spaceId);
      const first = uuid();
      await series(first, "10");
      await series(uuid(), "10", undefined, 15_000);
      const next = state === "next month";
      if (next)
        await db
          .update(recurringSeries)
          .set({ nextExpected: "2026-10-10" })
          .where(eq(recurringSeries.spaceId, spaceId));
      const expectedDate = "2026-09-10";
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedDate, status: "skipped", expectedMinor: 25_000 });
      if (state === "paid")
        await db.insert(billOccurrences).values({
          ...bill,
          ...seriesBillTarget(bill, true),
          source: "series",
          seriesId: first,
          expectedDate,
          status: "paid",
          expectedMinor: 50_000,
          transactionId: await pay(expectedDate),
        });
      const schedules: ScheduleRow[] = [{ ...schedule, dueDate: expectedDate }];
      if (!next)
        schedules.push({
          ...schedule,
          dueDate: state === "shifted" ? "2026-09-09" : expectedDate,
          amountMinor: 25_000n,
        });
      const result = await recurringProjection(db, spaceId, september, schedules);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor }]);
      expect(result.rows).toHaveLength(next ? 2 : 3);
      expect(result.rows.find((row) => row.status === "skipped")).toMatchObject({
        dueDate: expectedDate,
        amountMinor: 25_000,
      });
    }),
);

test.each(["2026-09-10", "2026-09-09"])(
  "[control:B20-INDEPENDENT-SLOT-OVERDUE-DB] the loan due on the 25th keeps its overdue schedule on %s",
  (dueDate) =>
    withProjection(async (db, spaceId) => {
      const { series, bill, schedule } = await monthlyLoans(db, spaceId);
      const active = uuid();
      await series(active, "25", undefined, 50_000);
      const stored = { ...bill, expectedDate: "2026-09-10" };
      await db.insert(billOccurrences).values([
        {
          ...stored,
          ...seriesBillTarget(bill, true),
          source: "series",
          seriesId: active,
          expectedMinor: 50_000,
          status: "overdue",
        },
        { ...stored, expectedMinor: 15_000, status: "skipped" },
      ]);
      const result = await recurringProjection(db, spaceId, september, [
        { ...schedule, dueDate },
        { ...schedule, dueDate: stored.expectedDate, amountMinor: 15_000n },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
      expect(result.rows).toMatchObject([
        { seriesId: active, status: "overdue" },
        { seriesId: null, status: "skipped" },
        { seriesId: active, dueDate: "2026-09-25" },
      ]);
    }),
);

test.each([false, true])(
  "[control:B20-SCOPED-PAYER-DB] each payer keeps its balance on a shared loan date with a variable amount %s",
  (variable) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule, bill } = await monthlyLoans(db, spaceId);
      const active = uuid();
      await series(active, "10");
      const other = uuid();
      await db.insert(accounts).values({
        id: other,
        spaceId,
        kind: "checking",
        name: "Checking 2",
        classification: "asset",
        currency: "EUR",
        historyCompleteFrom: "2025-01-01",
      });
      const [low, high] = orderedIds(schedule.payingAccountId, other);
      const primary = variable ? low : high;
      const secondary = variable ? high : low;
      await db
        .update(recurringSeries)
        .set({ primaryAccountId: primary, nextExpected: "2026-10-10", amountAgnostic: variable })
        .where(eq(recurringSeries.id, active));
      const balance = {
        spaceId,
        date: september.asOf,
        currency: "EUR",
        source: "derived",
      } as const;
      await db.insert(accountBalancesDaily).values([
        { ...balance, accountId: primary, balanceMinor: 100_000 },
        { ...balance, accountId: secondary, balanceMinor: 10_000 },
      ]);
      const id = uuid();
      const stored = { ...bill, expectedDate: "2026-09-10" };
      await db.insert(billOccurrences).values([
        {
          ...stored,
          ...seriesBillTarget(bill, true),
          seriesId: active,
          source: "series",
          status: "overdue",
          expectedMinor: 50_000,
        },
        { ...stored, id, status: "expected", expectedMinor: variable ? 15_000 : 50_000 },
      ]);
      const due = { ...schedule, dueDate: stored.expectedDate };
      const first = {
        ...due,
        payingAccountId: primary,
        name: variable ? "Variable loan 1" : "Loan 1",
        amountMinor: variable ? 12_000n : 50_000n,
      };
      const second = {
        ...due,
        payingAccountId: secondary,
        name: variable ? "Other loan 2" : "Loan 2",
        amountMinor: variable ? 15_000n : 50_000n,
      };
      const result = await recurringProjection(db, spaceId, september, [first, second]);
      expect(await recurringProjection(db, spaceId, september, [second, first])).toEqual(result);
      expect(result.coverage).toEqual({ state: "ready", reasons: [] });
      expect(result.rows).toMatchObject([
        {
          seriesId: active,
          payingAccountId: primary,
          projectedBalanceMinor: 50_000,
          mayNotBeCovered: false,
        },
        {
          occurrenceId: id,
          payingAccountId: secondary,
          name: second.name,
          projectedBalanceMinor: variable ? -5_000 : -40_000,
          mayNotBeCovered: true,
        },
      ]);
    }),
);

test("[control:B20-TIED-SKIP-DB] two equal loans each debit their payer once beside a third loan's skip", () =>
  withProjection(async (db, spaceId) => {
    const { series, bill, schedule } = await monthlyLoans(db, spaceId);
    const first = uuid();
    const second = uuid();
    await series(first, "10");
    await series(second, "10");
    const other = uuid();
    const third = uuid();
    await db.insert(accounts).values(
      [other, third].map((id) => ({
        id,
        spaceId,
        kind: "checking" as const,
        name: id,
        classification: "asset" as const,
        currency: "EUR",
        historyCompleteFrom: "2025-01-01",
      })),
    );
    await db
      .update(recurringSeries)
      .set({ primaryAccountId: other })
      .where(eq(recurringSeries.id, second));
    const dueDate = "2026-09-10";
    await db
      .insert(billOccurrences)
      .values({ ...bill, expectedDate: dueDate, expectedMinor: 25_000, status: "skipped" });
    const schedules = [
      { ...schedule, dueDate },
      { ...schedule, dueDate, payingAccountId: other },
      { ...schedule, dueDate, amountMinor: 25_000n, payingAccountId: third },
    ];
    const result = await recurringProjection(db, spaceId, september, schedules);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows.find((row) => row.seriesId === first)?.payingAccountId).toBe(
      schedule.payingAccountId,
    );
    expect(result.rows.find((row) => row.seriesId === second)?.payingAccountId).toBe(other);
    expect(result.rows.find((row) => row.status === "skipped")?.amountMinor).toBe(25_000);
    expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(result);
  }));

test("[control:B20-OTHER-AMOUNT-DB] an unrelated skip leaves both loan debits and the first reminder", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule, bill } = await monthlyLoans(db, spaceId);
    await series(uuid(), "10");
    await series(uuid(), "15");
    const dueDate = "2026-09-10";
    await db
      .insert(billOccurrences)
      .values({ ...bill, expectedDate: dueDate, expectedMinor: 25_000, status: "skipped" });
    const result = await recurringProjection(db, spaceId, september, [
      { ...schedule, dueDate },
      { ...schedule, dueDate: "2026-09-15", amountMinor: 15_000n },
      { ...schedule, dueDate, amountMinor: 25_000n },
    ]);
    const reminders = await reminderEvents(db, spaceId, "2026-09-07");
    expect({
      committed: result.committed,
      rows: result.rows.length,
      reminders: reminders.length,
    }).toEqual({
      committed: [{ currency: "EUR", amountMinor: 65_000 }],
      rows: 3,
      reminders: 1,
    });
  }));

test.each([
  { primary: "11", other: "09", variable: false },
  { primary: "09", other: "10", variable: false },
  { primary: "11", other: "09", variable: true },
])(
  "[control:B20-SHIFTED-PAYER-DB] each payer covers one bill with shifts $primary and $other and a variable amount $variable",
  ({ primary, other, variable }) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule, bill } = await monthlyLoans(db, spaceId);
      const active = uuid();
      await series(active, "10");
      await db
        .update(recurringSeries)
        .set({ nextExpected: "2026-10-10", amountAgnostic: variable })
        .where(eq(recurringSeries.id, active));
      const secondary = uuid();
      await db.insert(accounts).values({
        id: secondary,
        spaceId,
        kind: "checking",
        name: "Checking 2",
        classification: "asset",
        currency: "EUR",
        historyCompleteFrom: "2025-01-01",
      });
      const otherAmount = variable ? 15_000 : 50_000;
      const balance = {
        spaceId,
        date: september.asOf,
        currency: "EUR",
        source: "derived",
      } as const;
      await db.insert(accountBalancesDaily).values([
        { ...balance, accountId: schedule.payingAccountId, balanceMinor: 50_000 },
        { ...balance, accountId: secondary, balanceMinor: otherAmount },
      ]);
      const stored = { ...bill, expectedDate: "2026-09-10" };
      const id = uuid();
      await db.insert(billOccurrences).values([
        {
          ...stored,
          ...seriesBillTarget(bill, true),
          seriesId: active,
          source: "series",
          status: "overdue",
          expectedMinor: 50_000,
        },
        { ...stored, id, status: "expected", expectedMinor: otherAmount },
      ]);
      const due = { ...schedule, amountMinor: variable ? 12_000n : 50_000n };
      const schedules = [
        { ...due, dueDate: "2026-09-" + primary },
        { ...due, dueDate: "2026-09-" + other, payingAccountId: secondary },
      ];
      const result = await recurringProjection(db, spaceId, september, schedules);
      const covered = { projectedBalanceMinor: 0, mayNotBeCovered: false };
      expect(result.rows).toMatchObject([
        { ...covered, seriesId: active, payingAccountId: schedule.payingAccountId },
        { ...covered, occurrenceId: id, payingAccountId: secondary },
      ]);
      expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
        result,
      );
    }),
);

test.each([
  { solo: true, amountMinor: 15_000n },
  { solo: false, amountMinor: 15_000n },
  { solo: true, amountMinor: 15_100n },
])(
  "[control:B20-PEER-AMOUNT-DB] the shifted schedule for $amountMinor keeps the matching bill with one muted loan $solo",
  ({ solo, amountMinor }) =>
    withProjection(async (db, spaceId) => {
      const { series, pay, bill, schedule } = await monthlyLoans(db, spaceId);
      const peer = uuid();
      await series(peer, "10", undefined, 15_000);
      await db
        .update(recurringSeries)
        .set({ status: "muted", membershipTolerancePct: 2 })
        .where(eq(recurringSeries.id, peer));
      if (!solo) {
        await series(uuid(), "10");
        const variable = uuid();
        await series(variable, "10", undefined, 25_000);
        await db
          .update(recurringSeries)
          .set({ status: "muted", amountAgnostic: true })
          .where(eq(recurringSeries.id, variable));
      }
      const expectedDate = "2026-09-10";
      const id = uuid();
      const stored = { ...bill, id, expectedDate, expectedMinor: 15_000 };
      if (solo) {
        await db.insert(billOccurrences).values({
          ...stored,
          ...seriesBillTarget(bill, true),
          source: "series",
          seriesId: peer,
          status: "paid",
          transactionId: await pay(expectedDate, undefined, 15_000),
        });
      } else {
        await db.insert(billOccurrences).values({ ...stored, status: "skipped" });
      }
      const schedules = [
        { ...schedule, dueDate: "2026-09-09", amountMinor },
        { ...schedule, dueDate: expectedDate, amountMinor: 25_000n },
      ];
      const result = await recurringProjection(db, spaceId, september, schedules);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: solo ? 25_000 : 75_000 }]);
      expect(result.rows.find((row) => row.occurrenceId === id)?.status).toBe(
        solo ? "paid" : "skipped",
      );
      expect(result.rows.find((row) => row.amountMinor === 25_000)?.committedMinor).toBe(25_000);
      expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
        result,
      );
    }),
);

test.each([
  { dayWindow: 5, dueDate: "2026-10-05", expectedDate: "2026-09-30", detached: true },
  { dayWindow: 7, dueDate: "2026-09-30", expectedDate: "2026-10-07", detached: false },
])(
  "[control:B20-PEER-CUTOFF-DB] a muted weekly loan keeps its $dayWindow day window across September",
  ({ dayWindow, dueDate, expectedDate, detached }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, pay } = await loan(db, spaceId);
      for (const date of ["2026-09-09", "2026-09-16", "2026-09-23"]) await pay(date);
      const [peer] = await loanSeriesWithBalance(
        db,
        spaceId,
        schedule.payingAccountId,
        september.to,
        50_000,
      );
      if (!peer || peer.cadence !== "weekly") throw new Error("Missing weekly loan");
      await db
        .update(recurringSeries)
        .set({
          status: "muted",
          matchRule: sql`jsonb_set(${recurringSeries.matchRule}, '{day_window}', to_jsonb(${dayWindow}::int))`,
        })
        .where(eq(recurringSeries.id, peer.id));
      const id = uuid();
      const target = { targetAccountId: schedule.targetAccountId, cadence: peer.cadence };
      await db.insert(billOccurrences).values({
        ...seriesBillTarget(target, detached),
        spaceId,
        id,
        expectedDate,
        expectedMinor: 50_000,
        currency: "EUR",
        source: detached ? "series" : "loan_payment",
        seriesId: detached ? peer.id : null,
        status: "paid",
        transactionId: await pay(expectedDate),
      });
      const supplied: ScheduleRow[] = [{ ...schedule, cadence: peer.cadence, dueDate }];
      const before = await recurringProjection(
        db,
        spaceId,
        { ...september, asOf: september.to },
        supplied,
      );
      const paid = { occurrenceId: id, dueDate: expectedDate, status: "paid" };
      expect(before.committed).toEqual([]);
      expect(before.rows).toMatchObject(detached ? [paid] : []);
      if (!detached) {
        const october = { from: "2026-10-01", to: "2026-10-31", asOf: expectedDate };
        const after = await recurringProjection(db, spaceId, october, supplied);
        expect(after.committed).toEqual([]);
        expect(after.rows).toMatchObject([paid]);
        expect((await recurringProjection(db, spaceId, october)).rows).toMatchObject([paid]);
      }
    }),
);

async function emptyPayer(db: Db, spaceId: string) {
  const accountId = uuid();
  await db.insert(accounts).values({
    id: accountId,
    spaceId,
    name: accountId,
    kind: "checking",
    classification: "asset",
    currency: "EUR",
    historyCompleteFrom: "2025-01-01",
  });
  await db.insert(accountBalancesDaily).values({
    spaceId,
    accountId,
    date: september.asOf,
    balanceMinor: 0,
    currency: "EUR",
    source: "derived",
  });
  return accountId;
}

async function siblingPayers(
  db: Db,
  spaceId: string,
  reverse: boolean,
  options = { expectedMinor: 50_000, amountAgnostic: false, balance: 50_000, thirdBalance: 0 },
  secondDay = "10",
) {
  const { expectedMinor, amountAgnostic, balance, thirdBalance } = options;
  const { series, schedule, bill, pay } = await monthlyLoans(db, spaceId);
  const [low, high] = orderedIds(uuid(), uuid());
  const first = reverse ? high : low;
  const second = reverse ? low : high;
  const other = uuid();
  const third = uuid();
  await db.insert(accounts).values(
    [other, third].map((id) => ({
      id,
      spaceId,
      kind: "checking" as const,
      name: id,
      classification: "asset" as const,
      currency: "EUR",
      historyCompleteFrom: "2025-01-01",
    })),
  );
  await series(first, "10");
  await series(second, secondDay, undefined, expectedMinor);
  await db
    .update(recurringSeries)
    .set({ primaryAccountId: other, amountAgnostic })
    .where(eq(recurringSeries.id, second));
  await db.insert(accountBalancesDaily).values(
    [schedule.payingAccountId, other, third].map((accountId) => ({
      spaceId,
      accountId,
      date: september.asOf,
      balanceMinor: accountId === third ? thirdBalance : balance,
      currency: "EUR",
      source: "derived" as const,
    })),
  );
  return { first, second, other, third, schedule, bill, pay, series };
}

test.each([
  { status: "skipped", day: "10" },
  { status: "skipped", day: "11" },
  { status: "paid", day: "10" },
  { status: "paid", day: "11" },
] as const)(
  "[control:B20-SIBLING-FALLBACK-DB] the third schedule uses the $status bill after both payers claim day $day",
  ({ status, day }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, other, third, pay, bill } = await siblingPayers(db, spaceId, false);
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate: september.asOf,
        expectedMinor: 50_000,
        status,
        transactionId: status === "paid" ? await pay(september.asOf) : null,
      });
      const first = { ...schedule, dueDate: "2026-09-" + day };
      const second = { ...first, payingAccountId: other };
      const last = { ...schedule, payingAccountId: third, dueDate: "2026-09-10" };
      const read = (schedules: ScheduleRow[]) =>
        recurringProjection(db, spaceId, september, schedules);
      const result = await read([first, second, last]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
      expect(result.rows).toHaveLength(3);
      expect(result.rows[2]).toMatchObject({ occurrenceId: id, status, cashMinor: null });
      for (const schedules of [
        [first, second, last],
        [second, last, first],
        [last, first, second],
      ]) {
        expect(await read(schedules)).toEqual(result);
        expect(await read(schedules.reverse())).toEqual(result);
      }
    }),
);

test.each([
  { status: "skipped", dueDate: "2026-09-10" },
  { status: "skipped", dueDate: "2026-09-11" },
  { status: "paid", dueDate: "2026-09-10" },
  { status: "paid", dueDate: "2026-09-11" },
] as const)(
  "[control:B20-SLOT-OWNERSHIP-DB] the $status smaller bill on $dueDate leaves the third loan due",
  ({ status, dueDate }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, other, third, pay, bill } = await siblingPayers(
        db,
        spaceId,
        status === "paid",
      );
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate: dueDate,
        expectedMinor: 25_000,
        status,
        transactionId: status === "paid" ? await pay(dueDate, undefined, 25_000) : null,
      });
      const first = { ...schedule, dueDate: "2026-09-10" };
      const loans = [first, { ...first, payingAccountId: other }];
      const extra = { ...schedule, dueDate, payingAccountId: third };
      const small = { ...schedule, dueDate, amountMinor: 25_000n };
      for (const schedules of [
        [...loans, extra],
        [...loans, extra, small],
      ]) {
        const result = await recurringProjection(db, spaceId, september, schedules);
        expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000 }]);
        expect(result.rows).toHaveLength(4);
        expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
          status,
          amountMinor: 25_000,
          cashMinor: null,
        });
        expect(result.rows.find((row) => row.payingAccountId === third)).toMatchObject({
          amountMinor: 50_000,
          dueDate,
          projectedBalanceMinor: -50_000,
          mayNotBeCovered: true,
        });
        expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
          result,
        );
      }
      await db
        .update(billOccurrences)
        .set({ expectedMinor: 50_000, status: "skipped", transactionId: null })
        .where(eq(billOccurrences.id, id));
      const separate = await recurringProjection(db, spaceId, september, [...loans, small]);
      expect(separate.committed).toEqual([{ currency: "EUR", amountMinor: 125_000 }]);
      expect(separate.rows.find((row) => row.amountMinor === 25_000)?.committedMinor).toBe(25_000);
    }),
);

test.each([
  { cadence: "monthly", window: 14, otherWindow: 14, next: "2026-09-10", shifted: "2026-09-22" },
  { cadence: "weekly", window: 4, otherWindow: 4, next: "2026-09-10", shifted: "2026-09-13" },
  { cadence: "monthly", window: 14, otherWindow: 2, next: "2026-09-10", shifted: "2026-09-22" },
  { cadence: "monthly", window: 14, otherWindow: 2, next: "2026-09-15", shifted: "2026-09-22" },
  { cadence: "monthly", window: 14, otherWindow: 14, next: "2026-10-10", shifted: "2026-09-28" },
] as const)(
  "[control:B20-SIBLING-WINDOW-DB] $cadence loans from $next use their own windows of $window and $otherWindow days",
  ({ cadence, window, otherWindow, next, shifted }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, other, schedule } = await siblingPayers(db, spaceId, true);
      const day = Number(next.slice(-2));
      for (const id of [first, second]) {
        await db
          .update(recurringSeries)
          .set({
            cadence,
            nextExpected: next,
            dayRule: { day },
            matchRule: {
              target_account_id: schedule.targetAccountId,
              account_id: id === first ? schedule.payingAccountId : other,
              day_window: id === first ? window : otherWindow,
              amount_min_minor: 50_000,
              amount_max_minor: 50_000,
            },
          })
          .where(eq(recurringSeries.id, id));
        if (day === 15)
          await db.insert(billOccurrences).values({
            spaceId,
            seriesId: id,
            source: "series",
            expectedDate: "2026-09-10",
            expectedMinor: 50_000,
            status: "expected",
            currency: "EUR",
          });
      }
      const loan = { ...schedule, cadence, dueDate: shifted };
      const schedules = [loan, { ...loan, payingAccountId: other }];
      const to = cadence === "weekly" ? "2026-09-16" : september.to;
      const end = next > to ? next : to;
      const read = (feed: ScheduleRow[], cutoff = end) =>
        recurringProjection(db, spaceId, { ...september, to: cutoff }, feed);
      const original = await read([]);
      expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
      expect(original.rows).toHaveLength(2);
      for (const row of original.rows)
        expect(row).toMatchObject({ projectedBalanceMinor: 0, mayNotBeCovered: false });
      expect(await read([loan])).toEqual(original);
      const result = await read(schedules);
      if (otherWindow === window) expect(result).toEqual(original);
      else {
        expect(result.rows).toHaveLength(3);
        expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000 }]);
        expect(result.rows.find((row) => row.source === "loan_payment")).toMatchObject({
          dueDate: shifted,
          payingAccountId: other,
          mayNotBeCovered: true,
        });
      }
      expect(await read(schedules.reverse())).toEqual(result);
      if (next > september.to)
        expect(await read(schedules, september.to)).toEqual(await read([], september.to));
    }),
);

test.each(["name", "amount"])(
  "[control:B20-SIBLING-MIDPOINT-DB] schedules with a distinct %s use both dates of the same payer",
  (field) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule } = await monthlyLoans(db, spaceId);
      const firstId = uuid();
      const secondId = uuid();
      await series(firstId, "10");
      await series(secondId, "12", undefined, 50_000);
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: september.asOf,
        balanceMinor: 100_000,
        currency: "EUR",
        source: "derived",
      });
      const first = { ...schedule, dueDate: september.asOf, name: "Car loan" };
      const schedules = [
        first,
        field === "name" ? { ...first, name: "Home loan" } : { ...first, amountMinor: 50_100n },
      ];
      const result = await recurringProjection(db, spaceId, september, schedules);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000 }]);
      expect(result.rows).toMatchObject([
        { seriesId: firstId, dueDate: "2026-09-10", projectedBalanceMinor: 50_000 },
        {
          seriesId: secondId,
          dueDate: "2026-09-12",
          projectedBalanceMinor: 0,
          mayNotBeCovered: false,
        },
      ]);
      expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
        result,
      );
    }),
);

test.each([
  { reverse: false, variable: true },
  { reverse: true, variable: true },
  { reverse: false, variable: false },
  { reverse: true, variable: false },
])(
  "[control:B20-PAYER-PRIORITY-DB] both loan payers precede a closer third schedule with variable $variable and reversed IDs $reverse",
  ({ reverse, variable }) =>
    withProjection(async (db, spaceId) => {
      const amount = variable ? 30_000 : 49_000;
      const { first, second, other, third, schedule } = await siblingPayers(db, spaceId, reverse, {
        expectedMinor: amount,
        amountAgnostic: variable,
        balance: 60_000,
        thirdBalance: 60_000,
      });
      const shifted = { ...schedule, dueDate: "2026-09-11" };
      const schedules = [
        shifted,
        { ...shifted, payingAccountId: other },
        { ...schedule, payingAccountId: third, dueDate: "2026-09-10" },
      ];
      const result = await recurringProjection(db, spaceId, september, schedules);
      expect(result.rows).toHaveLength(3);
      expect(result.rows).toEqual(
        expect.arrayContaining(
          [
            {
              seriesId: first,
              payingAccountId: schedule.payingAccountId,
              projectedBalanceMinor: 10_000,
            },
            { seriesId: second, payingAccountId: other, projectedBalanceMinor: 60_000 - amount },
            { seriesId: null, payingAccountId: third, projectedBalanceMinor: 10_000 },
          ].map((row) => expect.objectContaining({ ...row, mayNotBeCovered: false })),
        ),
      );
      expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
        result,
      );
    }),
);

test.each([
  { reverse: true, stored: true },
  { reverse: false, stored: true },
  { reverse: true, stored: false },
  { reverse: false, stored: false },
])(
  "[control:B20-SIBLING-PAYERS-DB] shifted loan payers keep their balances with reversed IDs $reverse and a stored bill $stored",
  ({ reverse, stored }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, other, third, schedule, bill } = await siblingPayers(
        db,
        spaceId,
        reverse,
      );
      const id = uuid();
      if (stored)
        await db.insert(billOccurrences).values({
          ...bill,
          id,
          expectedDate: "2026-09-10",
          expectedMinor: 50_000,
          status: "expected",
        });
      const shifted = { ...schedule, dueDate: "2026-09-11" };
      const schedules = [
        shifted,
        { ...shifted, payingAccountId: other },
        { ...schedule, payingAccountId: third, dueDate: "2026-09-10" },
      ];
      const result = await recurringProjection(db, spaceId, september, schedules);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000 }]);
      expect(result.rows.find((row) => row.payingAccountId === third)).toMatchObject({
        occurrenceId: stored ? id : null,
        projectedBalanceMinor: -50_000,
        mayNotBeCovered: true,
      });
      for (const seriesId of [first, second])
        expect(result.rows.find((row) => row.seriesId === seriesId)).toMatchObject({
          payingAccountId: seriesId === first ? schedule.payingAccountId : other,
          projectedBalanceMinor: 0,
          mayNotBeCovered: false,
        });
      expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
        result,
      );
    }),
);

test.each([
  { day: "12", reverse: false },
  { day: "12", reverse: true },
  { day: "13", reverse: false },
  { day: "13", reverse: true },
])(
  "[control:B20-CLAIMED-DATE-DB] extra payers keep their debits beside day $day with reversed IDs $reverse",
  ({ day, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, other, third, schedule, bill } = await siblingPayers(
        db,
        spaceId,
        reverse,
        undefined,
        day,
      );
      const fourth = await emptyPayer(db, spaceId);
      const dueDate = "2026-09-10";
      const shifted = { ...schedule, dueDate: september.asOf };
      for (const skipped of [false, true]) {
        if (skipped)
          await db.insert(billOccurrences).values({
            ...bill,
            source: "series",
            seriesId: first,
            expectedDate: dueDate,
            expectedMinor: 50_000,
            status: "skipped",
          });
        const schedules = [shifted, { ...shifted, payingAccountId: other }];
        for (const payingAccountId of [third, fourth]) {
          schedules.push({ ...schedule, dueDate, payingAccountId });
          const result = await recurringProjection(db, spaceId, september, schedules);
          expect(result.committed).toEqual([
            { currency: "EUR", amountMinor: (schedules.length - Number(skipped)) * 50_000 },
          ]);
          expect(result.rows).toHaveLength(schedules.length);
          expect(result.rows.find((row) => row.seriesId === second)).toMatchObject({
            payingAccountId: other,
            projectedBalanceMinor: 0,
            mayNotBeCovered: false,
          });
          for (const extra of schedules.filter((row) => row.dueDate === dueDate))
            expect(
              result.rows.find((row) => row.payingAccountId === extra.payingAccountId),
            ).toMatchObject({
              seriesId: null,
              amountMinor: 50_000,
              projectedBalanceMinor: -50_000,
              mayNotBeCovered: true,
            });
          expect(await recurringProjection(db, spaceId, september, schedules.reverse())).toEqual(
            result,
          );
        }
      }
    }),
);

test.each([
  { reverse: true, status: "skipped" },
  { reverse: false, status: "skipped" },
  { reverse: true, status: "expected" },
  { reverse: false, status: "expected" },
] as const)(
  "[control:B20-RECHECK-AMOUNT-DB] a separate $status bill keeps its own decision with reversed IDs $reverse",
  ({ reverse, status }) =>
    withProjection(async (db, spaceId, userId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const [low, high] = orderedIds(uuid(), uuid());
      const first = reverse ? high : low;
      const transactionId = await series(first, "10", "10");
      await series(reverse ? low : high, "15");
      const id = uuid();
      const expectedDate = "2026-09-10";
      await db
        .insert(billOccurrences)
        .values({ ...bill, id, status, expectedDate, expectedMinor: 25_000 });
      await withPinnedDay(lateSeptember.asOf, async () => {
        if (status === "skipped") await unlinkPayment(db, spaceId, userId, transactionId);
        await db
          .update(transactions)
          .set({ status: "excluded" })
          .where(eq(transactions.id, transactionId));
        await recheckHistory(db, spaceId);
        if (status === "skipped") {
          const [row] = await db
            .select()
            .from(recurringSeries)
            .where(eq(recurringSeries.id, first));
          const result = await recurringProjection(db, spaceId, september);
          expect({ next: row?.nextExpected, committed: result.committed }).toEqual({
            next: expectedDate,
            committed: [{ currency: "EUR", amountMinor: 65_000 }],
          });
        } else {
          await db
            .update(transactions)
            .set({ status: "posted" })
            .where(eq(transactions.id, transactionId));
          await recheckHistory(db, spaceId);
          const [row] = await db
            .select()
            .from(recurringSeries)
            .where(eq(recurringSeries.id, first));
          expect(row?.memberTransactionIds).toContain(transactionId);
        }
        const [stored] = await db.select().from(billOccurrences).where(eq(billOccurrences.id, id));
        expect(stored).toMatchObject({ status, transactionId: null, seriesId: null });
      });
    }),
);

test.each([
  { status: "paid", siblings: false },
  { status: "skipped", siblings: false },
  { status: "skipped", siblings: true },
] as const)(
  "[control:B20-SHIFTED-AMOUNT-DB] the $status loan leaves the nearer schedule due with siblings $siblings",
  ({ status, siblings }) =>
    withProjection(async (db, spaceId) => {
      const { series, pay, bill, schedule } = await monthlyLoans(db, spaceId);
      if (siblings) {
        await series(uuid(), "10");
        await series(uuid(), "15");
      }
      const asOf = "2026-09-13";
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor: 40_000,
        currency: "EUR",
        source: "derived",
      });
      const expectedDate = "2026-09-10";
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        status,
        expectedDate,
        expectedMinor: 25_000,
        transactionId: status === "paid" ? await pay(expectedDate, undefined, 25_000) : null,
      });
      const schedules = [
        { ...schedule, dueDate: "2026-09-12", amountMinor: 25_000n },
        { ...schedule, dueDate: "2026-09-11", amountMinor: siblings ? 30_000n : 50_000n },
      ];
      const read = () => recurringProjection(db, spaceId, { ...september, asOf }, schedules);
      const result = await read();
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: siblings ? 95_000 : 50_000 },
      ]);
      expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
        status,
        cashMinor: null,
      });
      expect(result.rows.find((row) => row.dueDate === "2026-09-11")).toMatchObject({
        status: "overdue",
        committedMinor: siblings ? 30_000 : 50_000,
        projectedBalanceMinor: siblings ? -40_000 : -10_000,
        mayNotBeCovered: true,
      });
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each([
  { status: "skipped", amount: 15_000 },
  { status: "expected", amount: 15_000 },
  { status: "skipped", amount: 50_000 },
] as const)(
  "[control:B20-TOMBSTONED-RECHECK-DB] history keeps the $status target bill for $amount with the matching loan",
  ({ status, amount }) =>
    withProjection(async (db, spaceId, userId) => {
      const { series, bill } = await monthlyLoans(db, spaceId);
      const active = uuid();
      const peer = uuid();
      const id = uuid();
      const expectedDate = "2026-09-10";
      await series(peer, "10", undefined, amount);
      await db
        .update(recurringSeries)
        .set({ status: "tombstoned" })
        .where(eq(recurringSeries.id, peer));
      const transactionId = await series(active, "10", "10");
      await db
        .insert(billOccurrences)
        .values({ ...bill, id, expectedDate, expectedMinor: amount, status });
      const read = async () => {
        const [row] = await db.select().from(recurringSeries).where(eq(recurringSeries.id, active));
        return row;
      };
      expect(await read()).toMatchObject({ lastSeen: expectedDate, nextExpected: octoberPayment });
      await withPinnedDay(september.asOf, async () => {
        if (status === "skipped") await unlinkPayment(db, spaceId, userId, transactionId);
        await db
          .update(transactions)
          .set({ status: "excluded" })
          .where(eq(transactions.id, transactionId));
        await recheckHistory(db, spaceId);
        const reverted = await read();
        expect(reverted?.memberTransactionIds).not.toContain(transactionId);
        if (status === "expected") {
          await db
            .update(transactions)
            .set({ status: "posted" })
            .where(eq(transactions.id, transactionId));
          await recheckHistory(db, spaceId);
          expect((await read())?.memberTransactionIds).toContain(transactionId);
        } else {
          const projection = await recurringProjection(db, spaceId, september);
          const reminders = await reminderEvents(db, spaceId, "2026-09-07");
          const sameAmount = amount === 50_000;
          expect({
            next: reverted?.nextExpected,
            committed: projection.committed,
            events: reminders.map((row) => row.event),
          }).toEqual({
            next: sameAmount ? octoberPayment : expectedDate,
            committed: sameAmount ? [] : committedPayment,
            events: sameAmount ? [] : ["bill.due_soon"],
          });
        }
        const [stored] = await db.select().from(billOccurrences).where(eq(billOccurrences.id, id));
        expect(stored).toMatchObject({
          status,
          expectedMinor: amount,
          transactionId: null,
          seriesId: null,
        });
      });
    }),
);

test.each(["paid", "skipped"] as const)(
  "[control:B20-TOMBSTONED-TARGET-DB] a smaller loan's %s bill leaves the active loan due with or without schedules",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { series, pay, schedule, bill } = await monthlyLoans(db, spaceId);
      const active = uuid();
      const peer = uuid();
      const expectedDate = "2026-09-10";
      await series(active, "10");
      const member = await series(peer, "10", status === "paid" ? "10" : undefined, 15_000);
      await db
        .update(recurringSeries)
        .set({ status: "tombstoned" })
        .where(eq(recurringSeries.id, peer));
      await db.insert(billOccurrences).values({
        ...bill,
        status,
        expectedDate,
        expectedMinor: 15_000,
        transactionId: status === "paid" ? member : null,
      });
      const read = (dueDate?: string) =>
        recurringProjection(db, spaceId, september, dueDate ? [{ ...schedule, dueDate }] : []);
      const without = await read();
      const matching = await read(expectedDate);
      const later = await read("2027-12-10");
      const reminders = await reminderEvents(db, spaceId, "2026-09-07");
      const transactionId = await pay(expectedDate);
      const events = await detectSeries(db, spaceId, september.asOf, { transactionId });
      const payments = events.filter((row) => row.event === "bill.paid");
      expect({
        without: without.committed,
        matching: matching.committed,
        later: later.committed,
        reminders: reminders.map((row) => row.event),
        payments: payments.length,
      }).toEqual({
        without: committedPayment,
        matching: committedPayment,
        later: committedPayment,
        reminders: ["bill.due_soon"],
        payments: 1,
      });
      expect(without.rows).toMatchObject([{ seriesId: active, committedMinor: 50_000 }]);
      expect(later.rows).toEqual(without.rows);
      expect(payments).toMatchObject([{ payload: { seriesId: active, transactionId } }]);
      const [stored] = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.seriesId, active));
      expect(reminders).toMatchObject([{ payload: { occurrenceId: stored?.id } }]);
    }),
);

test.each(["member", "skip", "manual"] as const)(
  "[control:B20-TOMBSTONED-REPLACEMENT-DB] the previous payer keeps only its own payment for a same-amount %s",
  (kind) =>
    withProjection(async (db, spaceId) => {
      const { series, pay, bill, schedule } = await monthlyLoans(db, spaceId);
      const peer = uuid();
      const active = uuid();
      const member = await series(peer, "10", kind === "member" ? "10" : undefined);
      await db
        .update(recurringSeries)
        .set({ status: "tombstoned" })
        .where(eq(recurringSeries.id, peer));
      await series(active, "12", undefined, 50_000);
      const expectedDate = "2026-09-10";
      const transactionId =
        kind === "manual" ? await pay(expectedDate) : kind === "member" ? member : null;
      const status = transactionId ? "paid" : "skipped";
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedDate, expectedMinor: 50_000, transactionId, status });
      for (const schedules of [[], [{ ...schedule, dueDate: expectedDate }]]) {
        const result = await recurringProjection(db, spaceId, september, schedules);
        expect(result.committed).toEqual(kind === "member" ? committedPayment : []);
        if (kind === "member")
          expect(result.rows).toMatchObject([{ seriesId: active, committedMinor: 50_000 }]);
        else expect(result.rows).toMatchObject([{ status, transactionId, cashMinor: null }]);
      }
    }),
);

test("[control:B20-HISTORICAL-PAYER-DB] reopened September rent uses its original Account and dated balance after a payer change", () =>
  withProjection(async (db, spaceId) => {
    const rent = await unpaidRent(db, spaceId, "auto");
    const original = rent.series.primaryAccountId;
    const paid = await liveRent(db, rent, rentDates.posted);
    expect(paid.paid).toMatchObject([
      { payload: { seriesId: rent.series.id, transactionId: paid.transactionId } },
    ]);
    const next = await checking(db, spaceId);
    const { accountId, transactionId } = await next("Rent", octoberPayment, -50_000);
    await detectSeries(db, spaceId, afterOctober.asOf, { transactionId });
    expect(await rent.stored()).toMatchObject([
      {
        seriesId: rent.series.id,
        expectedDate: rentDates.posted,
        transactionId: paid.transactionId,
        status: "paid",
      },
      { seriesId: rent.series.id, expectedDate: octoberPayment, transactionId, status: "paid" },
    ]);
    const [current] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.id, rent.series.id));
    expect(current?.primaryAccountId).toBe(accountId);
    const asOf = "2026-09-09";
    await rentBalance(db, rent, asOf, 30_000);
    await rentBalance(db, rent, rentDates.posted, -20_000);
    await db.insert(accountBalancesDaily).values({
      spaceId,
      accountId,
      date: asOf,
      balanceMinor: 80_000,
      currency: "EUR",
      source: "derived",
    });
    const result = await recurringProjection(db, spaceId, { ...september, asOf });
    expect({
      original: result.accounts.find((row) => row.accountId === original)?.balanceMinor,
      current: result.accounts.find((row) => row.accountId === accountId)?.balanceMinor,
      rows: result.rows,
    }).toMatchObject({
      original: 30_000,
      current: 80_000,
      rows: [
        {
          payingAccountId: original,
          dueDate: rentDates.posted,
          status: "expected",
          transactionId: null,
          projectedBalanceMinor: -20_000,
          mayNotBeCovered: true,
          committedMinor: 50_000,
        },
      ],
    });
    expect((await recurringProjection(db, spaceId, september)).rows).toMatchObject([
      {
        payingAccountId: accountId,
        transactionId: paid.transactionId,
        status: "paid",
        cashMinor: null,
      },
    ]);
  }));

test.each([
  { status: "skipped", samePayer: false },
  { status: "paid", samePayer: false },
  { status: "skipped", samePayer: true },
] as const)(
  "[control:B20-SHARED-ONCE-DB] a shared $status bill takes only one extra schedule with the same payer $samePayer",
  ({ status, samePayer }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, other, third, bill, pay } = await siblingPayers(
        db,
        spaceId,
        false,
        undefined,
        samePayer ? "10" : "12",
      );
      const dueDate = "2026-09-10";
      const expectedDate = samePayer ? dueDate : september.asOf;
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate,
        expectedMinor: 50_000,
        status,
        transactionId: status === "paid" ? await pay(expectedDate) : null,
      });
      const shifted = { ...schedule, dueDate: september.asOf };
      const schedules = [
        shifted,
        { ...shifted, payingAccountId: other },
        { ...schedule, dueDate, payingAccountId: third },
        samePayer
          ? { ...shifted, payingAccountId: third }
          : { ...schedule, dueDate, payingAccountId: await emptyPayer(db, spaceId) },
      ];
      const read = () => recurringProjection(db, spaceId, september, schedules);
      const result = await read();
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000 }]);
      expect(result.rows).toHaveLength(4);
      expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
        status,
        cashMinor: null,
      });
      expect(result.rows.find((row) => row.mayNotBeCovered)).toMatchObject({
        dueDate: samePayer ? september.asOf : dueDate,
        projectedBalanceMinor: -50_000,
      });
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test("[control:B20-PAID-ONCE-DB] without a series the next day's equal payment stays due", () =>
  withProjection(async (db, spaceId) => {
    const { schedule, bill, pay } = await monthlyLoans(db, spaceId);
    const expectedDate = "2026-09-10";
    await db.insert(billOccurrences).values({
      ...bill,
      expectedDate,
      expectedMinor: 25_000,
      status: "paid",
      transactionId: await pay(expectedDate, undefined, 25_000),
    });
    const first = { ...schedule, dueDate: expectedDate, amountMinor: 25_000n };
    const schedules = [first, { ...first, dueDate: september.asOf }];
    const read = () => recurringProjection(db, spaceId, september, schedules);
    const result = await read();
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_000 }]);
    expect(result.rows).toMatchObject([
      { status: "paid", cashMinor: null },
      { dueDate: september.asOf, committedMinor: 25_000 },
    ]);
    schedules.reverse();
    expect(await read()).toEqual(result);
  }));

test.each(["same payer", "three payers", "new payer"])(
  "[control:B20-AVAILABLE-LOAN-DB] a shift with %s uses the remaining loan in either order",
  async (scenario) => {
    const same = scenario === "same payer";
    const three = scenario === "three payers";
    for (const reverse of [false, true]) {
      await withProjection(async (db, spaceId) => {
        const { second, other, third, schedule, series } = await siblingPayers(
          db,
          spaceId,
          reverse,
          {
            expectedMinor: 50_000,
            amountAgnostic: false,
            balance: same ? 100_000 : 50_000,
            thirdBalance: 50_000,
          },
          same ? "13" : "12",
        );
        if (same)
          await db
            .update(recurringSeries)
            .set({ primaryAccountId: schedule.payingAccountId })
            .where(eq(recurringSeries.id, second));
        const schedules = [{ ...schedule, dueDate: "2026-09-10" }];
        if (three) {
          const id = uuid();
          await series(id, "14", undefined, 50_000);
          await db
            .update(recurringSeries)
            .set({ primaryAccountId: third })
            .where(eq(recurringSeries.id, id));
          schedules.push({ ...schedule, payingAccountId: other, dueDate: "2026-09-12" });
        }
        schedules.push({
          ...schedule,
          payingAccountId: same ? schedule.payingAccountId : third,
          dueDate: same || three ? september.asOf : "2026-09-10",
        });
        const read = (feed: ScheduleRow[]) => recurringProjection(db, spaceId, september, feed);
        const result = await read(schedules);
        expect(result.committed).toEqual([
          { currency: "EUR", amountMinor: three ? 150_000 : 100_000 },
        ]);
        expect(result.rows).toHaveLength(three ? 3 : 2);
        for (const row of result.rows) expect(row.mayNotBeCovered).toBe(false);
        expect(result.rows).toEqual((await read([])).rows);
        expect(await read(schedules.reverse())).toEqual(result);
      });
    }
  },
);

async function checkLoanAssignment(
  db: Db,
  spaceId: string,
  schedules: ScheduleRow[],
  accountId: string,
  balanceMinor: number,
  committed: number,
) {
  await db.insert(accountBalancesDaily).values({
    spaceId,
    accountId,
    date: september.asOf,
    balanceMinor,
    currency: "EUR",
    source: "derived",
  });
  const read = (feed: ScheduleRow[]) => recurringProjection(db, spaceId, september, feed);
  const result = await read(schedules);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: committed }]);
  expect(result.rows).toHaveLength(schedules.length);
  expect(result.rows).toEqual((await read([])).rows);
  for (const row of result.rows) expect(row.mayNotBeCovered).toBe(false);
  expect(await read(schedules.reverse())).toEqual(result);
}

test.each([
  { shift: true, reverse: false },
  { shift: true, reverse: true },
  { shift: false, reverse: false },
  { shift: false, reverse: true },
])(
  "[control:B20-LOAN-ASSIGNMENT-DB] both loans count once with a date shift $shift and reversed IDs $reverse",
  ({ shift, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule } = await monthlyLoans(db, spaceId);
      const [low, high] = orderedIds(uuid(), uuid());
      const first = reverse ? high : low;
      const second = reverse ? low : high;
      await series(first, "10");
      await series(second, "10", undefined, shift ? 50_000 : 60_000);
      if (shift) {
        for (const id of [first, second]) {
          await db
            .update(recurringSeries)
            .set({
              matchRule: {
                target_account_id: schedule.targetAccountId,
                account_id: schedule.payingAccountId,
                day_window: id === first ? 14 : 2,
                amount_min_minor: 50_000,
                amount_max_minor: 50_000,
              },
            })
            .where(eq(recurringSeries.id, id));
        }
      }
      const dueDate = "2026-09-10";
      const schedules = shift
        ? [
            { ...schedule, dueDate },
            { ...schedule, dueDate: "2026-09-22" },
          ]
        : [55_000n, 65_000n].map((amountMinor) => ({ ...schedule, dueDate, amountMinor }));
      await checkLoanAssignment(
        db,
        spaceId,
        schedules,
        schedule.payingAccountId,
        shift ? 100_000 : 120_000,
        shift ? 100_000 : 110_000,
      );
    }),
);

test.each([
  [50_000, 64_000, 80_000],
  [50_000, 80_000, 64_000],
  [64_000, 50_000, 80_000],
  [64_000, 80_000, 50_000],
  [80_000, 50_000, 64_000],
  [80_000, 64_000, 50_000],
] as const)(
  "[control:B20-LOAN-CHAIN-DB] the last schedule moves two earlier matches for loans %i %i %i in ID order",
  (first, second, third) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule } = await monthlyLoans(db, spaceId);
      const [low, middle, high] = [uuid(), uuid(), uuid()].sort();
      if (!low || !middle || !high) throw new Error("Missing loan ID");
      await series(low, "10", undefined, first);
      await series(middle, "10", undefined, second);
      await series(high, "10", undefined, third);
      const schedules = [
        { ...schedule, dueDate: "2026-09-10" },
        { ...schedule, dueDate: "2026-09-11", amountMinor: 64_000n },
        { ...schedule, dueDate: "2026-09-12", amountMinor: 40_000n },
      ];
      await checkLoanAssignment(db, spaceId, schedules, schedule.payingAccountId, 194_000, 194_000);
    }),
);

test.each([50_000, 55_000])(
  "[control:B20-LOAN-COST-DB] amount and distance select the extra debit beside %i",
  (amountMinor) =>
    withProjection(async (db, spaceId) => {
      const { schedule, third } = await siblingPayers(db, spaceId, false, {
        expectedMinor: 60_000,
        amountAgnostic: false,
        balance: 105_000,
        thirdBalance: 0,
      });
      const schedules = [
        { ...schedule, dueDate: "2026-09-10", amountMinor: BigInt(amountMinor) },
        { ...schedule, dueDate: september.asOf },
        { ...schedule, payingAccountId: third, dueDate: "2026-09-12", amountMinor: 60_000n },
      ];
      const read = () => recurringProjection(db, spaceId, september, schedules);
      const result = await read();
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 110_000 + amountMinor }]);
      expect(result.rows.find((row) => row.seriesId === null)).toMatchObject({
        amountMinor,
        payingAccountId: schedule.payingAccountId,
        dueDate: amountMinor === 50_000 ? september.asOf : "2026-09-10",
      });
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each([
  { status: "skipped", expectedMinor: 50_000 },
  { status: "paid", expectedMinor: 50_000 },
  { status: "expected", expectedMinor: 50_000 },
  { status: "skipped", expectedMinor: 25_000 },
] as const)(
  "[control:B20-DISTANT-BILL-DB] the $status bill for $expectedMinor keeps its date outside both loan windows",
  ({ status, expectedMinor }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, other, third, bill, pay } = await siblingPayers(
        db,
        spaceId,
        false,
        undefined,
        "12",
      );
      await db
        .update(recurringSeries)
        .set({
          amountAgnostic: expectedMinor === 25_000,
          matchRule: sql`jsonb_set(match_rule, '{day_window}', '2')`,
        })
        .where(eq(recurringSeries.spaceId, spaceId));
      const dueDate = lateSeptember.asOf;
      await db
        .update(accountBalancesDaily)
        .set({ date: dueDate })
        .where(eq(accountBalancesDaily.spaceId, spaceId));
      const transactionId = status === "paid" ? await pay(dueDate) : null;
      const overrideAmountMinor = status === "expected" ? 40_000 : null;
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate: dueDate,
        expectedMinor,
        overrideAmountMinor,
        status,
        transactionId,
      });
      const result = await recurringProjection(db, spaceId, lateSeptember, [
        { ...schedule, dueDate: "2026-09-10" },
        { ...schedule, payingAccountId: other, dueDate: "2026-09-12" },
        { ...schedule, payingAccountId: third, dueDate, amountMinor: BigInt(expectedMinor) },
      ]);
      expect(result.rows).toHaveLength(3);
      expect(result.rows[2]).toMatchObject({
        occurrenceId: id,
        dueDate,
        status,
        transactionId,
        amountMinor: overrideAmountMinor ?? expectedMinor,
      });
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: status === "expected" ? 140_000 : 100_000 },
      ]);
      expect(result.coverage).toEqual({ state: "ready", reasons: [] });
    }),
);

test("[control:B20-SHIFTED-MEMBER-DB] the second loan keeps its early payment when the first schedule moves closer", () =>
  withProjection(async (db, spaceId) => {
    const { second, schedule, other, bill } = await siblingPayers(
      db,
      spaceId,
      false,
      undefined,
      "14",
    );
    const transactionId = uuid();
    const dueDate = "2026-09-14";
    await db.insert(transactions).values({
      spaceId,
      id: transactionId,
      accountId: other,
      bookedDate: september.asOf,
      currency: "EUR",
      amountMinor: -50_000,
      status: "posted",
      manual: true,
    });
    await db
      .update(recurringSeries)
      .set({
        memberTransactionIds: sql`array_append(member_transaction_ids, ${transactionId}::uuid)`,
      })
      .where(eq(recurringSeries.id, second));
    await db.insert(billOccurrences).values({
      ...bill,
      source: "series",
      seriesId: second,
      expectedDate: dueDate,
      expectedMinor: 50_000,
      status: "expected",
    });
    await db
      .update(accountBalancesDaily)
      .set({
        date: midSeptember.asOf,
        balanceMinor: sql`case when account_id = ${other} then 0 else balance_minor end`,
      })
      .where(eq(accountBalancesDaily.spaceId, spaceId));
    const result = await recurringProjection(db, spaceId, midSeptember, [
      { ...schedule, dueDate: "2026-09-13" },
      { ...schedule, payingAccountId: other, dueDate },
    ]);
    expect(result.rows[1]).toMatchObject({
      seriesId: second,
      dueDate,
      payingAccountId: other,
      transactionId,
      status: "paid",
      mayNotBeCovered: false,
    });
    expect(result.committed).toEqual(committedPayment);
    expect(result).toEqual(await recurringProjection(db, spaceId, midSeptember, []));
  }));

test.each([
  { active: false, first: "paid", second: "paid" },
  { active: false, first: "skipped", second: "skipped" },
  { active: false, first: "paid", second: "skipped" },
  { active: true, first: "paid", second: "paid" },
  { active: true, first: "skipped", second: "skipped" },
  { active: true, first: "paid", second: "skipped" },
] as const)(
  "[control:B20-TARGET-ASSIGNMENT-DB] the $first and $second bills cover both schedules with an October series $active",
  ({ active, first, second }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, bill, pay, dueInOctober } = await monthlyLoans(db, spaceId);
      if (active) await dueInOctober("01");
      const amountMinor = active ? 25_000 : 50_000;
      const bills = [
        { expectedDate: active ? "2026-09-15" : "2026-09-10", status: first },
        { expectedDate: active ? "2026-09-20" : "2026-09-15", status: second },
      ];
      for (const { expectedDate, status } of bills) {
        await db.insert(billOccurrences).values({
          ...bill,
          expectedDate,
          expectedMinor: amountMinor,
          status,
          transactionId: status === "paid" ? await pay(expectedDate, undefined, amountMinor) : null,
        });
      }
      const schedules = (active ? ["2026-09-15", "2026-09-06"] : ["2026-09-10", "2026-09-01"]).map(
        (dueDate) => ({ ...schedule, dueDate, amountMinor: BigInt(amountMinor) }),
      );
      const read = () => recurringProjection(db, spaceId, lateSeptember, schedules);
      const result = await read();
      expect(result.rows).toHaveLength(2);
      expect(result.rows).toMatchObject(
        bills.map(({ expectedDate, status }) => ({
          dueDate: expectedDate,
          status,
          cashMinor: null,
        })),
      );
      expect(result.committed).toEqual([]);
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each([false, true])(
  "[control:B20-TARGET-EXACT-DB] the exact amount takes the skip before a nearer date with an October series %s",
  (active) =>
    withProjection(async (db, spaceId) => {
      const { schedule, bill, dueInOctober } = await monthlyLoans(db, spaceId);
      if (active) await dueInOctober("01");
      const dueDate = "2026-09-15";
      await db.insert(billOccurrences).values({
        ...bill,
        expectedDate: dueDate,
        expectedMinor: 25_000,
        status: "skipped",
      });
      const result = await recurringProjection(db, spaceId, lateSeptember, [
        { ...schedule, dueDate },
        { ...schedule, dueDate: "2026-09-17", amountMinor: 25_000n },
      ]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows.find((row) => row.status === "overdue")).toMatchObject({
        dueDate,
        committedMinor: 50_000,
      });
      expect(result.committed).toEqual(committedPayment);
    }),
);

test.each([
  { payers: "AB", reverse: false },
  { payers: "AB", reverse: true },
  { payers: "B", reverse: false },
  { payers: "A", reverse: false },
  { payers: "ABC", reverse: false },
  { payers: "ABC", reverse: true },
])(
  "[control:B20-HISTORY-SLOT-DB] September schedules for $payers keep the historical payment with its payer with reversed IDs $reverse",
  ({ payers, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule } = await monthlyLoans(db, spaceId);
      const [low, high] = orderedIds(uuid(), uuid());
      const first = reverse ? high : low;
      const second = reverse ? low : high;
      const transactionId = await series(first, "10", "10");
      await series(second, "15", undefined, 50_000);
      const a = schedule.payingAccountId;
      const b = await emptyPayer(db, spaceId);
      const c = await emptyPayer(db, spaceId);
      await db
        .update(recurringSeries)
        .set({ primaryAccountId: b })
        .where(eq(recurringSeries.id, second));
      await db
        .update(accountBalancesDaily)
        .set({ balanceMinor: 50_000 })
        .where(eq(accountBalancesDaily.accountId, b));
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: a,
        date: september.asOf,
        balanceMinor: 0,
        currency: "EUR",
        source: "derived",
      });
      const dueDate = "2026-09-10";
      const schedules = [...payers].map((id) => ({
        ...schedule,
        dueDate,
        payingAccountId: id === "A" ? a : id === "B" ? b : c,
      }));
      const read = () => recurringProjection(db, spaceId, september, schedules);
      const result = await read();
      expect(result.rows).toHaveLength(payers === "B" ? 1 : payers === "ABC" ? 3 : 2);
      expect(result.rows.find((row) => row.payingAccountId === b)).toMatchObject({
        dueDate: "2026-09-15",
        seriesId: second,
        status: "expected",
        committedMinor: 50_000,
        mayNotBeCovered: false,
      });
      if (payers.includes("A"))
        expect(result.rows.find((row) => row.payingAccountId === a)).toMatchObject({
          dueDate,
          seriesId: first,
          status: "paid",
          transactionId,
          mayNotBeCovered: false,
        });
      if (payers.includes("C"))
        expect(result.rows.find((row) => row.payingAccountId === c)).toMatchObject({
          dueDate,
          seriesId: null,
          transactionId: null,
          status: "overdue",
          committedMinor: 50_000,
          mayNotBeCovered: true,
        });
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: payers.includes("C") ? 100_000 : 50_000 },
      ]);
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

async function loanMember(
  db: Db,
  spaceId: string,
  seriesId: string,
  accountId: string,
  bookedDate: string,
  id: string = uuid(),
) {
  await db.insert(transactions).values({
    spaceId,
    id,
    accountId,
    bookedDate,
    currency: "EUR",
    amountMinor: -50_000,
    status: "posted",
    manual: true,
  });
  await db
    .update(recurringSeries)
    .set({
      memberTransactionIds: sql`array_append(member_transaction_ids, ${id}::uuid)`,
    })
    .where(eq(recurringSeries.id, seriesId));
  return id;
}

test.each([
  { day: "11", dayWindow: 4, skipped: "2026-09-06", paid: "2026-09-04" },
  { day: "25", dayWindow: 10, skipped: "2026-09-13", paid: "2026-09-09" },
])(
  "[control:B20-SHARED-SKIP-DB] the skip on $skipped leaves the payment on $paid with the first loan",
  ({ day, dayWindow, skipped, paid }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, bill, third, other } = await siblingPayers(
        db,
        spaceId,
        false,
        undefined,
        day,
      );
      await db
        .update(recurringSeries)
        .set({ dayRule: { day: 1 }, nextExpected: september.from })
        .where(eq(recurringSeries.id, first));
      await db
        .update(recurringSeries)
        .set({
          matchRule: sql`jsonb_set(match_rule, '{day_window}', to_jsonb(${dayWindow}::int))`,
        })
        .where(eq(recurringSeries.spaceId, spaceId));
      const transactionId = await loanMember(db, spaceId, first, schedule.payingAccountId, paid);
      await db.insert(billOccurrences).values([
        {
          ...bill,
          source: "series",
          seriesId: first,
          expectedDate: september.from,
          expectedMinor: 50_000,
          status: "expected",
        },
        { ...bill, expectedDate: skipped, expectedMinor: 50_000, status: "skipped" },
      ]);
      await db
        .update(accountBalancesDaily)
        .set({
          date: midSeptember.asOf,
          balanceMinor: sql`case when account_id = ${other} then 50000 else 0 end`,
        })
        .where(eq(accountBalancesDaily.spaceId, spaceId));
      const result = await recurringProjection(db, spaceId, midSeptember, [
        { ...schedule, payingAccountId: third, dueDate: skipped },
      ]);
      expect(result.rows).toMatchObject([
        {
          dueDate: september.from,
          seriesId: first,
          status: "late",
          transactionId,
          mayNotBeCovered: false,
        },
        { dueDate: skipped, status: "skipped", transactionId: null },
        {
          dueDate: "2026-09-" + day,
          seriesId: second,
          committedMinor: 50_000,
          mayNotBeCovered: false,
        },
      ]);
      expect(result.committed).toEqual(committedPayment);
    }),
);

test.each(["2026-09-12", "2026-09-13"])(
  "[control:B20-EXTRA-DATE-DB] the extra schedule on %s leaves both loan payments in place",
  (dueDate) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, bill, third, other } = await siblingPayers(
        db,
        spaceId,
        false,
        undefined,
        "14",
      );
      const firstDue = "2026-09-10";
      const secondDue = "2026-09-14";
      const backfill = await loanMember(db, spaceId, first, schedule.payingAccountId, firstDue);
      const early = await loanMember(db, spaceId, second, other, september.asOf);
      await db
        .update(recurringSeries)
        .set({ nextExpected: "2026-10-10" })
        .where(eq(recurringSeries.id, first));
      await db.insert(billOccurrences).values({
        ...bill,
        source: "series",
        seriesId: second,
        expectedDate: secondDue,
        expectedMinor: 50_000,
        status: "expected",
      });
      await db
        .update(accountBalancesDaily)
        .set({ date: midSeptember.asOf, balanceMinor: 0 })
        .where(eq(accountBalancesDaily.spaceId, spaceId));
      const schedules = [
        { ...schedule, dueDate: firstDue },
        { ...schedule, payingAccountId: other, dueDate: secondDue },
        { ...schedule, payingAccountId: third, dueDate },
      ];
      const read = () => recurringProjection(db, spaceId, midSeptember, schedules);
      const result = await read();
      expect(result.rows).toMatchObject([
        { seriesId: first, status: "paid", transactionId: backfill },
        {
          dueDate,
          payingAccountId: third,
          seriesId: null,
          transactionId: null,
          status: "overdue",
          mayNotBeCovered: true,
        },
        {
          dueDate: secondDue,
          payingAccountId: other,
          seriesId: second,
          status: "paid",
          transactionId: early,
          mayNotBeCovered: false,
        },
      ]);
      expect(result.committed).toEqual(committedPayment);
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each([
  { status: "expected", extra: 45_000, tied: false },
  { status: "skipped", extra: 45_000, tied: false },
  { status: "expected", extra: 10_000, tied: false },
  { status: "skipped", extra: 10_000, tied: false },
  { status: "expected", extra: 10_000, tied: true },
  { status: "skipped", extra: 10_000, tied: true },
] as const)(
  "[control:B20-SERIES-PRIORITY-DB] the $status bill keeps its date beside $extra with tied loans $tied",
  ({ status, extra, tied }) =>
    withProjection(async (db, spaceId) => {
      const { first, schedule, other, third, bill, series } = await siblingPayers(
        db,
        spaceId,
        false,
        undefined,
        "15",
      );
      const dueDate = "2026-09-10";
      const later = "2026-09-15";
      const transactionId = await loanMember(db, spaceId, first, schedule.payingAccountId, dueDate);
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        source: "series",
        seriesId: first,
        expectedDate: dueDate,
        expectedMinor: 50_000,
        status,
      });
      const schedules: ScheduleRow[] = [
        { ...schedule, dueDate },
        { ...schedule, dueDate, amountMinor: BigInt(extra) },
        { ...schedule, dueDate: later, payingAccountId: other },
      ];
      if (tied) {
        for (const payingAccountId of [third, await emptyPayer(db, spaceId)]) {
          const sibling = uuid();
          await series(sibling, "15", undefined, extra);
          await db
            .update(recurringSeries)
            .set({ primaryAccountId: payingAccountId })
            .where(eq(recurringSeries.id, sibling));
          schedules.push({
            ...schedule,
            payingAccountId,
            dueDate: later,
            amountMinor: BigInt(extra),
          });
        }
      }
      const read = () => recurringProjection(db, spaceId, september, schedules);
      const result = await read();
      const skipped = status === "skipped";
      expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
        seriesId: first,
        dueDate,
        status: skipped ? "skipped" : "paid",
        transactionId: skipped ? null : transactionId,
        amountMinor: 50_000,
      });
      expect(
        result.rows.find(
          (row) => row.amountMinor === extra && row.payingAccountId === schedule.payingAccountId,
        ),
      ).toMatchObject({
        seriesId: null,
        payingAccountId: schedule.payingAccountId,
        dueDate,
        amountMinor: extra,
        status: "overdue",
        transactionId: null,
      });
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: 50_000 + (tied ? 3 : 1) * extra },
      ]);
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each([
  { payers: "AB", schedulePayer: "C", reverse: false },
  { payers: "AB", schedulePayer: "C", reverse: true },
  { payers: "BA", schedulePayer: "C", reverse: false },
  { payers: "BA", schedulePayer: "C", reverse: true },
  { payers: "AA", schedulePayer: "C", reverse: false },
  { payers: "AA", schedulePayer: "C", reverse: true },
  { payers: "AB", schedulePayer: "B", reverse: false },
  { payers: "AB", schedulePayer: "B", reverse: true },
])(
  "[control:B20-HISTORY-EVIDENCE-DB] $schedulePayer keeps the September result for $payers with reversed IDs $reverse",
  ({ payers, schedulePayer, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, other, third, schedule } = await siblingPayers(db, spaceId, reverse);
      const [a, b] = orderedIds(schedule.payingAccountId, other);
      const paidFrom = payers === "BA" ? b : a;
      const dueDate = "2026-09-10";
      const transactionId = await loanMember(db, spaceId, first, paidFrom, dueDate);
      for (const [id, primaryAccountId] of [
        [first, paidFrom],
        [second, payers === "AB" ? b : a],
      ] as const) {
        await db
          .update(recurringSeries)
          .set({ primaryAccountId, nextExpected: "2026-10-10" })
          .where(eq(recurringSeries.id, id));
      }
      await db
        .update(accountBalancesDaily)
        .set({ date: midSeptember.asOf, balanceMinor: 0 })
        .where(eq(accountBalancesDaily.spaceId, spaceId));
      const paid = schedulePayer === "C";
      const payingAccountId = paid ? third : b;
      const result = await recurringProjection(db, spaceId, midSeptember, [
        { ...schedule, payingAccountId, dueDate },
      ]);
      expect(result.rows).toMatchObject([
        {
          dueDate,
          payingAccountId,
          seriesId: paid ? first : null,
          transactionId: paid ? transactionId : null,
          status: paid ? "paid" : "overdue",
          mayNotBeCovered: !paid,
        },
      ]);
      expect(result.committed).toEqual(paid ? [] : committedPayment);
    }),
);

test.each(
  [false, true].flatMap((reverse) => [
    { reverse, scenario: "late", dueDate: "2026-09-11", earlyDate: "2026-09-06" },
    { reverse, scenario: "paired", dueDate: "2026-09-06", earlyDate: "2026-09-06" },
    { reverse, scenario: "nearest", dueDate: "2026-09-10", earlyDate: "2026-09-09" },
  ]),
)(
  "[control:B20-HISTORY-DUE-DB] $scenario payment against the schedule date with reversed IDs $reverse",
  ({ reverse, scenario, dueDate, earlyDate }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, other, third } = await siblingPayers(db, spaceId, reverse);
      const paired = scenario === "paired";
      const [a, b] = orderedIds(schedule.payingAccountId, other);
      const lateDate = "2026-09-14";
      const laterId = await loanMember(db, spaceId, first, a, lateDate);
      const earlierId = await loanMember(db, spaceId, second, paired ? b : a, earlyDate);
      for (const id of [first, second]) {
        await db
          .update(recurringSeries)
          .set({ primaryAccountId: paired && id === second ? b : a, nextExpected: "2026-10-10" })
          .where(eq(recurringSeries.id, id));
      }
      const schedules: ScheduleRow[] = [{ ...schedule, payingAccountId: third, dueDate }];
      if (paired)
        schedules.push({
          ...schedule,
          payingAccountId: await emptyPayer(db, spaceId),
          dueDate: lateDate,
        });
      await db
        .update(accountBalancesDaily)
        .set({ date: midSeptember.asOf, balanceMinor: 0 })
        .where(eq(accountBalancesDaily.spaceId, spaceId));
      const read = () => recurringProjection(db, spaceId, midSeptember, schedules);
      const result = await read();
      const later = { seriesId: first, transactionId: laterId, mayNotBeCovered: false };
      const earlier = { seriesId: second, transactionId: earlierId, mayNotBeCovered: false };
      expect(result.rows).toMatchObject(
        scenario === "late"
          ? [{ ...later, dueDate, status: "late" }]
          : [
              { ...earlier, dueDate, status: "paid" },
              ...(paired ? [{ ...later, dueDate: lateDate, status: "paid" }] : []),
            ],
      );
      expect(result.committed).toEqual([]);
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each([
  { tie: "amount", paid: { amount: 52_000 }, unpaid: { amount: 48_000 } },
  { tie: "day", paid: { day: 11 }, unpaid: { day: 9 } },
  { tie: "margin", paid: { window: 12 }, unpaid: { window: 10 } },
  { tie: "distance", paid: { day: 12 }, unpaid: { day: 10 } },
])("[control:B20-HISTORY-RANK-DB] payment evidence precedes $tie", ({ paid, unpaid }) =>
  withProjection(async (db, spaceId) => {
    const { first, second, schedule, third } = await siblingPayers(db, spaceId, true);
    const dueDate = "2026-09-10";
    const transactionId = await loanMember(db, spaceId, first, schedule.payingAccountId, dueDate);
    for (const [id, rule] of [
      [first, paid],
      [second, unpaid],
    ] as const) {
      await db
        .update(recurringSeries)
        .set({
          primaryAccountId: schedule.payingAccountId,
          nextExpected: "2026-10-10",
          dayRule: { day: rule.day ?? 10 },
          expectedMinor: rule.amount ?? 50_000,
          matchRule: sql`jsonb_set(match_rule, '{day_window}', to_jsonb(${rule.window ?? 4}::int))`,
        })
        .where(eq(recurringSeries.id, id));
    }
    const result = await recurringProjection(db, spaceId, september, [
      { ...schedule, payingAccountId: third, dueDate },
    ]);
    expect(result.rows).toMatchObject([{ seriesId: first, transactionId, status: "paid" }]);
    expect(result.committed).toEqual([]);
  }),
);

test.each([
  { own: true, reverse: false },
  { own: true, reverse: true },
  { own: false, reverse: false },
  { own: false, reverse: true },
])(
  "[control:B20-SHARED-PAYER-DB] the skip follows the payer first and amount second with own payer $own and reversed IDs $reverse",
  ({ own, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, bill, other, third } = await siblingPayers(
        db,
        spaceId,
        false,
      );
      const [low, high] = orderedIds(schedule.payingAccountId, other);
      const smaller = reverse ? high : low;
      const larger = reverse ? low : high;
      const primaryAccountId = own ? smaller : third;
      await db
        .update(recurringSeries)
        .set({
          primaryAccountId,
          nextExpected: "2026-10-10",
          matchRule: sql`jsonb_set(match_rule, '{day_window}', '10')`,
        })
        .where(eq(recurringSeries.spaceId, spaceId));
      await loanMember(db, spaceId, first, primaryAccountId, "2026-09-04");
      await loanMember(db, spaceId, second, primaryAccountId, "2026-09-07");
      const id = uuid();
      const dueDate = "2026-09-10";
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate: dueDate,
        expectedMinor: 50_000,
        status: "skipped",
      });
      const schedules = [
        { ...schedule, payingAccountId: smaller, dueDate, amountMinor: 45_000n },
        { ...schedule, payingAccountId: larger, dueDate, amountMinor: 52_000n },
      ];
      const read = () => recurringProjection(db, spaceId, september, schedules);
      const result = await read();
      const amountMinor = own ? 52_000 : 45_000;
      expect(result.rows).toHaveLength(2);
      expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
        status: "skipped",
        payingAccountId: own ? smaller : larger,
        amountMinor: 50_000,
      });
      expect(result.rows.find((row) => row.occurrenceId === null)).toMatchObject({
        status: "overdue",
        payingAccountId: own ? larger : smaller,
        transactionId: null,
        amountMinor,
      });
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor }]);
      schedules.reverse();
      expect(await read()).toEqual(result);
    }),
);

test.each(
  [false, true].flatMap((reverse) => [
    { day: 10, skipped: "2026-09-09", reverse },
    { day: 11, skipped: "2026-09-10", reverse },
  ]),
)(
  "[control:B20-SHIFTED-SKIP-DB] a skip on $skipped reserves both payments with reversed IDs $reverse",
  ({ day, skipped, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, bill, other } = await siblingPayers(db, spaceId, false);
      const { payingAccountId } = schedule;
      await db
        .update(recurringSeries)
        .set({
          dayRule: { day },
          primaryAccountId: payingAccountId,
          nextExpected: "2026-10-" + day,
          matchRule: sql`jsonb_set(match_rule, '{day_window}', '10')`,
        })
        .where(eq(recurringSeries.spaceId, spaceId));
      const [low, high] = orderedIds(uuid(), uuid());
      await loanMember(db, spaceId, first, payingAccountId, "2026-09-04", reverse ? high : low);
      await loanMember(db, spaceId, second, payingAccountId, "2026-09-07", reverse ? low : high);
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedDate: skipped, expectedMinor: 50_000, status: "skipped" });
      const dueDate = "2026-09-" + day;
      const result = await recurringProjection(db, spaceId, midSeptember, [
        { ...schedule, dueDate: "2026-09-10", amountMinor: 45_000n },
        { ...schedule, dueDate, payingAccountId: other, amountMinor: 52_000n },
      ]);
      expect(result.rows).toMatchObject([
        { dueDate: skipped, status: "skipped", payingAccountId },
        {
          dueDate,
          status: "overdue",
          transactionId: null,
          payingAccountId: other,
          amountMinor: 52_000,
        },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 52_000 }]);
    }),
);

test.each([
  { loans: 2, extra: "2026-09-01", total: 100_000 },
  { loans: 3, extra: "2026-09-15", total: 150_000 },
])(
  "[control:B20-CYCLE-DISTANCE-DB] the schedule on $extra keeps the September 10 debit among $loans loans",
  ({ loans, extra, total }) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule, bill, pay, dueInOctober } = await monthlyLoans(db, spaceId);
      const first = uuid();
      await series(first, "19", undefined, 50_000);
      await dueInOctober("10");
      if (loans === 2) {
        await db.insert(billOccurrences).values({
          ...bill,
          source: "series",
          seriesId: first,
          expectedDate: september.from,
          expectedMinor: 50_000,
          status: "paid",
          transactionId: await pay(september.from),
        });
      } else await series(uuid(), "15", undefined, 50_000);
      const tenth = { ...schedule, dueDate: "2026-09-10" };
      for (const schedules of [[tenth], [tenth, { ...schedule, dueDate: extra }]]) {
        const result = await recurringProjection(
          db,
          spaceId,
          { ...september, asOf: "2026-09-20" },
          schedules,
        );
        expect(
          result.rows.filter((row) => row.status === "overdue").map((row) => row.dueDate),
        ).toEqual(
          loans === 2 ? ["2026-09-10", "2026-09-19"] : ["2026-09-10", "2026-09-15", "2026-09-19"],
        );
        expect(result.committed).toEqual([{ currency: "EUR", amountMinor: total }]);
      }
    }),
);

test("[control:B20-OPEN-DATE-DB] an exact open date comes before a payment on an earlier loan", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule } = await monthlyLoans(db, spaceId);
    const past = uuid(),
      current = uuid();
    await series(past, "10", "10");
    await series(current, "15", undefined, 50_000);
    await db
      .update(recurringSeries)
      .set({ matchRule: sql`jsonb_set(match_rule, '{day_window}', '6')` })
      .where(eq(recurringSeries.id, past));
    const dueDate = "2026-09-15";
    const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
      { ...schedule, dueDate },
    ]);
    expect(result.rows).toMatchObject([
      { seriesId: current, dueDate, status: "overdue", transactionId: null },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000 }]);
  }));

test.each(
  [false, true].flatMap((reverse) => [
    { variant: "shared skip", reverse },
    { variant: "skip without series", reverse },
    { variant: "shared series", reverse },
  ]),
)(
  "[control:B20-AMOUNT-ORDER-DB] $variant keeps the same amounts with reversed payer IDs $reverse",
  ({ variant, reverse }) =>
    withProjection(async (db, spaceId) => {
      const { schedule, bill, series, dueInOctober } = await monthlyLoans(db, spaceId);
      const [low, high] = orderedIds(await emptyPayer(db, spaceId), await emptyPayer(db, spaceId));
      const smaller = reverse ? high : low;
      const other = reverse ? low : high;
      const dueDate = "2026-09-10";
      const open = variant === "shared series";
      if (open) {
        await series(uuid(), "10");
        const second = uuid();
        await series(second, "12", undefined, 15_000);
        await db
          .update(recurringSeries)
          .set({ nextExpected: "2026-10-12" })
          .where(eq(recurringSeries.id, second));
      } else {
        if (variant === "shared skip") {
          await dueInOctober("10");
          await dueInOctober("10");
        }
        await db
          .insert(billOccurrences)
          .values({ ...bill, expectedDate: dueDate, expectedMinor: 50_000, status: "skipped" });
      }
      const result = await recurringProjection(db, spaceId, midSeptember, [
        { ...schedule, dueDate, payingAccountId: smaller, amountMinor: 45_000n },
        { ...schedule, dueDate, payingAccountId: other, amountMinor: 55_000n },
      ]);
      expect(result.rows.find((row) => row.payingAccountId === other)).toMatchObject({
        amountMinor: 55_000,
        status: "overdue",
      });
      expect(
        result.rows.find(
          (row) => row.payingAccountId === (open ? schedule.payingAccountId : smaller),
        ),
      ).toMatchObject({ amountMinor: 50_000, status: open ? "overdue" : "skipped" });
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: open ? 105_000 : 55_000 }]);
    }),
);

test.each(["skipped", "expected"] as const)(
  "[control:B20-EXTERNAL-PAYER-DB] an external schedule keeps September 10 when the bill on September 19 is %s",
  (status) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule, bill, dueInOctober } = await monthlyLoans(db, spaceId);
      const past = uuid();
      await series(past, "10");
      await db
        .update(recurringSeries)
        .set({ nextExpected: "2026-10-10" })
        .where(eq(recurringSeries.id, past));
      await dueInOctober("19");
      await dueInOctober("19");
      const paid = status === "expected";
      const transactionId = paid
        ? await loanMember(db, spaceId, past, schedule.payingAccountId, "2026-09-10")
        : null;
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedDate: "2026-09-19", expectedMinor: 45_000, status });
      const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
        { ...schedule, payingAccountId: await emptyPayer(db, spaceId), dueDate: "2026-09-10" },
      ]);
      expect(result.rows).toMatchObject([
        {
          dueDate: "2026-09-10",
          seriesId: paid ? past : null,
          amountMinor: 50_000,
          status: paid ? "paid" : "overdue",
          transactionId,
        },
        {
          dueDate: "2026-09-19",
          status: paid ? "overdue" : "skipped",
          amountMinor: 45_000,
          transactionId: null,
        },
      ]);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: paid ? 45_000 : 50_000 }]);
    }),
);

test.each(
  [false, true].flatMap((reverseSeries) =>
    [false, true].flatMap((reversePayers) =>
      ["2026-09-10", "2026-09-09"].map((early) => ({ reverseSeries, reversePayers, early })),
    ),
  ),
)(
  "[control:B20-PAYMENT-TIE-DB] payment on $early versus September 12 with reversed series $reverseSeries and payers $reversePayers",
  ({ reverseSeries, reversePayers, early }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, other, third, schedule, bill } = await siblingPayers(
        db,
        spaceId,
        reverseSeries,
      );
      const [low, high] = orderedIds(schedule.payingAccountId, other);
      const earlyPayer = reversePayers ? high : low;
      const latePayer = reversePayers ? low : high;
      for (const [id, primaryAccountId] of [
        [first, earlyPayer],
        [second, latePayer],
      ] as const) {
        await db
          .update(recurringSeries)
          .set({ primaryAccountId, dayRule: { day: 11 }, nextExpected: "2026-10-11" })
          .where(eq(recurringSeries.id, id));
      }
      const onTime = await loanMember(db, spaceId, first, earlyPayer, early);
      const late = await loanMember(db, spaceId, second, latePayer, "2026-09-12");
      const dueDate = "2026-09-11";
      const read = () =>
        recurringProjection(db, spaceId, midSeptember, [
          { ...schedule, payingAccountId: third, dueDate },
        ]);
      const tie = early === "2026-09-10";
      const expected = {
        dueDate,
        seriesId: tie ? first : second,
        status: tie ? "paid" : "late",
        transactionId: tie ? onTime : late,
      };
      const scheduled = await read();
      await db
        .insert(billOccurrences)
        .values({ ...bill, expectedMinor: 50_000, expectedDate: dueDate, status: "expected" });
      const stored = await read();
      expect(scheduled.rows).toMatchObject([expected]);
      expect(stored.rows).toMatchObject([expected]);
      expect([scheduled.committed, stored.committed]).toEqual([[], []]);
    }),
);

test.each(
  (["expected", "skipped", "paid"] as const).flatMap((status) =>
    [false, true].flatMap((open) => [false, true].map((mixed) => ({ status, open, mixed }))),
  ),
)(
  "[control:B20-PAYER-DATE-DB] the $status bill keeps its payer with an open earlier loan $open and mixed payers $mixed",
  ({ status, open, mixed }) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule, bill, pay, dueInOctober } = await monthlyLoans(db, spaceId);
      if (open) await series(uuid(), "10");
      else await dueInOctober("10");
      await dueInOctober("19");
      const third = uuid();
      await series(third, "19", undefined, 50_000);
      await db
        .update(recurringSeries)
        .set({
          nextExpected: "2026-10-19",
          primaryAccountId: mixed ? await emptyPayer(db, spaceId) : schedule.payingAccountId,
        })
        .where(eq(recurringSeries.id, third));
      const dueDate = "2026-09-19";
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: "2026-09-20",
        balanceMinor: 100_000,
        currency: "EUR",
        source: "derived",
      });
      const id = uuid();
      await db.insert(billOccurrences).values({
        ...bill,
        id,
        expectedDate: dueDate,
        expectedMinor: 50_000,
        status,
        transactionId: status === "paid" ? await pay(dueDate) : null,
      });
      const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
        { ...schedule, dueDate },
      ]);
      const total = (open ? 50_000 : 0) + (status === "expected" ? 50_000 : 0);
      expect(result.committed).toEqual(total ? [{ currency: "EUR", amountMinor: total }] : []);
      expect(result.coverage.state).toBe("ready");
      expect(result.rows).toMatchObject([
        ...(open ? [{ dueDate: "2026-09-10", status: "overdue" }] : []),
        {
          dueDate,
          occurrenceId: id,
          payingAccountId: schedule.payingAccountId,
          status: status === "expected" ? "overdue" : status,
        },
      ]);
    }),
);

test("[control:B20-PAID-DATES-DB] an unpaid loan leaves both September payments on their dates", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule } = await monthlyLoans(db, spaceId);
    const first = uuid();
    const second = uuid();
    const ninth = await series(first, "09", "09", 50_000);
    const fourth = await series(second, "04", "04", 50_000);
    for (const [id, window] of [
      [first, 2],
      [second, 6],
    ] as const) {
      await db
        .update(recurringSeries)
        .set({
          matchRule: sql`jsonb_set(match_rule, '{day_window}', to_jsonb(${window}::int))`,
        })
        .where(eq(recurringSeries.id, id));
    }
    const read = () =>
      recurringProjection(db, spaceId, september, [
        { ...schedule, dueDate: "2026-09-10" },
        { ...schedule, dueDate: "2026-09-07" },
      ]);
    const before = await read();
    expect(before.rows).toMatchObject([
      { dueDate: "2026-09-07", transactionId: fourth, status: "paid" },
      { dueDate: "2026-09-10", transactionId: ninth, status: "paid" },
    ]);
    expect(before.committed).toEqual([]);
    const extra = uuid();
    await series(extra, "10");
    await db
      .update(recurringSeries)
      .set({
        nextExpected: "2026-10-10",
        matchRule: sql`jsonb_set(match_rule, '{day_window}', '0')`,
      })
      .where(eq(recurringSeries.id, extra));
    expect(await read()).toEqual(before);
  }));

test("[control:B20-PAID-DISTANCE-DB] an extra loan leaves the earlier schedule late and the later one overdue", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule } = await monthlyLoans(db, spaceId);
    const other = await emptyPayer(db, spaceId);
    const paid = uuid();
    const smaller = uuid();
    await series(paid, "10");
    await series(smaller, "10", undefined, 45_000);
    await db
      .update(recurringSeries)
      .set({
        nextExpected: "2026-10-10",
        matchRule: sql`jsonb_set(match_rule, '{day_window}', '6')`,
      })
      .where(eq(recurringSeries.id, smaller));
    const history = {
      primaryAccountId: other,
      matchRule: sql`jsonb_set(match_rule, '{day_window}', '10')`,
    };
    await db
      .update(recurringSeries)
      .set({ ...history, nextExpected: "2026-10-10" })
      .where(eq(recurringSeries.id, paid));
    const transactionId = await loanMember(db, spaceId, paid, other, "2026-09-12");
    const read = () =>
      recurringProjection(
        db,
        spaceId,
        { ...september, asOf: "2026-09-20" },
        ["2026-09-09", "2026-09-19"].map((dueDate) => ({
          ...schedule,
          amountMinor: 45_000n,
          dueDate,
        })),
      );
    const before = await read();
    expect(before.rows).toMatchObject([
      { dueDate: "2026-09-09", transactionId, status: "late" },
      { dueDate: "2026-09-19", transactionId: null, status: "overdue" },
    ]);
    expect(before.committed).toEqual([{ currency: "EUR", amountMinor: 45_000 }]);
    const extra = uuid();
    await series(extra, "12", undefined, 50_000);
    await db
      .update(recurringSeries)
      .set({ ...history, nextExpected: "2026-10-12" })
      .where(eq(recurringSeries.id, extra));
    expect(await read()).toEqual(before);
  }));

test("[control:B20-OPEN-DISTANCE-DB] a nearby open loan keeps its schedule beside two older loans", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
    const paid = uuid();
    const current = uuid();
    await series(paid, "01", "01", 50_000);
    await db
      .update(recurringSeries)
      .set({ matchRule: sql`jsonb_set(match_rule, '{day_window}', '10')` })
      .where(eq(recurringSeries.id, paid));
    await series(current, "11", undefined, 50_000);
    await dueInOctober("10");
    const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
      { ...schedule, dueDate: "2026-09-10" },
    ]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-11", seriesId: current, transactionId: null, status: "overdue" },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000 }]);
  }));

async function sharedSeptemberLoan(db: Db, spaceId: string, reverse: boolean) {
  const { first, second, schedule, bill, other } = await siblingPayers(db, spaceId, reverse);
  await db
    .update(recurringSeries)
    .set({
      dayRule: { day: 11 },
      nextExpected: "2026-10-11",
      expectedTolerancePct: 10,
      matchRule: sql`jsonb_set(match_rule, '{day_window}', '5')`,
    })
    .where(eq(recurringSeries.spaceId, spaceId));
  const dueDate = "2026-09-11";
  const id = uuid();
  await db
    .insert(billOccurrences)
    .values({ ...bill, id, expectedDate: dueDate, expectedMinor: 50_000, status: "expected" });
  return { first, second, schedule, other, dueDate, id };
}

test.each([false, true])(
  "[control:B20-SHARED-RETRY-DB] the second loan pays its own bill with a first payment %s",
  (joint) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, other, id } = await sharedSeptemberLoan(db, spaceId, false);
      const ownId = uuid();
      await db.insert(billOccurrences).values({
        spaceId,
        id: ownId,
        source: "series",
        seriesId: second,
        currency: "EUR",
        expectedDate: "2026-09-13",
        expectedMinor: 50_000,
        status: "expected",
      });
      const firstId = joint
        ? await loanMember(db, spaceId, first, schedule.payingAccountId, "2026-09-10")
        : null;
      const secondId = await loanMember(db, spaceId, second, other, "2026-09-12");
      const result = await recurringProjection(db, spaceId, midSeptember);
      expect(result.rows).toMatchObject([
        { occurrenceId: id, status: joint ? "paid" : "late", transactionId: firstId ?? secondId },
        {
          occurrenceId: ownId,
          status: joint ? "paid" : "overdue",
          transactionId: joint ? secondId : null,
        },
      ]);
      expect(result.committed).toEqual(joint ? [] : committedPayment);
    }),
);

test.each(
  [false, true].flatMap((reverse) => ["payer", "amount", "both"].map((tie) => ({ reverse, tie }))),
)(
  "[control:B20-SHARED-CHOICE-DB] a shared payment follows $tie with reversed loan IDs $reverse",
  ({ reverse, tie }) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, other, id, dueDate } = await sharedSeptemberLoan(
        db,
        spaceId,
        reverse,
      );
      const a = await loanMember(db, spaceId, first, schedule.payingAccountId, "2026-09-10");
      const b = await loanMember(db, spaceId, second, other, "2026-09-10");
      await db
        .update(transactions)
        .set({ amountMinor: -46_000 })
        .where(eq(transactions.id, tie === "payer" ? b : a));
      const result = await recurringProjection(
        db,
        spaceId,
        midSeptember,
        tie === "amount" ? [] : [{ ...schedule, dueDate, payingAccountId: other }],
      );
      expect(result.rows).toMatchObject([
        { occurrenceId: id, seriesId: second, transactionId: b, status: "paid" },
      ]);
      expect(result.committed).toEqual([]);
    }),
);

test("[control:B20-ONE-PAYMENT-DB] merged member IDs beside a skip leave the next debit due", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule } = await monthlyLoans(db, spaceId);
    const seriesId = uuid();
    await series(seriesId, "10");
    const winner = await loanMember(db, spaceId, seriesId, schedule.payingAccountId, "2026-09-10");
    await db
      .update(recurringSeries)
      .set({
        nextExpected: "2026-10-10",
        matchRule: sql`jsonb_set(match_rule, '{day_window}', '10')`,
      })
      .where(eq(recurringSeries.id, seriesId));
    const bill = {
      spaceId,
      source: "series",
      seriesId,
      expectedMinor: 50_000,
      currency: "EUR",
    } as const;
    await db.insert(billOccurrences).values([
      { ...bill, expectedDate: "2026-09-09", status: "skipped" },
      { ...bill, expectedDate: "2026-09-15", status: "expected" },
    ]);
    const read = () => recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" });
    const single = await read();
    expect(single.rows).toMatchObject([
      { dueDate: "2026-09-09", status: "skipped", transactionId: null },
      { dueDate: "2026-09-15", status: "overdue", transactionId: null },
    ]);
    expect(single.committed).toEqual(committedPayment);
    const loser = await loanMember(db, spaceId, seriesId, schedule.payingAccountId, "2026-09-10");
    await db.update(transactions).set({ mergedIntoId: winner }).where(eq(transactions.id, loser));
    await db
      .update(recurringSeries)
      .set({
        memberTransactionIds: sql`array_prepend(${loser}::uuid, array_remove(member_transaction_ids, ${loser}::uuid))`,
      })
      .where(eq(recurringSeries.id, seriesId));
    expect(await read()).toEqual(single);
  }));

async function octoberLoan(db: Db, id: string, day: string, window: number) {
  await db
    .update(recurringSeries)
    .set({
      nextExpected: "2026-10-" + day,
      matchRule: sql`jsonb_set(match_rule, '{day_window}', to_jsonb(${window}::int))`,
    })
    .where(eq(recurringSeries.id, id));
}

test("[control:B20-PAID-PAYER-DB] both payments count when one schedule has a different payer", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule, bill, pay } = await monthlyLoans(db, spaceId);
    const first = uuid();
    const second = uuid();
    const payment = await series(first, "14", "13", 50_000);
    await octoberLoan(db, first, "14", 2);
    for (const id of [second, uuid()]) {
      await series(id, "12", undefined, 50_000);
      await octoberLoan(db, id, "12", 0);
    }
    const early = await pay("2026-09-02");
    const shared = await pay("2026-09-12");
    const paid = { ...bill, expectedMinor: 50_000, status: "paid" } as const;
    await db.insert(billOccurrences).values([
      {
        ...paid,
        source: "series",
        seriesId: second,
        expectedDate: "2026-09-02",
        transactionId: early,
      },
      { ...paid, expectedDate: "2026-09-12", transactionId: shared },
    ]);
    const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
      { ...schedule, dueDate: "2026-09-10" },
      { ...schedule, dueDate: "2026-09-11", payingAccountId: await emptyPayer(db, spaceId) },
    ]);
    expect(result.committed).toEqual([]);
    expect(result.rows).toMatchObject([
      { status: "paid", transactionId: early },
      { dueDate: "2026-09-11", status: "late", transactionId: payment },
      { status: "paid", transactionId: shared },
    ]);
  }));

test("[control:B20-PAID-PATH-DB] an unpaid loan leaves both payments available across schedules", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule } = await monthlyLoans(db, spaceId);
    const first = uuid();
    const second = uuid();
    const eleventh = await series(first, "11", "11", 50_000);
    const early = await series(second, "01", "01", 50_000);
    await octoberLoan(db, first, "11", 9);
    await octoberLoan(db, second, "01", 9);
    const read = () =>
      recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
        { ...schedule, dueDate: "2026-09-10" },
        { ...schedule, dueDate: "2026-09-12" },
      ]);
    const paid = await read();
    expect(paid.rows).toMatchObject([
      { dueDate: "2026-09-10", status: "paid", transactionId: early },
      { dueDate: "2026-09-12", status: "paid", transactionId: eleventh },
    ]);
    expect(paid.committed).toEqual([]);
    const extra = uuid();
    await series(extra, "12", undefined, 50_000);
    await octoberLoan(db, extra, "12", 0);
    expect(await read()).toEqual(paid);
  }));

test("[control:B20-PAID-CYCLE-DB] a payment on its own date leaves three September debits due", () =>
  withProjection(async (db, spaceId) => {
    const { series, schedule, dueInOctober } = await monthlyLoans(db, spaceId);
    await series(uuid(), "15", undefined, 50_000);
    await dueInOctober("10");
    await series(uuid(), "19", undefined, 50_000);
    const paid = uuid();
    const transactionId = await series(paid, "01", "01", 50_000);
    await octoberLoan(db, paid, "01", 10);
    const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, [
      { ...schedule, dueDate: "2026-09-10" },
      { ...schedule, dueDate: september.from },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000 }]);
    expect(result.rows).toMatchObject([
      { dueDate: september.from, status: "paid", transactionId },
      { dueDate: "2026-09-10", status: "overdue" },
      { dueDate: "2026-09-15", status: "overdue" },
      { dueDate: "2026-09-19", status: "overdue" },
    ]);
  }));

test.each([false, true])(
  "[control:B20-OWNER-PAYER-DB] a target bill keeps its loan details with reversed IDs %s",
  (reverse) =>
    withProjection(async (db, spaceId) => {
      const { series, schedule, bill } = await monthlyLoans(db, spaceId);
      const [low, high] = orderedIds(uuid(), uuid());
      const first = reverse ? high : low;
      const second = reverse ? low : high;
      await series(first, "05", undefined, 50_000);
      await series(second, "16", undefined, 50_000);
      await octoberLoan(db, first, "05", 6);
      await octoberLoan(db, second, "16", 6);
      const asOf = "2026-09-20";
      await db.insert(accountBalancesDaily).values({
        spaceId,
        accountId: schedule.payingAccountId,
        date: asOf,
        balanceMinor: 100_000,
        currency: "EUR",
        source: "derived",
      });
      const id = uuid();
      const stored = {
        spaceId,
        currency: "EUR",
        expectedDate: "2026-09-13",
        expectedMinor: 50_000,
      };
      await db.insert(billOccurrences).values([
        { ...stored, source: "series", seriesId: first, status: "skipped" },
        { ...bill, ...stored, id, status: "expected" },
      ]);
      const result = await recurringProjection(db, spaceId, { ...september, asOf }, [
        { ...schedule, dueDate: "2026-09-12" },
      ]);
      expect(result.coverage).toEqual({ state: "ready", reasons: [] });
      expect(result.rows.find((row) => row.occurrenceId === id)).toMatchObject({
        payingAccountId: schedule.payingAccountId,
        importance: "essential",
        direction: "outflow",
        status: "overdue",
        projectedBalanceMinor: 50_000,
      });
      expect(result.committed).toEqual(committedPayment);
    }),
);

test.each(["skipped", "paid", "reopened"] as const)(
  "[control:B20-HELD-DATE-DB] the second payment keeps the %s date after the first loan takes the shared bill",
  (state) =>
    withProjection(async (db, spaceId) => {
      const { first, second, schedule, other, id, dueDate } = await sharedSeptemberLoan(
        db,
        spaceId,
        false,
      );
      const firstId = await loanMember(db, spaceId, first, schedule.payingAccountId, dueDate);
      await loanMember(db, spaceId, second, other, dueDate);
      const middle = "2026-09-12";
      const transactionId =
        state === "skipped"
          ? null
          : await loanMember(db, spaceId, second, other, state === "paid" ? middle : "2026-09-25");
      const own = {
        spaceId,
        source: "series",
        seriesId: second,
        currency: "EUR",
        expectedMinor: 50_000,
      } as const;
      await db.insert(billOccurrences).values([
        {
          ...own,
          expectedDate: middle,
          status: state === "skipped" ? "skipped" : "paid",
          transactionId,
        },
        { ...own, expectedDate: "2026-09-15", status: "expected" },
      ]);
      const shared = { ...schedule, dueDate };
      const held = { ...schedule, dueDate: middle, payingAccountId: other };
      const read = (schedules: ScheduleRow[]) =>
        recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" }, schedules);
      const actual = [await read([shared]), await read([shared, held])];
      await db
        .update(billOccurrences)
        .set({ status: "paid", transactionId: firstId })
        .where(eq(billOccurrences.id, id));
      for (const [index, schedules] of [[shared], [shared, held]].entries()) {
        const expected = await read(schedules);
        expect(expected.rows).toMatchObject([
          { transactionId: firstId, status: "paid" },
          {
            transactionId: state === "paid" ? transactionId : null,
            status: state === "reopened" ? "overdue" : state,
          },
          { transactionId: null, status: "overdue" },
        ]);
        expect(expected.committed).toEqual([
          { currency: "EUR", amountMinor: state === "reopened" ? 100_000 : 50_000 },
        ]);
        expect(actual[index]?.rows.slice(1)).toEqual(expected.rows.slice(1));
        expect(actual[index]?.committed).toEqual(expected.committed);
        expect(actual[index]?.rows[0]?.transactionId).toBe(firstId);
      }
    }),
);

test.each(["monthly", "twice", "third"] as const)(
  "[control:B20-REMATCH-DB] payments follow due dates after a shared bill settles with %s",
  (scenario) =>
    withProjection(async (db, spaceId) => {
      const monthly = scenario === "monthly";
      const { series, schedule, bill } = await monthlyLoans(db, spaceId);
      const first = uuid(),
        second = uuid(),
        third = uuid();
      const other = await emptyPayer(db, spaceId);
      for (const id of scenario === "third" ? [first, second, third] : [first, second]) {
        await series(id, "11", undefined, 50_000);
        await octoberLoan(db, id, "11", 5);
        await db
          .update(recurringSeries)
          .set({
            primaryAccountId: id === first ? schedule.payingAccountId : other,
            ...(monthly ? {} : { cadence: "semi_monthly", dayRule: { day: 11, days: [11, 13] } }),
          })
          .where(eq(recurringSeries.id, id));
      }
      const id = uuid();
      const shared = {
        ...bill,
        cadence: monthly ? "monthly" : "semi_monthly",
        expectedMinor: 50_000,
        status: "expected",
      } as const;
      await db.insert(billOccurrences).values({ ...shared, id, expectedDate: "2026-09-11" });
      if (monthly) {
        const own = {
          spaceId,
          source: "series",
          seriesId: second,
          currency: "EUR",
          expectedMinor: 50_000,
          status: "expected",
        } as const;
        await db.insert(billOccurrences).values([
          { ...own, expectedDate: "2026-09-13" },
          { ...own, expectedDate: "2026-09-18" },
        ]);
      } else await db.insert(billOccurrences).values({ ...shared, expectedDate: "2026-09-13" });
      const firstId = await loanMember(
        db,
        spaceId,
        first,
        schedule.payingAccountId,
        monthly ? "2026-09-11" : "2026-09-10",
      );
      const early = await loanMember(db, spaceId, second, other, "2026-09-12");
      const later = monthly ? await loanMember(db, spaceId, second, other, "2026-09-14") : null;
      if (scenario === "third") await loanMember(db, spaceId, third, other, "2026-09-15");
      const read = () => recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" });
      const actual = await read();
      await db
        .update(billOccurrences)
        .set({ status: "paid", transactionId: firstId })
        .where(eq(billOccurrences.id, id));
      const expected = await read();
      expect(expected.rows.map((row) => row.transactionId)).toEqual(
        monthly ? [firstId, early, later] : [firstId, early],
      );
      expect(actual.rows.slice(1)).toEqual(expected.rows.slice(1));
      expect(actual.rows.map((row) => row.status)).toEqual(
        monthly ? ["paid", "paid", "paid"] : ["paid", "paid"],
      );
      expect(actual.committed).toEqual([]);
    }),
);

test.each([false, true].flatMap((reverse) => [true, false].map((stored) => ({ reverse, stored }))))(
  "[control:B20-MERGED-ID-DB] one canonical payment settles the matching loan with reversed IDs $reverse and bills before merge $stored",
  ({ reverse, stored }) =>
    withProjection(async (db, spaceId, userId) =>
      withPinnedDay("2026-09-20", async () => {
        const { series, schedule } = await monthlyLoans(db, spaceId);
        const [low, high] = orderedIds(uuid(), uuid());
        const smaller = reverse ? high : low;
        const exact = reverse ? low : high;
        await series(smaller, "09", undefined, 40_000, 40_000, 25);
        await series(exact, "10");
        await octoberLoan(db, smaller, "09", 5);
        await octoberLoan(db, exact, "10", 5);
        const loser = await loanMember(
          db,
          spaceId,
          smaller,
          schedule.payingAccountId,
          "2026-09-10",
        );
        const canonical = await loanMember(
          db,
          spaceId,
          exact,
          schedule.payingAccountId,
          "2026-09-10",
        );
        await db
          .update(recurringSeries)
          .set({ evidenceIds: sql`member_transaction_ids`, lastSeen: "2026-09-10" })
          .where(eq(recurringSeries.spaceId, spaceId));
        const bill = { spaceId, source: "series", currency: "EUR", status: "expected" } as const;
        const store = () =>
          db.insert(billOccurrences).values([
            { ...bill, seriesId: smaller, expectedDate: "2026-09-09", expectedMinor: 40_000 },
            { ...bill, seriesId: exact, expectedDate: "2026-09-10", expectedMinor: 50_000 },
          ]);
        if (stored) await store();
        await mergePayments(db, spaceId, userId, loser, canonical);
        await recheckHistory(db, spaceId);
        const histories = await db
          .select({ members: recurringSeries.memberTransactionIds })
          .from(recurringSeries)
          .where(eq(recurringSeries.spaceId, spaceId));
        expect(histories).toHaveLength(2);
        for (const { members } of histories) {
          expect(members).toContain(canonical);
          expect(members).not.toContain(loser);
        }
        if (!stored) await store();
        const result = await recurringProjection(db, spaceId, { ...september, asOf: "2026-09-20" });
        expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 40_000 }]);
        expect(result.rows).toMatchObject([
          { seriesId: smaller, status: "overdue", transactionId: null },
          { seriesId: exact, status: "paid", transactionId: canonical },
        ]);
      }),
    ),
);
