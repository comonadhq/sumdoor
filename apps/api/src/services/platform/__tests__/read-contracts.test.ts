import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { merchants } from "@sumdoor/db/schema";
import { openRoleTestDb, type RoleTestDb } from "@sumdoor/db/test/roles";
import { asc, inArray } from "drizzle-orm";

import { approvedMerchantsByIds, approvedSearch } from "../read-contracts";

const blueTitId = "b1800000-0000-4000-8000-000000000001";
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
        id: blueTitId,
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

test.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "[control:B18-SEARCH] approvedSearch rejects limit %d before SQL",
  async (limit) => {
    await database.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const select = spyOn(db, "select");
      try {
        expect(await approvedSearch(db, "Blue Tit", [], limit)).toEqual([]);
        expect(await approvedSearch(db, "", [], limit)).toEqual([]);
        expect(select).not.toHaveBeenCalled();
      } finally {
        select.mockRestore();
      }
    });
  },
);

test.each([
  ["no padding", "Blue Tit"],
  ["tabs", "\tBlue Tit\t"],
  ["newlines", "\nBlue Tit\n"],
  ["non-breaking spaces", "\u00a0Blue Tit\u00a0"],
] as const)("[control:B18-SEARCH] approvedSearch finds Blue Tit with %s", async (_, query) => {
  await database.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    expect(await approvedSearch(db, query, [], 1)).toEqual([blueTitId]);
  });
});

test("[control:B18-SEARCH] approvedSearch limits browsing and distinguishes blank input from a lone accent", async () => {
  await database.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const id = crypto.randomUUID();
    await db
      .insert(merchants)
      .values({ id, slug: id, canonicalName: "Café Lumière", status: "approved" });
    expect(await approvedSearch(db, "", [], 2)).toEqual([blueTitId, id]);
    expect(await approvedSearch(db, "", [], 1)).toEqual([blueTitId]);
    expect(await approvedSearch(db, "   ", [], 1)).toEqual([blueTitId]);
    expect(await approvedSearch(db, "cafe lumiere", [], 1)).toEqual([id]);
    expect(await approvedSearch(db, "\u0301", [], 1)).toEqual([]);
  });
});
