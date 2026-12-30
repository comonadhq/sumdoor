import { afterAll, expect, spyOn, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accountBalancesDaily,
  accounts,
  activities,
  billOccurrences,
  categories,
  importBatches,
  inboxItems,
  notificationDeliveries as deliveries,
  recurringEvents,
  recurringRejections,
  recurringSeries,
  spaces,
  transactions,
  transfers,
  users,
} from "@sumdoor/db/schema";
import { openOwnerTestDb } from "@sumdoor/db/test/owner";
import type { ChildSpec } from "@sumdoor/jobs";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { asService, rlsContextStatement } from "../api/roles";
import { createToday } from "../api/today";
import { recurringDetection } from "../services/access/read-contracts";
import { setRecurringDetection } from "../services/access/write-contracts";
import {
  createGuardedExplicitContext,
  createRecordedTransaction,
  type JobChildWaiter,
} from "../services/jobs/context";
import { createJobDispatcher, withAfterCommitWindow } from "../services/jobs/dispatch";
import { CREATED, IMPORT_UNDONE } from "../services/ledger/import-contract";
import { importPath, removeImports } from "../services/ledger/import-storage";
import { recurringHistory } from "../services/ledger/read-contracts";
import { send } from "../services/notifications/send";
import { applyEmailAction } from "../services/notifications/unsubscribe";
import { detectSeries } from "../services/recurring/detection";
import { remind, remindSpace } from "../services/recurring/jobs";
import {
  currentOccurrence,
  expectedBills,
  outstandingEssential,
  recurringProjection,
} from "../services/recurring/read-contracts";
import { reminderDate, reminderEvents } from "../services/recurring/reminders";
import type { Transaction } from "../trpc/context";
import { dataOf, openFourDoors } from "./four-doors";
import {
  loginAs,
  mintUser,
  openDatabase,
  spaceIdOf,
  userPrincipal,
  withPinnedDay,
} from "./harness";

const store = await openOwnerTestDb();
afterAll(() => store.close());
const {
  owner: { spaceId },
  other,
} = await store.seededPersonas();
const uuid = () => crypto.randomUUID();
const asOf = "2026-10-25";
const emailConfig = {
  SUMDOOR_APP_URL: "https://app.example.test",
  SUMDOOR_API_URL: "https://api.example.test",
  SUMDOOR_EMAIL_LINK_SECRET: "synthetic-only",
  RESEND_API_KEY: "synthetic-only",
};

async function history(db: Db, spaceId: string, next = "2026-10-28", count = 3) {
  const accountId = uuid();
  const name = uuid();
  await db.insert(accounts).values({
    id: accountId,
    spaceId,
    name,
    kind: "checking",
    classification: "asset",
    currency: "EUR",
  });
  const ids = Array.from({ length: count }, uuid);
  await db.insert(transactions).values(
    ids.map((id, i) => ({
      id,
      accountId,
      spaceId,
      manual: true,
      displayName: name,
      status: "posted" as const,
      currency: "EUR",
      amountMinor: -500,
      bookedDate: Temporal.PlainDate.from(next)
        .subtract({ months: count - i })
        .add({ days: 1 })
        .toString(),
      authorizedDate: Temporal.PlainDate.from(next)
        .subtract({ months: count - i })
        .toString(),
    })),
  );
  return { accountId, name, ids };
}

test("[control:B20-MODE] suggestions stay silent, auto admits maturity and off preserves the decision", () =>
  store.withRolledBackTransaction(async (db) => {
    const { accountId } = await history(db, spaceId);
    await db
      .update(spaces)
      .set({ settings: { recurring: { keep: true }, unrelated: 42 } })
      .where(eq(spaces.id, spaceId));
    expect(await recurringDetection(db, spaceId)).toBe("suggest");
    const read = () =>
      db
        .select()
        .from(recurringSeries)
        .where(
          and(
            eq(recurringSeries.spaceId, spaceId),
            eq(recurringSeries.primaryAccountId, accountId),
          ),
        );
    await setRecurringDetection(db, spaceId, "off");
    await detectSeries(db, spaceId, asOf);
    expect(await read()).toEqual([]);
    await setRecurringDetection(db, spaceId, "suggest");
    await detectSeries(db, spaceId, asOf);
    const [suggestion] = await read();
    if (!suggestion) throw new Error("Expected a suggestion");
    expect(suggestion).toMatchObject({
      status: "mature",
      userConfirmed: false,
      nextExpected: "2026-10-28",
    });
    const occurrences = () =>
      db.select().from(billOccurrences).where(eq(billOccurrences.seriesId, suggestion.id));
    await reminderEvents(db, spaceId, asOf);
    expect(await occurrences()).toEqual([]);
    await setRecurringDetection(db, spaceId, "auto");
    await detectSeries(db, spaceId, asOf);
    await reminderEvents(db, spaceId, asOf);
    const [bill] = await occurrences();
    if (!bill) throw new Error("Missing bill");
    expect(await currentOccurrence(db, spaceId, bill.id)).toMatchObject({
      source: "series",
      expectedDate: "2026-10-28",
    });
    expect(await currentOccurrence(db, other.spaceId, bill.id)).toBeNull();
    await setRecurringDetection(db, spaceId, "suggest");
    expect(await currentOccurrence(db, spaceId, bill.id)).toBeNull();
    await db
      .update(recurringSeries)
      .set({ userConfirmed: true })
      .where(eq(recurringSeries.id, suggestion.id));
    expect((await currentOccurrence(db, spaceId, bill.id))?.id).toBe(bill.id);
    await setRecurringDetection(db, spaceId, "off");
    expect((await reminderEvents(db, spaceId, asOf)).map((e) => e.payload.occurrenceId)).toContain(
      bill.id,
    );
    expect((await read())[0]?.userConfirmed).toBe(true);
    expect(
      (await db.select({ settings: spaces.settings }).from(spaces).where(eq(spaces.id, spaceId)))[0]
        ?.settings,
    ).toEqual({ recurring: { detection: "off", keep: true }, unrelated: 42 });
  }));

async function importRent(
  doors: Awaited<ReturnType<typeof openFourDoors>>,
  bearer: string,
  spaceId: string,
  accountId: string,
  paths: string[],
  dates: string[],
  day: string,
) {
  const file = Buffer.from(
    ["Day,Memo,Amount,Unit", ...dates.map((date) => date + ",Rent,-500,EUR")].join("\n"),
  ).toString("base64");
  const [batch] = CREATED.parse(
    dataOf(
      await doors.call("trpc", {
        bearer,
        procedure: "imports.create",
        input: {
          file,
          mapping: { date: "Day", description: "Memo", amount: "Amount", currency: "Unit" },
          signage: "outflow_negative",
          targets: [{ accountId, currency: "EUR" }],
        },
      }),
    ),
  ).batches;
  if (!batch) throw new Error("Missing Import batch");
  paths.push(importPath(spaceId, batch.id));
  await withPinnedDay(day, async () => {
    expect(
      dataOf(
        await doors.call("trpc", {
          bearer,
          procedure: "imports.confirm",
          input: { id: batch.id },
        }),
      ),
    ).toEqual({ id: batch.id });
  });
  return batch;
}

