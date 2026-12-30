import { afterAll, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accounts,
  billOccurrences,
  recurringSeries,
  spaces,
  transactions,
} from "@sumdoor/db/schema";
import { openOwnerTestDb } from "@sumdoor/db/test/owner";
import { and, eq } from "drizzle-orm";

import { asService } from "../api/roles";
import { recurringDetection } from "../services/access/read-contracts";
import { setRecurringDetection } from "../services/access/write-contracts";
import { createJobDispatcher, withAfterCommitWindow } from "../services/jobs/dispatch";
import { detectSeries } from "../services/recurring/detection";
import { currentOccurrence } from "../services/recurring/read-contracts";
import { reminderEvents } from "../services/recurring/reminders";
import { mintUser, openDatabase, spaceIdOf, withPinnedDay } from "./harness";

const store = await openOwnerTestDb();
afterAll(() => store.close());
const {
  owner: { spaceId },
  other,
} = await store.seededPersonas();
const uuid = () => crypto.randomUUID();
const asOf = "2026-10-25";

async function history(db: Db, spaceId: string) {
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
  const ids = [uuid(), uuid(), uuid()];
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
      bookedDate: `2026-0${i + 7}-29`,
      authorizedDate: `2026-0${i + 7}-28`,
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
    expect(await reminderEvents(db, spaceId, asOf)).toEqual([]);
    expect((await read())[0]?.userConfirmed).toBe(true);
    expect(
      (await db.select({ settings: spaces.settings }).from(spaces).where(eq(spaces.id, spaceId)))[0]
        ?.settings,
    ).toEqual({ recurring: { detection: "off", keep: true }, unrelated: 42 });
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
          db.select().from(billOccurrences).where(eq(billOccurrences.spaceId, spaceId)),
        ),
      ).toMatchObject([{ source: "series", expectedDate: "2026-10-28" }]);
    });
  } finally {
    await person.drop();
    await database.$client.end();
  }
});
