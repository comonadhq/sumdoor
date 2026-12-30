import { expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accountBalancesDaily,
  accounts,
  activities,
  attachments,
  billOccurrences,
  inboxItems,
  recurringSeries,
  spaces,
  transactions,
} from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import { asService, rlsContextStatement } from "../api/roles";
import { setRecurringDetection } from "../services/access/write-contracts";
import { dispatchConsumers } from "../services/emission";
import { createJobDispatcher } from "../services/jobs/dispatch";
import { detectSeries } from "../services/recurring/detection";
import { backfillInvoices } from "../services/recurring/invoices";
import { recurringProjection } from "../services/recurring/read-contracts";
import { reminderEvents } from "../services/recurring/reminders";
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