test.each(["delete", "exclude", "undo"] as const)(
  "[control:B20-REOPEN] %s of the latest payment restores the October commitment",
  async (operation) => {
    const database = openDatabase();
    const doors = await openFourDoors(database);
    const person = await doors.mintPerson("reopen", { homeCountry: "DE", baseCurrency: "EUR" });
    const { spaceId, jwt: bearer } = person;
    const paths: string[] = [];
    try {
      const db = store.db;
      const accountId = uuid();
      await db.insert(accounts).values({
        id: accountId,
        spaceId,
        name: "Rent",
        kind: "checking",
        classification: "asset",
        currency: "EUR",
      });
      await setRecurringDetection(db, spaceId, "auto");
      const day = operation === "exclude" ? "2026-10-10" : "2026-10-11";
      const period = { asOf: day, from: "2026-10-01", to: "2026-10-31" };
      await importRent(
        doors,
        bearer,
        spaceId,
        accountId,
        paths,
        ["2026-07-10", "2026-08-10", "2026-09-10"],
        "2026-09-11",
      );
      await reminderEvents(db, spaceId, "2026-10-07");
      await db
        .update(billOccurrences)
        .set({ overrideAmountMinor: 55000 })
        .where(
          and(eq(billOccurrences.spaceId, spaceId), eq(billOccurrences.expectedDate, "2026-10-10")),
        );
      const batch = await importRent(
        doors,
        bearer,
        spaceId,
        accountId,
        paths,
        [operation === "delete" ? "2026-10-11" : "2026-10-10"],
        day,
      );
      const read = () => recurringProjection(db, spaceId, period);
      const [paid] = (await read()).rows;
      if (!paid?.transactionId) throw new Error("Missing October payment");
      expect(paid.status).toBe(operation === "delete" ? "late" : "paid_different");
      const ids = [paid.transactionId];
      const request =
        operation === "undo"
          ? { procedure: "imports.undo", input: { id: batch.id } }
          : operation === "delete"
            ? { procedure: "transactions.delete", input: { ids } }
            : { procedure: "transactions.exclude", input: { ids, excluded: true } };
      const outcome = dataOf(
        await withPinnedDay(day, () => doors.confirmed("trpc", { bearer, ...request })),
      );
      if (operation === "undo") expect(IMPORT_UNDONE.parse(outcome).softDeletedIds).toEqual(ids);
      const series = () =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId));
      await db
        .insert(accountBalancesDaily)
        .values({
          spaceId,
          accountId,
          date: day,
          balanceMinor: 40_000,
          currency: "EUR",
          source: "derived",
        })
        .onConflictDoUpdate({
          target: [
            accountBalancesDaily.spaceId,
            accountBalancesDaily.accountId,
            accountBalancesDaily.date,
          ],
          set: { balanceMinor: 40_000 },
        });
      const open = await read();
      expect(open.rows).toMatchObject([
        {
          dueDate: "2026-10-10",
          status: operation === "exclude" ? "expected" : "overdue",
          transactionId: null,
          projectedBalanceMinor: -15_000,
          mayNotBeCovered: true,
          cashMinor: -55000,
          committedMinor: 55000,
        },
      ]);
      expect(open.committed).toEqual([{ currency: "EUR", amountMinor: 55000 }]);
      expect(await series()).toMatchObject([
        { userConfirmed: false, lastSeen: "2026-09-10", nextExpected: "2026-10-10" },
      ]);
      if (operation !== "undo") return;
      const [undo] = await db
        .select()
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "import_undone")));
      if (!undo) throw new Error("Missing Import Undo");
      dataOf(
        await withPinnedDay(day, () =>
          doors.confirmed("trpc", { bearer, procedure: "activities.undo", input: { id: undo.id } }),
        ),
      );
      expect(await series()).toMatchObject([
        { lastSeen: "2026-10-10", nextExpected: "2026-11-10" },
      ]);
      expect((await read()).rows).toMatchObject([
        {
          occurrenceId: paid.occurrenceId,
          status: "paid_different",
          transactionId: paid.transactionId,
          cashMinor: null,
        },
      ]);
      expect(await detectSeries(db, spaceId, day, { importBatchId: batch.id })).toEqual([]);
      expect(
        await db
          .select()
          .from(activities)
          .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "bill_paid"))),
      ).toHaveLength(2);
    } finally {
      await removeImports(paths);
      await person.user.drop();
      await doors.close();
      await database.$client.end();
    }
  },
);

test.each(["undo", "exclude", "confirmed"] as const)(
  "[control:B20-EVIDENCE] automatic reminders follow canonical CSV payments after %s",
  async (scenario) => {
    const database = openDatabase();
    const doors = await openFourDoors(database);
    const person = await doors.mintPerson("evidence", { homeCountry: "DE", baseCurrency: "EUR" });
    const { spaceId, jwt: bearer } = person;
    const job = reminderJob();
    const paths: string[] = [];
    try {
      const db = store.db;
      const accountId = uuid();
      await db.insert(accounts).values({
        id: accountId,
        spaceId,
        name: "Rent",
        kind: "checking",
        classification: "asset",
        currency: "EUR",
      });
      await setRecurringDetection(db, spaceId, "auto");
      const batch = await importRent(
        doors,
        bearer,
        spaceId,
        accountId,
        paths,
        ["2026-07-28", "2026-08-28", "2026-09-28"],
        asOf,
      );
      const read = async () => {
        const [series] = await db
          .select()
          .from(recurringSeries)
          .where(eq(recurringSeries.spaceId, spaceId));
        if (!series) throw new Error("Missing Recurring series");
        return series;
      };
      const initial = await read();
      expect(initial).toMatchObject({
        status: "mature",
        userConfirmed: false,
        nextExpected: "2026-10-28",
      });
      expect(initial.memberTransactionIds).toHaveLength(3);
      await db
        .update(recurringSeries)
        .set({ importance: "essential", userConfirmed: scenario === "confirmed" })
        .where(eq(recurringSeries.id, initial.id));
      const run = async () => {
        await job.run(spaceId, "2026-10-25T12:00Z");
        const bills = await db
          .select()
          .from(billOccurrences)
          .where(eq(billOccurrences.spaceId, spaceId));
        const notices = await db
          .select()
          .from(activities)
          .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "bill_due")));
        const emails = (await emailGroup(database, spaceId)).filter(
          (row) => row.type === "bill_due",
        );
        return {
          bills: bills.filter((bill) => bill.expectedDate === "2026-10-28").length,
          notices: notices.length,
          emails: emails.length,
          essential: await outstandingEssential(db, spaceId, initial.id, "2026-10-28"),
        };
      };
      const silent = { bills: 0, notices: 0, emails: 0, essential: false };
      const due = { bills: 1, notices: 1, emails: 1, essential: true };
      if (scenario === "exclude") {
        const [id] = initial.memberTransactionIds;
        if (!id) throw new Error("Missing payment");
        dataOf(
          await doors.confirmed("trpc", {
            bearer,
            procedure: "transactions.exclude",
            input: { ids: [id], excluded: true },
          }),
        );
        expect((await read()).memberTransactionIds).toHaveLength(2);
        expect(await run()).toEqual(silent);
        return;
      }
      const undoResult = dataOf(
        await doors.confirmed("trpc", {
          bearer,
          procedure: "imports.undo",
          input: { id: batch.id },
        }),
      );
      if (scenario === "confirmed") {
        const { softDeletedIds, keptForReview } = IMPORT_UNDONE.parse(undoResult);
        expect(softDeletedIds).toEqual([]);
        expect(keptForReview).toHaveLength(initial.memberTransactionIds.length);
        for (const id of initial.memberTransactionIds) {
          expect(keptForReview).toContainEqual({
            id,
            reason: "locked_fields",
            protectedBy: "recurring_membership",
          });
        }
        expect((await read()).memberTransactionIds).toEqual(initial.memberTransactionIds);
        dataOf(
          await doors.confirmed("trpc", {
            bearer,
            procedure: "transactions.exclude",
            input: { ids: initial.memberTransactionIds, excluded: true },
          }),
        );
      }
      expect((await read()).memberTransactionIds).toEqual([]);
      if (scenario === "undo") {
        expect(await run()).toEqual(silent);
        const [undo] = await db
          .select()
          .from(activities)
          .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "import_undone")));
        if (!undo) throw new Error("Missing Import Undo");
        dataOf(
          await doors.confirmed("trpc", {
            bearer,
            procedure: "activities.undo",
            input: { id: undo.id },
          }),
        );
        expect((await read()).memberTransactionIds).toEqual(initial.memberTransactionIds);
      }
      expect(await run()).toEqual(due);
      const email = (await emailGroup(database, spaceId)).find((row) => row.type === "bill_due");
      if (!email) throw new Error("Missing bill reminder");
      await db
        .update(deliveries)
        .set({ scheduledFor: sql`now()` })
        .where(eq(deliveries.id, email.id));
      const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-25T12:00Z"));
      const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "accept" }));
      try {
        await withPinnedDay(asOf, () =>
          send(email.id, (run) => asService(database, "read write", run), emailConfig),
        );
        expect(network).toHaveBeenCalledTimes(1);
        expect(String(network.mock.calls[0]?.[1]?.body)).toContain("A BILL IS DUE SOON");
      } finally {
        network.mockRestore();
        clock.mockRestore();
      }
    } finally {
      await removeImports(paths);
      await job.close();
      await person.user.drop();
      await doors.close();
      await database.$client.end();
    }
  },
);

