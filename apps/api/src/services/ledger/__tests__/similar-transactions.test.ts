import { afterAll, expect, test } from "bun:test";

import { inRole, openRoleTestDb } from "@sumdoor/db/test/roles";

import { ADMIN_ID } from "../../../__tests__/harness";
import { similarTransactions } from "../read-contracts";
import { insertRow, mintAccount } from "./snapshot-fixture";

const store = await openRoleTestDb();
afterAll(() => store.close());

test("[control:B14-SIMILAR] rank visible matches before the limit in the caller's Space", async () => {
  const { owner, other } = await store.seededPersonas();
  const { spaceId } = owner;
  await store.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const accountId = await mintAccount(db, spaceId, "GBP");
    const rawDescription = "Harbour commuter ferry";
    const data = { accountId, spaceId, currency: "GBP", rawDescription };
    const transactionId = await insertRow(db, data);
    const hidden = await insertRow(db, { ...data, removedAt: "2026-10-31T00:00:00Z" });
    const foreign = await insertRow(db, {
      ...data,
      spaceId: other.spaceId,
      accountId: await mintAccount(db, other.spaceId, "GBP"),
    });
    const similar = await insertRow(db, { ...data, rawDescription: "Harbour commuter ferries" });
    const matches = [await insertRow(db, data), await insertRow(db, data)]
      .sort()
      .map((id) => ({ id }));
    for (const raw of [null, "  "]) {
      const blank = await insertRow(db, { ...data, rawDescription: raw });
      expect(await similarTransactions(db, spaceId, { transactionId: blank })).toEqual([]);
    }
    for (const id of [hidden, foreign])
      expect(await similarTransactions(db, spaceId, { transactionId: id })).toBeNull();
    expect(await similarTransactions(db, spaceId, { transactionId })).toEqual([
      ...matches,
      { id: similar },
    ]);
    for (const userId of [owner.userId, other.userId, ADMIN_ID])
      await inRole(db, { role: "authenticated", userId, aal: "aal2" }, async (tx) => {
        expect(await similarTransactions(tx, spaceId, { transactionId, limit: 2 })).toEqual(
          userId === owner.userId ? matches : null,
        );
      });
  });
});
