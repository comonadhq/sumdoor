import { afterAll, beforeAll, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";

import { transactions } from "../schema";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount } from "./accounts";
import type { Db } from "./db";
import {
  completeExport,
  exportBatch,
  exportStatus,
  failExport,
  requestExport,
  runningExport,
  startExport,
  visibleExportIds,
} from "./exports";
import { jobSpace, recomputeStatus } from "./job-status";

let db: RoleTestDb;
let users: SeededPersonas;
beforeAll(async () => {
  db = await openRoleTestDb();
  users = await db.seededPersonas();
});
afterAll(async () => {
  await db.close();
});

async function seed(tx: Db, spaceId: string) {
  const { account } = await createAccount(tx, spaceId, {
    name: "Export",
    kind: "checking",
    classification: "asset",
    currency: "GBP",
  });
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
  await tx.insert(transactions).values(
    ids.map((id, i) => ({
      spaceId,
      id,
      accountId: account.id,
      bookedDate: `2026-10-${10 + i}`,
      amountMinor: -100,
      currency: "GBP",
      status: "excluded" as const,
    })),
  );
  return ids;
}

test("[control:B09-S7-SPACE] a service read keeps only visible rows of the selected Space in date order", async () => {
  await db.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
    const { spaceId, userId } = users.owner;
    const [a, b, c] = await seed(tx, spaceId);
    const [foreign] = await seed(tx, users.other.spaceId);
    const ids = [a, c, b, foreign];
    expect(await visibleExportIds(tx, spaceId, ids)).toEqual([c, b, a]);
    const { id } = await inRole(tx, { role: "authenticated", userId }, (t) =>
      requestExport(t, spaceId, [a, c, b], "semicolon"),
    );
    expect(await jobSpace(tx, { id, kind: "export" })).toBe(spaceId);
    expect(await exportStatus(tx, users.other.spaceId, id)).toBeUndefined();
    await startExport(tx, spaceId, id);
    expect(await runningExport(tx, id)).toMatchObject({
      transactionIds: [a, c, b],
      path: `${spaceId}/exports/${id}.zip`,
      delimiter: "semicolon",
    });
    await tx
      .update(transactions)
      .set({ removedAt: sql`now()` })
      .where(eq(transactions.id, b));
    const batch = await exportBatch(tx, spaceId, ids);
    expect(batch.map((r) => r.id)).toEqual([c, a]);
    expect(await completeExport(tx, users.other.spaceId, id, 1)).toBeUndefined();
    await completeExport(tx, spaceId, id, batch.length);
    await failExport(tx, id);
    expect(await exportStatus(tx, spaceId, id)).toMatchObject({ status: "completed", rowCount: 2 });
    expect(await runningExport(tx, id)).toBeUndefined();
  });
});

test("stale recompute progress reads as failed without changing the run", async () => {
  await db.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
    const id = crypto.randomUUID();
    const { spaceId } = users.owner;
    await tx.execute(sql`insert into base_currency_runs (id,space_id,from_currency,to_currency,started_at,progressed_at)
   values (${id},${spaceId},'GBP','EUR',now()-interval '2 hours',now()-interval '2 hours')`);
    expect(await recomputeStatus(tx, spaceId, id)).toMatchObject({
      from: "GBP",
      to: "EUR",
      status: "failed",
    });
    expect(await recomputeStatus(tx, users.other.spaceId, id)).toBeUndefined();
    expect(
      (await tx.execute(sql`select status from base_currency_runs where id=${id}`))[0]?.status,
    ).toBe("running");
  });
});