test.each(["intact", "excluded", "restored"])(
  "[control:B20-ANNUAL] auto admits two canonical annual payments with the first payment %s",
  async (scenario) => {
    const database = openDatabase();
    const doors = await openFourDoors(database);
    const person = await doors.mintPerson("annual", { homeCountry: "DE", baseCurrency: "EUR" });
    const { spaceId, jwt: bearer } = person;
    const job = reminderJob();
    try {
      const db = store.db;
      const accountId = uuid();
      await setRecurringDetection(db, spaceId, "auto");
      await db.insert(accounts).values({
        id: accountId,
        spaceId,
        name: "Bills",
        kind: "checking",
        classification: "asset",
        currency: "EUR",
      });
      const first = uuid();
      const second = uuid();
      const payment = {
        accountId,
        spaceId,
        manual: true,
        displayName: "Annual insurance",
        currency: "EUR",
        amountMinor: -60_000,
      };
      await db.insert(transactions).values([
        { ...payment, id: first, status: "posted", bookedDate: "2024-10-28" },
        { ...payment, id: second, status: "posted", bookedDate: "2025-10-28" },
      ]);
      await detectSeries(db, spaceId, "2025-10-29", { transactionId: second });
      const [annual] = await db
        .update(recurringSeries)
        .set({ importance: "essential" })
        .where(eq(recurringSeries.primaryAccountId, accountId))
        .returning();
      if (!annual) throw new Error("Missing annual series");
      const dueDate = "2026-10-28";
      expect(annual).toMatchObject({
        cadence: "annual",
        status: "mature",
        userConfirmed: false,
        importance: "essential",
        nextExpected: dueDate,
        memberTransactionIds: [first, second],
      });
      const members = async () => {
        const [row] = await db
          .select({ ids: recurringSeries.memberTransactionIds })
          .from(recurringSeries)
          .where(eq(recurringSeries.id, annual.id));
        return row?.ids;
      };
      if (scenario !== "intact") {
        dataOf(
          await doors.confirmed("trpc", {
            bearer,
            procedure: "transactions.exclude",
            input: { ids: [first], excluded: true },
          }),
        );
        expect(await members()).toEqual([second]);
      }
      if (scenario === "restored") {
        dataOf(
          await doors.call("trpc", {
            bearer,
            procedure: "transactions.exclude",
            input: { ids: [first], excluded: false },
          }),
        );
        expect(await members()).toEqual([first, second]);
      }
      await job.run(spaceId, "2026-10-25T12:00Z");
      const bills = await db
        .select()
        .from(billOccurrences)
        .where(eq(billOccurrences.seriesId, annual.id))
        .orderBy(billOccurrences.expectedDate);
      const paid = { expectedDate: "2025-10-28", status: "paid", transactionId: second };
      const upcoming = { expectedDate: dueDate, status: "expected", transactionId: null };
      expect(bills).toMatchObject(scenario === "excluded" ? [paid] : [paid, upcoming]);
      const emails = (await emailGroup(database, spaceId)).filter((row) => row.type === "bill_due");
      const essential = await outstandingEssential(db, spaceId, annual.id, dueDate);
      const missed = (await detectSeries(db, spaceId, "2026-11-12", "daily")).filter(
        (event) => event.event === "series.missed" && event.payload.seriesId === annual.id,
      );
      expect({
        emails: emails.length,
        essential,
        missed: missed.length,
      }).toEqual(
        scenario === "excluded"
          ? { emails: 0, essential: false, missed: 0 }
          : { emails: 1, essential: true, missed: 1 },
      );
    } finally {
      await job.close();
      await person.user.drop();
      await doors.close();
      await database.$client.end();
    }
  },
);

test("[control:B20-OFF] detection off keeps confirmed and scheduled payments without admitting suggestions", () =>
  store.withRolledBackTransaction(async (db) => {
    const dueDate = "2026-10-28";
    await pendingPair(db, spaceId);
    const confirmed = await history(db, spaceId);
    await detectSeries(db, spaceId, asOf);
    const [series] = await db
      .update(recurringSeries)
      .set({ userConfirmed: true, importance: "essential" })
      .where(eq(recurringSeries.primaryAccountId, confirmed.accountId))
      .returning();
    if (!series) throw new Error("Missing confirmed series");
    const payment = { spaceId, expectedDate: dueDate, currency: "EUR", expectedMinor: 500 };
    const card = uuid(),
      loan = uuid();
    await db.insert(accounts).values([
      {
        id: card,
        spaceId,
        name: card,
        kind: "credit_card",
        classification: "liability",
        currency: "EUR",
      },
      { id: loan, spaceId, name: loan, kind: "loan", classification: "liability", currency: "EUR" },
    ]);
    await db.insert(billOccurrences).values([
      { ...payment, source: "manual" },
      { ...payment, source: "card_due", targetAccountId: card, cadence: "monthly" },
      { ...payment, source: "loan_payment", targetAccountId: loan, cadence: "monthly" },
    ]);
    await setRecurringDetection(db, spaceId, "off");
    const fresh = await history(db, spaceId);
    expect(await detectSeries(db, spaceId, asOf, "daily")).toEqual([]);
    expect(
      await db
        .select()
        .from(recurringSeries)
        .where(eq(recurringSeries.primaryAccountId, fresh.accountId)),
    ).toEqual([]);
    const sources: (typeof billOccurrences.$inferSelect)["source"][] = [
      "card_due",
      "invoice",
      "loan_payment",
      "manual",
      "series",
    ];
    const notices = await reminderEvents(db, spaceId, asOf);
    expect(notices.map((event) => event.payload.source).sort()).toEqual(sources);
    const bills = await expectedBills(db, spaceId, { dueDate });
    expect(bills.map((bill) => bill.source).sort()).toEqual(sources);
    expect(bills.find((bill) => bill.source === "series")?.seriesId).toBe(series.id);
    expect(await outstandingEssential(db, spaceId, series.id, dueDate)).toBe(true);
  }));

test("[control:B20-HISTORY-EVENTS] history records each transition once without replaying old notices", () =>
  store.withRolledBackTransaction(async (db) => {
    const { ids } = await history(db, spaceId);
    const last = ids.at(-1);
    if (!last) throw new Error("Missing payment");
    await db.update(transactions).set({ amountMinor: -600 }).where(eq(transactions.id, last));
    await setRecurringDetection(db, spaceId, "auto");
    const found = await detectSeries(db, spaceId, asOf);
    const detected = found.find(
      (e) =>
        e.event === "series.detected" &&
        Array.isArray(e.payload.evidenceIds) &&
        e.payload.evidenceIds.includes(last),
    );
    if (!detected) throw new Error("Missing detection");
    const forSeries = (e: typeof detected) => e.payload.seriesId === detected.payload.seriesId;
    expect(found.filter(forSeries).map((e) => e.event)).toEqual([
      "series.detected",
      "series.matured",
    ]);
    expect((await detectSeries(db, spaceId, asOf)).filter(forSeries)).toEqual([]);
  }));

test("an unrelated payment leaves a saved series untouched but still records a new miss", () =>
  store.withRolledBackTransaction(async (db) => {
    const { accountId } = await history(db, spaceId, "2009-06-01");
    const {
      ids: [transactionId],
    } = await history(db, spaceId, "2009-06-01", 1);
    if (!transactionId) throw new Error("Missing trigger");
    const run = (day: string) => detectSeries(db, spaceId, day, { transactionId });
    const read = async () => {
      const [row] = await db
        .select({
          id: recurringSeries.id,
          version: sql<string>`ctid::text`,
          status: recurringSeries.status,
        })
        .from(recurringSeries)
        .where(eq(recurringSeries.primaryAccountId, accountId));
      if (!row) throw new Error("Missing series");
      return row;
    };
    await run("2009-05-31");
    const saved = await read();
    expect(saved.status).toBe("mature");
    expect(await run("2009-05-31")).toEqual([]);
    expect(await read()).toEqual(saved);
    await run("2009-06-06");
    const events = await db
      .select({ kind: recurringEvents.kind })
      .from(recurringEvents)
      .where(eq(recurringEvents.seriesId, saved.id))
      .orderBy(recurringEvents.at);
    expect(events.map(({ kind }) => kind)).toEqual(["matured", "missed"]);
    expect((await run("2009-06-20")).map(({ event }) => event)).toEqual(["series.tombstoned"]);
    expect((await read()).status).toBe("tombstoned");
  }));

