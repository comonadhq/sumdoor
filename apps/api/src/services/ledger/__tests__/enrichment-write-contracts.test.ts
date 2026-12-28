import { expect, test } from "bun:test";

import { accounts, transactions } from "@sumdoor/db/schema";
import { inRole, openRoleTestDb } from "@sumdoor/db/test/roles";
import { eq } from "drizzle-orm";

import { writeMerchantPatches } from "../merchant-patches";
import { enrichmentRows } from "../read-contracts";

test("Ledger rejects a foreign ID before writing a visible row, even under the service role", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner, other } = await helper.seededPersonas();
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const [account] = await db
        .select()
        .from(accounts)
        .where(eq(accounts.spaceId, owner.spaceId))
        .limit(1);
      if (!account) throw new Error("missing Account");
      const transactionId = crypto.randomUUID();
      await db.insert(transactions).values({
        id: transactionId,
        spaceId: owner.spaceId,
        accountId: account.id,
        currency: account.currency,
        amountMinor: -15,
        bookedDate: "2026-12-12",
        status: "posted",
        flowTypeOverride: "refund",
        flowType: "refund",
      });
      expect(await enrichmentRows(db, other.spaceId, { transactionId })).toEqual([]);
      const [expected] = await enrichmentRows(db, owner.spaceId, { transactionId });
      if (!expected) throw new Error("missing Transaction");
      const proposal = {
        expected,
        patch: {
          merchantId: null,
          merchantSource: "descriptor" as const,
          merchantConfidence: null,
        },
        flowFor: () => "income" as const,
      };
      expect(await writeMerchantPatches(db, other.spaceId, [proposal])).toMatchObject({
        ok: false,
        missingIds: [transactionId],
      });
      const result = await writeMerchantPatches(db, owner.spaceId, [proposal]);
      expect(result.changed).toMatchObject([
        {
          id: transactionId,
          merchantSource: "descriptor",
          flowType: "refund",
          flowTypeOverride: "refund",
        },
      ]);
      expect(await enrichmentRows(db, owner.spaceId, { transactionId })).toEqual([]);
    });
  } finally {
    await helper.close();
  }
});

test("[control:B18-ACCESS] owner sees the manual row while the other User cannot read or lock it", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner, other } = await helper.seededPersonas();
    await helper.withRolledBackTransaction(async (db) => {
      const transactionId = crypto.randomUUID();
      const { spaceId } = owner;
      await inRole(db, { role: "sumdoor_service" }, async () => {
        const [account] = await db
          .select()
          .from(accounts)
          .where(eq(accounts.spaceId, spaceId))
          .limit(1);
        if (!account) throw new Error("missing Account");
        await db
          .insert(transactions)
          .values({
            id: transactionId,
            spaceId,
            accountId: account.id,
            currency: account.currency,
            amountMinor: -105,
            manual: true,
            status: "posted",
            bookedDate: "2026-12-11",
          });
      });
      const [expected] = await inRole(db, { role: "authenticated", userId: owner.userId }, () =>
        enrichmentRows(db, spaceId, { transactionId }),
      );
      if (!expected) throw new Error("missing owner row");
      await inRole(db, { role: "authenticated", userId: other.userId }, async () => {
        expect(await enrichmentRows(db, spaceId, { transactionId })).toEqual([]);
        const result = await writeMerchantPatches(db, spaceId, [
          { expected, patch: { displayName: "Foreign edit" }, flowFor: () => "refund" },
        ]);
        expect(result).toMatchObject({
          ok: false,
          missingIds: [transactionId],
          changed: [],
          events: [],
        });
      });
    });
  } finally {
    await helper.close();
  }
});
