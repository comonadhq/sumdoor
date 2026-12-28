import { afterAll, beforeAll, expect, test } from "bun:test";

import { merchants } from "@sumdoor/db/schema";
import { openRoleTestDb, type RoleTestDb } from "@sumdoor/db/test/roles";
import { asc, inArray } from "drizzle-orm";

import { approvedMerchantsByIds } from "../read-contracts";

let database: RoleTestDb;
beforeAll(async () => {
  database = await openRoleTestDb();
});
afterAll(async () => {
  await database?.close();
});

test("[control:B18-APPROVAL] the service reads all four states but publishes only requested approved Merchants", async () => {
  await database.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const ids = [1, 2, 3, 4].map((n) => `b1800000-0000-4000-8000-00000000000${n}`);
    const rows = await db
      .select({ status: merchants.status })
      .from(merchants)
      .where(inArray(merchants.id, ids))
      .orderBy(asc(merchants.id));
    expect(rows.map((row) => row.status)).toEqual(["approved", "pending", "rejected", "retired"]);
    expect(await approvedMerchantsByIds(db, ids)).toEqual([
      {
        id: "b1800000-0000-4000-8000-000000000001",
        canonicalName: "Blue Tit",
        slug: "blue-tit",
        domain: "blue-tit.example",
        countryCodes: ["GB", "DE"],
        mcc: ["5812"],
        defaultCategoryId: null,
        logoPath: null,
        logoSource: null,
        logoEtag: null,
        takedown: false,
      },
    ]);
    expect(await approvedMerchantsByIds(db, ids.slice(1))).toEqual([]);
    expect(await approvedMerchantsByIds(db, [])).toEqual([]);
  });
});