test("recurring history batches Transfer destinations and skips the lookup without Transfers", () =>
  store.withRolledBackTransaction(async (db) => {
    const date = "2009-06-01";
    const {
      ids: [first, second, pending, unpaired],
    } = await history(db, spaceId, date, 4);
    if (!first || !second || !pending || !unpaired) throw new Error("Missing debits");
    const read = () => store.countStatements(() => recurringHistory(db, spaceId, date));
    const { result: plain, plans } = await store.capturePlans(db, read);
    expect(plain.statements).toBe(1);
    expect(plans.join(" ")).toContain('"Relation Name": "transactions"');
    expect(plans.join(" ")).not.toContain('"Parent Relationship": "SubPlan"');
    expect(plain.result.find((row) => row.id === unpaired)?.destination).toBeNull();

    const pair = async (outflowTxnId: string, status: "posted" | "pending") => {
      const {
        accountId,
        ids: [inflowTxnId],
      } = await history(db, spaceId, date, 1);
      if (!inflowTxnId) throw new Error("Missing credit");
      const transferId = uuid();
      const kind = "transfer";
      await db
        .update(transactions)
        .set({ transferId, kind })
        .where(eq(transactions.id, outflowTxnId));
      await db
        .update(transactions)
        .set({ transferId, kind, amountMinor: 500, status })
        .where(eq(transactions.id, inflowTxnId));
      await db.insert(transfers).values({
        id: transferId,
        spaceId,
        kind,
        outflowTxnId,
        inflowTxnId,
        status: "confirmed",
        score: "1",
      });
      return { accountId, inflowTxnId };
    };
    const firstCredit = await pair(first, "posted");
    const secondCredit = await pair(second, "posted");
    const pendingCredit = await pair(pending, "pending");
    const { result, statements } = await read();
    const destinations = new Map(result.map((row) => [row.id, row.destination]));
    expect(destinations.get(first)).toBe(firstCredit.accountId);
    expect(destinations.get(second)).toBe(secondCredit.accountId);
    expect(destinations.get(pending)).toBeNull();
    expect(destinations.get(unpaired)).toBeNull();
    expect(destinations.get(firstCredit.inflowTxnId)).toBeNull();
    expect(destinations.get(secondCredit.inflowTxnId)).toBeNull();
    expect(destinations.has(pendingCredit.inflowTxnId)).toBe(false);
    expect(statements).toBe(2);
  }));

test.each(["live", "import"] as const)(
  "[control:B20-TRANSFER] the %s credit completes a loan payment with one debit as evidence",
  async (source) => {
    const database = openDatabase();
    const person = await mintUser(`loan-${uuid()}@sumdoor.localhost`);
    try {
      const spaceId = await spaceIdOf(database, person.id);
      const payer = uuid(),
        second = uuid(),
        loan = uuid();
      const batch = source === "import" ? uuid() : null;
      const debits: string[] = [];
      const pair = async (db: Db, month: number) => {
        const outflowTxnId = uuid(),
          inflowTxnId = uuid(),
          transferId = uuid();
        const amount = month === 4 ? 600 : 500;
        const payment = {
          spaceId,
          transferId,
          kind: "loan_payment",
          status: "posted",
          currency: "EUR",
        } as const;
        await db.insert(transactions).values([
          {
            ...payment,
            id: outflowTxnId,
            accountId: month === 4 ? second : payer,
            bookedDate: `2026-0${month}-10`,
            amountMinor: -amount,
          },
          {
            ...payment,
            id: inflowTxnId,
            accountId: loan,
            importBatchId: batch,
            bookedDate: `2026-0${month}-11`,
            amountMinor: amount,
          },
        ]);
        await db.insert(transfers).values({
          id: transferId,
          spaceId,
          outflowTxnId,
          inflowTxnId,
          kind: "loan_payment",
          status: "confirmed",
          score: "1",
        });
        debits.push(outflowTxnId);
        return inflowTxnId;
      };
      const third = await asService(database, "read write", async (db) => {
        await setRecurringDetection(db, spaceId, "auto");
        await db.insert(accounts).values(
          [payer, second, loan].map((id) => ({
            id,
            spaceId,
            name: id,
            currency: "EUR",
            ...(id === loan
              ? ({ kind: "loan", classification: "liability" } as const)
              : ({ kind: "checking", classification: "asset" } as const)),
          })),
        );
        if (batch)
          await db.insert(importBatches).values({
            id: batch,
            spaceId,
            accountId: loan,
            source: "csv",
            fileSha256: "f".repeat(64),
            signage: "outflow_negative",
            rowCount: 3,
            status: "completed",
          });
        await pair(db, 1);
        await pair(db, 2);
        return pair(db, 3);
      });
      const run = (asOf: string, trigger: { transactionId: string } | { importBatchId: string }) =>
        createRecordedTransaction<Transaction>({
          correlationId: uuid(),
          transact: (work) => asService(database, "read write", work),
        })(async (db, record) => {
          const events = await detectSeries(db, spaceId, asOf, trigger);
          record(spaceId, events);
          return events.map((e) => e.event);
        });
      const read = () =>
        asService(database, "read only", (db) =>
          db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
        );
      const trigger = batch ? { importBatchId: batch } : { transactionId: third };
      expect(await run("2026-03-11", trigger)).toEqual([
        "bill.paid",
        "series.detected",
        "series.matured",
      ]);
      expect(await run("2026-03-11", trigger)).toEqual([]);
      expect(await read()).toMatchObject([
        {
          status: "mature",
          targetAccountId: loan,
          primaryAccountId: payer,
          memberTransactionIds: debits,
        },
      ]);
      const projected = (asOf: string) =>
        asService(database, "read only", (db) =>
          recurringProjection(db, spaceId, { asOf, from: "2026-04-01", to: "2026-04-30" }, [
            {
              spaceId,
              targetAccountId: loan,
              payingAccountId: payer,
              cadence: "monthly",
              dueDate: "2026-04-10",
              source: "loan_payment",
              importance: "essential",
              currency: "EUR",
              amountMinor: 500n,
            },
          ]),
        );
      expect((await projected("2026-03-11")).rows).toMatchObject([
        { targetAccountId: loan, payingAccountId: payer, cashMinor: -500 },
      ]);
      if (batch) return;
      const fourth = await asService(database, "read write", (db) => pair(db, 4));
      const changes = ["series.amount_changed", "series.account_changed"];
      expect(await run("2026-04-11", { transactionId: fourth })).toEqual(["bill.paid", ...changes]);
      await run("2026-04-11", { transactionId: fourth });
      const debit = debits.at(-1);
      if (!debit) throw new Error("Missing loan payment");
      expect(await run("2026-04-11", { transactionId: debit })).toEqual(changes);
      const paid = await asService(database, "read only", (db) =>
        db
          .select({ payload: activities.payload })
          .from(activities)
          .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "bill_paid"))),
      );
      expect(paid).toHaveLength(2);
      expect(paid).toEqual(
        expect.arrayContaining(
          [debits[2], debit].map((transactionId) => ({
            payload: expect.objectContaining({ transactionId }),
          })),
        ),
      );
      expect((await projected("2026-04-11")).rows).toMatchObject([
        { targetAccountId: loan, payingAccountId: second, transactionId: debit, cashMinor: null },
      ]);
      await asService(database, "read write", (db) => setRecurringDetection(db, spaceId, "off"));
      expect((await projected("2026-04-11")).rows).toMatchObject([
        { source: "loan_payment", seriesId: null, transactionId: debit, cashMinor: null },
      ]);
      expect(await read()).toMatchObject([
        {
          targetAccountId: loan,
          primaryAccountId: second,
          expectedMinor: 600,
          memberTransactionIds: debits,
        },
      ]);
      expect(
        await asService(database, "read only", (db) =>
          db
            .select({ type: activities.type })
            .from(activities)
            .where(and(eq(activities.spaceId, spaceId), eq(activities.band, "notify")))
            .orderBy(activities.type),
        ),
      ).toEqual([{ type: "series_account_changed" }, { type: "series_amount_changed" }]);
    } finally {
      await person.drop();
      await database.$client.end();
    }
  },
);

test("[control:B20-MISS] only an unresolved essential bill can produce a missed payment notice", () =>
  store.withRolledBackTransaction(async (db) => {
    const { accountId } = await history(db, spaceId);
    await db
      .update(transactions)
      .set({ authorizedDate: sql`${transactions.authorizedDate} - 8` })
      .where(eq(transactions.accountId, accountId));
    await setRecurringDetection(db, spaceId, "auto");
    await detectSeries(db, spaceId, "2026-10-17");
    await reminderEvents(db, spaceId, "2026-10-17");
    const [row] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.primaryAccountId, accountId));
    if (!row) throw new Error("Missing series");
    const missed = async () =>
      (await detectSeries(db, spaceId, asOf, "daily")).filter(
        (event) => event.event === "series.missed" && event.payload.seriesId === row.id,
      );
    expect(await missed()).toEqual([]);
    await db
      .update(recurringSeries)
      .set({ importance: "essential" })
      .where(eq(recurringSeries.id, row.id));
    expect(await missed()).toMatchObject([{ keyParts: [row.id, "2026-10-20"] }]);
    for (const status of ["skipped", "paid"] as const) {
      await db.update(billOccurrences).set({ status }).where(eq(billOccurrences.seriesId, row.id));
      expect(await missed()).toEqual([]);
    }
  }));

