import { expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accountBalancesDaily,
  accounts,
  recurringSeries,
  spaces,
  transactions,
} from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import { asService, rlsContextStatement } from "../api/roles";
import { setRecurringDetection } from "../services/access/write-contracts";
import { detectSeries } from "../services/recurring/detection";
import { recurringProjection } from "../services/recurring/read-contracts";
import { mintUser, openDatabase, spaceIdOf, userPrincipal } from "./harness";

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