test("[control:B20-FALLBACK] rollback drops detection and a committed source runs inline before reminders", async () => {
  const database = openDatabase();
  const person = await mintUser(`recurring-${uuid()}@sumdoor.localhost`);
  try {
    const spaceId = await spaceIdOf(database, person.id);
    const dispatcher = createJobDispatcher({ database, env: { NODE_ENV: "test" } });
    const { ids } = await asService(database, "read write", async (db) => {
      await setRecurringDetection(db, spaceId, "auto");
      return history(db, spaceId);
    });
    const transactionId = ids.at(-1);
    const read = () =>
      asService(database, "read only", (db) =>
        db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, spaceId)),
      );
    const trigger = (rollback: boolean) =>
      withAfterCommitWindow(async (after) => {
        dispatcher.triggerAfterCommit(after, "recurring.detect", { spaceId, transactionId });
        expect(await read()).toEqual([]);
        if (rollback) throw new Error("rollback");
      });
    await withPinnedDay(asOf, async () => {
      await expect(trigger(true)).rejects.toThrow("rollback");
      expect(await trigger(false)).toMatchObject([{ mode: "inline", taskId: "recurring.detect" }]);
      expect(await read()).toMatchObject([{ status: "mature", nextExpected: "2026-10-28" }]);
      await dispatcher.dispatchNow("recurring.remind_space", { spaceId });
      await dispatcher.dispatchNow("recurring.remind_space", { spaceId });
      expect(
        await asService(database, "read only", (db) =>
          db
            .select()
            .from(billOccurrences)
            .where(eq(billOccurrences.spaceId, spaceId))
            .orderBy(billOccurrences.expectedDate),
        ),
      ).toMatchObject([
        { source: "series", expectedDate: "2026-09-28", status: "paid", transactionId },
        { source: "series", expectedDate: "2026-10-28", status: "expected", transactionId: null },
      ]);
    });
  } finally {
    await person.drop();
    await database.$client.end();
  }
});

async function pendingPair(db: Db, spaceId: string, dueDate = "2026-10-28") {
  await setRecurringDetection(db, spaceId, "auto");
  await history(db, spaceId, dueDate);
  await pendingInvoice(db, spaceId, dueDate);
}

async function pendingInvoice(db: Db, spaceId: string, dueDate: string) {
  const inboxItemId = uuid();
  await db.insert(inboxItems).values({
    id: inboxItemId,
    spaceId,
    source: "upload",
    type: "invoice",
    status: "pending",
    dueDate,
    filePaths: [spaceId + "/inbox/" + inboxItemId],
  });
  await db.insert(billOccurrences).values({
    inboxItemId,
    spaceId,
    source: "invoice",
    expectedDate: dueDate,
  });
}

function reminderJob(wait?: JobChildWaiter) {
  const database = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
  const correlationId = uuid();
  const unexpected = async () => {
    throw new Error("Unexpected external call");
  };
  const ctx = createGuardedExplicitContext<Transaction>({
    correlationId,
    signal: new AbortController().signal,
    log: { info() {}, error() {} },
    runTransaction: createRecordedTransaction<Transaction>({
      correlationId,
      transact: (work) => database.transaction(work),
    }),
    triggerTask: unexpected,
    triggerChildrenAndWait: wait ?? unexpected,
    callApi: unexpected,
  });
  return {
    fanOut: () => remind({}, ctx),
    correlationId,
    run: (spaceId: string, time: string) =>
      remindSpace(
        { spaceId },
        ctx,
        createToday({ env: {}, now: () => new Date(time), onIgnoredPin() {} }),
      ),
    close: () => database.$client.end(),
  };
}

test("[control:B20-FANOUT] replay sends one ID per Space and surfaces a failed child", async () => {
  const database = openDatabase();
  const person = await mintUser(`fanout-${uuid()}@sumdoor.localhost`);
  const invalid = await mintUser(`zone-${uuid()}@sumdoor.localhost`);
  const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-25T00:00Z"));
  const children: ChildSpec[] = [];
  const job = reminderJob(async (batch) => {
    children.push(...batch);
    return {
      outcomes: batch.map(({ entityId }) => ({ entityId, ok: false, error: "unavailable" })),
      failedEntityIds: batch.map(({ entityId }) => entityId),
    };
  });
  try {
    const assigned = await spaceIdOf(database, person.id);
    const other = await spaceIdOf(database, invalid.id);
    await database.transaction(async (db) => {
      await db.execute(rlsContextStatement(userPrincipal(invalid.id, other)));
      await db.update(users).set({ timezone: "Invalid/Zone" }).where(eq(users.id, invalid.id));
    });
    await asService(database, "read write", async (db) => {
      await pendingPair(db, assigned);
      await pendingPair(db, other);
      await detectSeries(db, assigned, asOf);
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      children.length = 0;
      await expect(job.fanOut()).rejects.toThrow(assigned);
      expect(children.filter(({ entityId }) => entityId === assigned)).toEqual([
        {
          id: "recurring.remind_space",
          entityId: assigned,
          payload: { spaceId: assigned },
          idempotencyKey: `recurring.remind_space:${assigned}:${job.correlationId}`,
        },
      ]);
    }
  } finally {
    clock.mockRestore();
    await job.close();
    await invalid.drop();
    await person.drop();
    await database.$client.end();
  }
});

test.each([
  { zone: "Atlantic/Azores", day: "2026-03-29", tick: "2026-03-29T01:00Z" },
  { zone: "Atlantic/Azores", day: "2026-01-29", tick: "2026-01-29T01:00Z" },
  { zone: "Pacific/Auckland", day: "2026-03-29", tick: "2026-03-28T11:00Z" },
  { zone: "America/Los_Angeles", day: "2026-03-29", tick: "2026-03-29T07:00Z" },
  { zone: "America/New_York", day: "2026-03-29", tick: "2026-03-29T04:00Z" },
  { zone: "Asia/Kathmandu", day: "2026-03-29", tick: "2026-03-28T19:00Z" },
])("[control:B20-LOCAL] first hourly tick in $zone on $day", async ({ zone, day, tick }) => {
  const database = openDatabase();
  const person = await mintUser(`clock-${uuid()}@sumdoor.localhost`);
  const clock = spyOn(Date, "now");
  const children: ChildSpec[] = [];
  const job = reminderJob(async (batch) => {
    children.push(...batch);
    return { outcomes: [], failedEntityIds: [] };
  });
  try {
    const home = await spaceIdOf(database, person.id);
    await database.transaction(async (db) => {
      await db.execute(rlsContextStatement(userPrincipal(person.id, home)));
      await db.update(users).set({ timezone: zone }).where(eq(users.id, person.id));
    });
    const date = Temporal.PlainDate.from(day);
    await asService(database, "read write", async (db) => {
      await pendingPair(db, home, date.add({ days: 3 }).toString());
      const late = await history(db, home, date.subtract({ days: 5 }).toString());
      await detectSeries(db, home, date.subtract({ days: 1 }).toString());
      await db
        .update(recurringSeries)
        .set({ importance: "essential" })
        .where(eq(recurringSeries.primaryAccountId, late.accountId));
    });
    const first = Temporal.Instant.from(tick);
    const times: string[] = [];
    const spring = zone === "Atlantic/Azores" && day === "2026-03-29";
    for (let hour = spring ? -25 : -1; hour <= (spring ? 48 : 24); hour++) {
      const at = first.add({ hours: hour });
      clock.mockReturnValue(at.epochMilliseconds);
      children.length = 0;
      await job.fanOut();
      for (const child of children) {
        if (child.entityId === home) times.push(at.toString());
      }
    }
    expect(times).toEqual(
      (spring ? [-24, 0, 23, 47] : [0, 24]).map((hours) => first.add({ hours }).toString()),
    );
    for (const hours of [0, 0, 1, 12, 22]) {
      const at = first.add({ hours });
      clock.mockReturnValue(at.epochMilliseconds);
      await job.run(home, at.toString());
    }
    const notices = await asService(database, "read only", (db) =>
      db
        .select({ id: deliveries.id, type: activities.type, reason: deliveries.reason })
        .from(deliveries)
        .innerJoin(activities, eq(activities.id, deliveries.activityId))
        .where(and(eq(deliveries.spaceId, home), eq(deliveries.channel, "email")))
        .orderBy(activities.type),
    );
    expect(notices.map((r) => r.type)).toEqual(["bill_due", "invoice_due", "series_missed"]);
    const miss = notices.find((r) => r.type === "series_missed");
    if (!miss) throw new Error("Missing essential bill notice");
    expect(miss.reason).toBe("quiet_hours");
    if (zone !== "Atlantic/Azores") return;
    await asService(database, "read write", async (db) => {
      if (spring)
        await db
          .update(recurringSeries)
          .set({ importance: "subscription" })
          .where(eq(recurringSeries.spaceId, home));
      await db
        .update(deliveries)
        .set({ scheduledFor: sql`now()` })
        .where(eq(deliveries.id, miss.id));
    });
    clock.mockReturnValue(first.add({ hours: 9 }).epochMilliseconds);
    const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "accept" }));
    try {
      await send(miss.id, (run) => asService(database, "read write", run), emailConfig);
      const [result] = await asService(database, "read only", (db) =>
        db.select().from(deliveries).where(eq(deliveries.id, miss.id)),
      );
      expect(result).toMatchObject(
        spring ? { status: "skipped", reason: "resolved" } : { status: "sent" },
      );
      expect(network).toHaveBeenCalledTimes(spring ? 0 : 1);
    } finally {
      network.mockRestore();
    }
  } finally {
    clock.mockRestore();
    await job.close();
    await person.drop();
    await database.$client.end();
  }
});

function emailGroup(database: ReturnType<typeof openDatabase>, spaceId: string) {
  return asService(database, "read only", (db) =>
    db
      .select({
        id: deliveries.id,
        type: activities.type,
        reason: deliveries.reason,
        status: deliveries.status,
        attempts: deliveries.attempts,
        leader: deliveries.combinedIntoId,
        key: deliveries.combineKey,
      })
      .from(deliveries)
      .innerJoin(activities, eq(deliveries.activityId, activities.id))
      .where(and(eq(deliveries.spaceId, spaceId), eq(deliveries.channel, "email")))
      .orderBy(deliveries.id),
  );
}

test.each([
  "both",
  "paid",
  "skipped",
  "rescheduled",
  "muted",
  "all",
  "expired",
  "off",
  "confirmed_off",
  "dismissed",
  "tombstoned",
] as const)(
  "[control:B20-DELIVERY] local midnight, replay and quiet hours with %s",
  async (scenario) => {
    const database = openDatabase();
    const person = await mintUser(`due-${uuid()}@sumdoor.localhost`);
    const job = reminderJob();
    const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-24T23:00Z"));
    const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "accept" }));
    try {
      const spaceId = await spaceIdOf(database, person.id);
      await database.transaction(async (db) => {
        await db.execute(rlsContextStatement(userPrincipal(person.id, spaceId)));
        await db.update(users).set({ timezone: "Europe/London" }).where(eq(users.id, person.id));
      });
      await asService(database, "read write", async (db) => {
        await pendingPair(db, spaceId);
        if (scenario === "confirmed_off") {
          await detectSeries(db, spaceId, asOf);
          await db
            .update(recurringSeries)
            .set({ userConfirmed: true })
            .where(eq(recurringSeries.spaceId, spaceId));
          await db.insert(billOccurrences).values({
            spaceId,
            source: "manual",
            expectedDate: "2026-10-28",
            currency: "EUR",
            expectedMinor: 500,
          });
          await setRecurringDetection(db, spaceId, "off");
        }
      });
      const group = () => emailGroup(database, spaceId);
      await job.run(spaceId, "2026-10-24T22:59:59Z");
      expect(await group()).toEqual([]);
      await job.run(spaceId, "2026-10-24T23:00:00Z");
      const held = await group();
      expect(held.map((r) => r.type).sort()).toEqual(
        scenario === "confirmed_off"
          ? ["bill_due", "bill_due", "invoice_due"]
          : ["bill_due", "invoice_due"],
      );
      const leader = held.find((row) => !row.leader);
      if (!leader) throw new Error("Missing leader");
      expect(leader).toMatchObject({
        reason: "quiet_hours",
        status: "held",
        key: "bills:2026-10-28",
      });
      expect(held.find((row) => row.leader)?.leader).toBe(leader.id);
      await job.run(spaceId, "2026-10-24T23:01:00Z");
      expect(await group()).toEqual(held);
      const attempt = () =>
        send(leader.id, (run) => asService(database, "read write", run), emailConfig);
      await asService(database, "read write", (db) =>
        db
          .update(deliveries)
          .set({ scheduledFor: sql`now()` })
          .where(eq(deliveries.id, leader.id)),
      );
      await attempt();
      expect(network).not.toHaveBeenCalled();
      await asService(database, "read write", async (db) => {
        const source = leader.type === "invoice_due" ? "invoice" : "series";
        const target = and(
          eq(billOccurrences.spaceId, spaceId),
          eq(billOccurrences.source, source),
          eq(billOccurrences.expectedDate, "2026-10-28"),
        );
        switch (scenario) {
          case "paid":
          case "skipped":
            await db.update(billOccurrences).set({ status: scenario }).where(target);
            break;
          case "rescheduled":
            await db.update(billOccurrences).set({ expectedDate: "2026-10-29" }).where(target);
            break;
          case "off":
            await setRecurringDetection(db, spaceId, "off");
            break;
          case "dismissed": {
            const [row] = await db
              .select()
              .from(recurringSeries)
              .where(eq(recurringSeries.spaceId, spaceId));
            if (!row) throw new Error("Missing series");
            await db.insert(recurringRejections).values({
              spaceId,
              direction: row.direction,
              currency: row.currency,
              merchantId: row.merchantId,
              matchRule: row.matchRule,
              evidenceIds: row.evidenceIds,
              memberTransactionIds: row.memberTransactionIds,
            });
            break;
          }
          case "tombstoned":
          case "all":
          case "muted":
            await db
              .update(recurringSeries)
              .set({ status: scenario === "tombstoned" ? "tombstoned" : "muted" })
              .where(eq(recurringSeries.spaceId, spaceId));
            if (scenario === "all")
              await db
                .update(billOccurrences)
                .set({ status: "skipped" })
                .where(
                  and(eq(billOccurrences.spaceId, spaceId), eq(billOccurrences.source, "invoice")),
                );
            break;
          case "expired":
          case "confirmed_off":
          case "both":
            break;
          default: {
            const unhandled: never = scenario;
            return unhandled;
          }
        }
        await db
          .update(deliveries)
          .set({ scheduledFor: sql`now()` })
          .where(eq(deliveries.id, leader.id));
      });
      clock.mockReturnValue(Date.parse("2026-10-25T07:00Z"));
      await withPinnedDay(scenario === "expired" ? "2026-10-29" : asOf, async () => {
        await attempt();
        await attempt();
      });
      const finished = (await group()).find((r) => r.id === leader.id);
      if (scenario === "all" || scenario === "expired") {
        expect(finished).toMatchObject({ status: "skipped", reason: "resolved" });
        expect(network).not.toHaveBeenCalled();
        return;
      }
      expect(finished?.status).toBe("sent");
      expect(network).toHaveBeenCalledTimes(1);
      const request = network.mock.calls[0]?.[1];
      expect(new Headers(request?.headers).get("Idempotency-Key")).toBe(leader.id);
      const mail = z
        .object({
          text: z.string(),
          subject: z.string(),
          headers: z.record(z.string(), z.string()),
        })
        .parse(JSON.parse(String(request?.body)));
      expect(mail.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(mail.subject).toBe("You have payments due soon");
      const seriesGone =
        scenario === "off" ||
        scenario === "muted" ||
        scenario === "dismissed" ||
        scenario === "tombstoned";
      expect(mail.text.includes("A BILL IS DUE SOON")).toBe(
        scenario === "both" ||
          scenario === "confirmed_off" ||
          (!seriesGone && leader.type !== "bill_due"),
      );
      expect(mail.text.includes("AN INVOICE IS DUE SOON")).toBe(
        scenario === "both" ||
          scenario === "confirmed_off" ||
          seriesGone ||
          leader.type !== "invoice_due",
      );
      if (scenario === "confirmed_off")
        expect(mail.text.match(/A BILL IS DUE SOON/g)).toHaveLength(2);
      expect(mail.text).not.toContain(spaceId);
      expect(mail.text).not.toContain("500");
    } finally {
      clock.mockRestore();
      network.mockRestore();
      await job.close();
      await person.drop();
      await database.$client.end();
    }
  },
);

test.each(["unsubscribe", "disable combined bill", "pause"] as const)(
  "[control:B20-PERMISSION] skip the whole retry after a 503 and %s",
  async (change) => {
    const database = openDatabase();
    const person = await mintUser(`permission-${uuid()}@sumdoor.localhost`);
    const job = reminderJob();
    const noon = "2026-10-25T12:00Z";
    const clock = spyOn(Date, "now").mockReturnValue(Date.parse(noon));
    const network = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValue(Response.json({ id: "unexpected" }));
    try {
      const spaceId = await spaceIdOf(database, person.id);
      const combined = change === "disable combined bill";
      if (combined) {
        await asService(database, "read write", (db) => pendingInvoice(db, spaceId, "2026-10-28"));
        await job.run(spaceId, noon);
      }
      await asService(database, "read write", (db) =>
        db.insert(billOccurrences).values({
          spaceId,
          source: "manual",
          expectedDate: "2026-10-28",
          currency: "EUR",
          expectedMinor: 500,
        }),
      );
      await job.run(spaceId, noon);
      const group = () => emailGroup(database, spaceId);
      const held = await group();
      const leader = held.find((row) => !row.leader);
      if (!leader) throw new Error("Missing leader");
      expect(leader.type).toBe(combined ? "invoice_due" : "bill_due");
      await asService(database, "read write", (db) =>
        db
          .update(deliveries)
          .set({ scheduledFor: sql`now()` })
          .where(eq(deliveries.id, leader.id)),
      );
      const attempt = () =>
        withPinnedDay(asOf, () =>
          send(leader.id, (run) => asService(database, "read write", run), emailConfig),
        );
      await expect(attempt()).rejects.toThrow("Service unavailable");
      const frozen = await group();
      expect(frozen.find((row) => row.id === leader.id)).toMatchObject({
        status: "pending",
        attempts: 1,
      });
      if (combined)
        expect(frozen.find((row) => row.type === "bill_due")).toMatchObject({
          status: "combined",
          leader: leader.id,
        });
      await asService(database, "read write", async (db) => {
        if (change === "pause") {
          const email_paused = { reason: "complained", at: "2026-10-25T12:01:00Z" };
          await db
            .update(spaces)
            .set({ settings: { notifications: { email_paused } } })
            .where(eq(spaces.id, spaceId));
        } else {
          await applyEmailAction(db, { v: 1, spaceId, types: ["bill_due"] }, "unsubscribe");
        }
      });
      await attempt();
      expect(network).toHaveBeenCalledTimes(1);
      const finished = await group();
      expect(finished.find((row) => row.id === leader.id)).toMatchObject({
        status: "skipped",
        reason: change === "pause" ? "paused" : "setting_off",
        attempts: 1,
      });
      expect(finished.filter((row) => row.id !== leader.id)).toEqual(
        frozen.filter((row) => row.id !== leader.id),
      );
    } finally {
      network.mockRestore();
      clock.mockRestore();
      await job.close();
      await person.drop();
      await database.$client.end();
    }
  },
);

test.each(["neither", "series", "invoice"] as const)(
  "[control:B20-RETRY] retry keeps the first request after paying %s during quiet hours",
  async (paid) => {
    const database = openDatabase();
    const person = await mintUser(`retry-${uuid()}@sumdoor.localhost`);
    const job = reminderJob();
    const midnight = "2026-10-25T00:00Z";
    const clock = spyOn(Date, "now").mockReturnValue(Date.parse(midnight));
    const network = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValue(Response.json({ id: "accept" }));
    try {
      const spaceId = await spaceIdOf(database, person.id);
      await asService(database, "read write", async (db) => {
        await setRecurringDetection(db, spaceId, "auto");
        await history(db, spaceId);
      });
      await job.run(spaceId, midnight);
      await asService(database, "read write", (db) => pendingInvoice(db, spaceId, "2026-10-28"));
      await job.run(spaceId, midnight);
      const group = () => emailGroup(database, spaceId);
      const held = await group();
      const leader = held.find((row) => row.type === "bill_due");
      if (!leader) throw new Error("Missing bill");
      expect(leader).toMatchObject({ status: "held", reason: "quiet_hours", attempts: 0 });
      expect(held.find((row) => row.type === "invoice_due")?.leader).toBe(leader.id);
      const pay = (source: "series" | "invoice") =>
        asService(database, "read write", (db) =>
          db
            .update(billOccurrences)
            .set({ status: "paid" })
            .where(
              and(
                eq(billOccurrences.spaceId, spaceId),
                eq(billOccurrences.source, source),
                eq(billOccurrences.expectedDate, "2026-10-28"),
              ),
            ),
        );
      if (paid !== "neither") await pay(paid);
      clock.mockReturnValue(Date.parse("2026-10-25T12:00Z"));
      await asService(database, "read write", (db) =>
        db
          .update(deliveries)
          .set({ scheduledFor: sql`now()` })
          .where(eq(deliveries.id, leader.id)),
      );
      const attempt = () =>
        withPinnedDay(asOf, () =>
          send(leader.id, (run) => asService(database, "read write", run), emailConfig),
        );
      await expect(attempt()).rejects.toThrow("Service unavailable");
      const first = network.mock.calls[0]?.[1];
      expect(new Headers(first?.headers).get("Idempotency-Key")).toBe(leader.id);
      const mail = z
        .object({
          subject: z.literal("You have payments due soon"),
          text: z.string(),
          html: z.string().min(1),
          headers: z.object({
            "List-Unsubscribe": z.string().min(1),
            "List-Unsubscribe-Post": z.literal("List-Unsubscribe=One-Click"),
          }),
        })
        .parse(JSON.parse(String(first?.body)));
      expect(mail.text.includes("A BILL IS DUE SOON")).toBe(paid !== "series");
      expect(mail.text.includes("AN INVOICE IS DUE SOON")).toBe(paid !== "invoice");
      await pay(paid === "series" ? "invoice" : "series");
      await attempt();
      expect(network).toHaveBeenCalledTimes(2);
      const retry = network.mock.calls[1]?.[1];
      expect(new Headers(retry?.headers).get("Idempotency-Key")).toBe(leader.id);
      expect(retry?.body).toBe(first?.body);
      const finished = await group();
      expect(finished.find((row) => row.id === leader.id)).toMatchObject({
        type: paid === "series" ? "invoice_due" : "bill_due",
        status: "sent",
        attempts: 2,
      });
      expect(finished.find((row) => row.id !== leader.id)).toMatchObject(
        paid === "neither"
          ? { status: "combined", leader: leader.id, type: "invoice_due" }
          : {
              status: "skipped",
              reason: "resolved",
              leader: null,
              type: paid === "series" ? "bill_due" : "invoice_due",
            },
      );
    } finally {
      network.mockRestore();
      clock.mockRestore();
      await job.close();
      await person.drop();
      await database.$client.end();
    }
  },
);

test("[control:B20-CADENCE] a new Category hint moves the next instalment past the off months", () =>
  store.withRolledBackTransaction(async (db) => {
    const { accountId } = await history(db, spaceId, "2026-02-01", 10);
    await setRecurringDetection(db, spaceId, "auto");
    const date = "2026-01-29";
    await detectSeries(db, spaceId, date);
    const read = async () =>
      (
        await db
          .select()
          .from(recurringSeries)
          .where(eq(recurringSeries.primaryAccountId, accountId))
      )[0];
    const row = await read();
    if (!row) throw new Error("Missing monthly payments");
    expect(row.nextExpected).toBe("2026-02-01");
    expect(row.memberTransactionIds).toHaveLength(10);
    const [tax] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.slug, "council-tax"), isNull(categories.spaceId)));
    if (!tax) throw new Error("Missing Council tax Category");
    await db
      .update(transactions)
      .set({ categoryId: tax.id })
      .where(eq(transactions.accountId, accountId));
    await detectSeries(db, spaceId, date, "daily");
    const notices = await reminderEvents(db, spaceId, date);
    const occurrences = await db
      .select()
      .from(billOccurrences)
      .where(eq(billOccurrences.seriesId, row.id));
    expect({
      next: (await read())?.nextExpected,
      notices: notices.filter((e) => occurrences.some((b) => b.id === e.payload.occurrenceId))
        .length,
    }).toEqual({ next: "2026-04-01", notices: 0 });
    await db
      .update(recurringSeries)
      .set({ nextExpected: "2026-04-03" })
      .where(eq(recurringSeries.id, row.id));
    await detectSeries(db, spaceId, date, "daily");
    expect((await read())?.nextExpected).toBe("2026-04-03");
    await db
      .update(transactions)
      .set({ categoryId: null })
      .where(eq(transactions.accountId, accountId));
    await detectSeries(db, spaceId, date, "daily");
    expect((await read())?.nextExpected).toBe("2026-02-01");
  }));

test.each(["2026-10-28", "2026-10-30"])(
  "[control:B20-MUTED] a muted monthly bill due on %s stays silent through expiry and replay",
  async (nextExpected) => {
    const database = openDatabase();
    const person = await mintUser(`muted-${uuid()}@sumdoor.localhost`);
    const job = reminderJob();
    try {
      const home = await spaceIdOf(database, person.id);
      const id = await asService(database, "read write", async (db) => {
        const { accountId } = await history(db, home);
        await setRecurringDetection(db, home, "auto");
        await detectSeries(db, home, asOf);
        const [row] = await db
          .select()
          .from(recurringSeries)
          .where(eq(recurringSeries.primaryAccountId, accountId));
        if (!row) throw new Error("Missing monthly bill");
        expect(row).toMatchObject({ status: "mature", nextExpected: "2026-10-28" });
        await db
          .update(recurringSeries)
          .set({ status: "muted", importance: "essential", userConfirmed: true, nextExpected })
          .where(eq(recurringSeries.id, row.id));
        return row.id;
      });
      const due = Temporal.PlainDate.from(nextExpected);
      for (const day of [
        due.subtract({ days: 3 }),
        due.add({ days: 5 }),
        "2027-02-01",
        "2027-02-01",
      ])
        await job.run(home, `${day}T09:00Z`);
      await asService(database, "read only", async (db) => {
        const [series] = await db
          .select({ status: recurringSeries.status, nextExpected: recurringSeries.nextExpected })
          .from(recurringSeries)
          .where(eq(recurringSeries.id, id));
        const events = await db
          .select({ kind: recurringEvents.kind })
          .from(recurringEvents)
          .where(eq(recurringEvents.seriesId, id))
          .orderBy(recurringEvents.at);
        const recorded = await db
          .select({ type: activities.type })
          .from(activities)
          .where(
            and(eq(activities.spaceId, home), eq(activities.correlationId, job.correlationId)),
          );
        const notices = await db
          .select({ channel: deliveries.channel })
          .from(deliveries)
          .where(eq(deliveries.spaceId, home));
        expect({ series, events, recorded, notices }).toEqual({
          series: { status: "muted", nextExpected },
          events: [{ kind: "matured" }],
          recorded: [],
          notices: [],
        });
      });
    } finally {
      await job.close();
      await person.drop();
      await database.$client.end();
    }
  },
);

test.each([2, 3])(
  "[control:B20-ADJUSTED] an adjusted date still permits a tombstone after %i payments",
  (count) =>
    store.withRolledBackTransaction(async (db) => {
      const { accountId } = await history(db, spaceId, "2026-10-28", count);
      await setRecurringDetection(db, spaceId, "auto");
      await detectSeries(db, spaceId, asOf);
      const read = async () =>
        (
          await db
            .select()
            .from(recurringSeries)
            .where(eq(recurringSeries.primaryAccountId, accountId))
        )[0];
      const row = await read();
      if (!row) throw new Error("Missing monthly payments");
      expect(row.status).toBe(count === 3 ? "mature" : "early_detection");
      expect(row.nextExpected).toBe("2026-10-28");
      await db
        .update(recurringSeries)
        .set({ nextExpected: "2026-10-30" })
        .where(eq(recurringSeries.id, row.id));
      const run = async (day: string) =>
        (await detectSeries(db, spaceId, day, "daily"))
          .filter((event) => event.payload.seriesId === row.id)
          .map((event) => event.event);
      expect(await run("2026-11-13")).toEqual([]);
      expect((await read())?.status).toBe(row.status);
      expect(await run("2027-02-01")).toEqual(["series.tombstoned"]);
      expect(await run("2027-02-01")).toEqual([]);
      expect(await run(asOf)).toEqual([]);
      expect(await read()).toMatchObject({ status: "tombstoned", nextExpected: "2026-10-30" });
    }),
);

test("[control:B20-HINTS] Category variation and a rescheduled payment survive the daily retry", () =>
  store.withRolledBackTransaction(async (db) => {
    const { accountId, ids } = await history(db, spaceId);
    const [utility] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.amountAgnostic, true))
      .limit(1);
    const last = ids.at(-1);
    if (!utility || !last) throw new Error("Missing utility or payment");
    await db
      .update(transactions)
      .set({ categoryId: utility.id })
      .where(eq(transactions.accountId, accountId));
    await db.update(transactions).set({ amountMinor: -1900 }).where(eq(transactions.id, last));
    await setRecurringDetection(db, spaceId, "auto");
    await detectSeries(db, spaceId, asOf);
    const [row] = await db
      .select()
      .from(recurringSeries)
      .where(eq(recurringSeries.primaryAccountId, accountId));
    if (!row) throw new Error("Missing variable series");
    expect(row).toMatchObject({
      amountAgnostic: true,
      status: "mature",
      memberTransactionIds: ids,
    });
    await db
      .update(recurringSeries)
      .set({ nextExpected: "2026-10-30" })
      .where(eq(recurringSeries.id, row.id));
    await detectSeries(db, spaceId, asOf, "daily");
    await reminderEvents(db, spaceId, asOf);
    expect(
      await db.select().from(billOccurrences).where(eq(billOccurrences.seriesId, row.id)),
    ).toEqual([]);
  }));

test("[control:B20-DATE] T minus three uses local calendar days through a leap day and a clock change", () => {
  expect(reminderDate("2024-02-27")).toBe("2024-03-01");
  expect(reminderDate("2026-10-24")).toBe("2026-10-27");
});

test("[control:B20-PERSONAS] the assigned job makes one owner group and the foreign User reads none", async () => {
  const database = openDatabase();
  const job = reminderJob();
  const owner = await mintUser(`owner-${uuid()}@sumdoor.localhost`);
  const foreign = await mintUser(`other-${uuid()}@sumdoor.localhost`);
  try {
    const home = await spaceIdOf(database, owner.id);
    const away = await spaceIdOf(database, foreign.id);
    await asService(database, "read write", async (db) => {
      await pendingPair(db, home);
      await pendingPair(db, away);
    });
    expect(await job.run(home, "2026-10-25T09:00Z")).toEqual({ spaceId: home });
    const visible = (user: string, space: string) =>
      database.transaction(async (db) => {
        await db.execute(rlsContextStatement(userPrincipal(user, space)));
        return db
          .select({ type: activities.type, group: activities.groupId, owner: activities.userId })
          .from(activities)
          .where(eq(activities.band, "notify"))
          .orderBy(activities.type);
      });
    expect(await visible(owner.id, home)).toEqual([
      { type: "bill_due", group: "bills:2026-10-28", owner: owner.id },
      { type: "invoice_due", group: "bills:2026-10-28", owner: owner.id },
    ]);
    expect(await visible(foreign.id, away)).toEqual([]);
    await database.transaction(async (db) => {
      await db.execute(rlsContextStatement(userPrincipal(foreign.id, away)));
      expect(await recurringDetection(db, home)).toBeNull();
      expect(await setRecurringDetection(db, home, "off")).toBe(false);
      expect(await recurringDetection(db, away)).toBe("auto");
    });
    await asService(database, "read only", async (db) => {
      expect(
        await db.select().from(recurringSeries).where(eq(recurringSeries.spaceId, away)),
      ).toEqual([]);
      expect(await db.select().from(deliveries).where(eq(deliveries.spaceId, away))).toEqual([]);
      expect(
        await db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, away)),
      ).toMatchObject([{ source: "invoice", status: "expected" }]);
      expect(await recurringDetection(db, home)).toBe("auto");
    });
  } finally {
    await job.close();
    await owner.drop();
    await foreign.drop();
    await database.$client.end();
  }
});
