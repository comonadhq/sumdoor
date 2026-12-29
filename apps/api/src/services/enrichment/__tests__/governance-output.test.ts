import { afterAll, beforeAll, expect, test } from "bun:test";

import {
  merchantAliases,
  merchants,
  merchantSubmissions,
  spaceMerchantOverrides,
} from "@sumdoor/db/schema";
import { openRoleTestDb } from "@sumdoor/db/test/roles";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { dataOf, openFourDoors } from "../../../__tests__/four-doors";
import { loginAs, openDatabase, OTHER_ID, OWNER_ID, spaceIdOf } from "../../../__tests__/harness";
import { withLocalTotpUser } from "../../../__tests__/local-totp";
import { asService } from "../../../api/roles";
import { merchantGuess, searchMerchants } from "../read-contracts";

const api = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const cafe = "b1800000-0000-4000-8000-000000000001";
let owner: string, other: string;
beforeAll(async () => {
  owner = await spaceIdOf(api, OWNER_ID);
  other = await spaceIdOf(api, OTHER_ID);
});
afterAll(async () => {
  await api.$client.end();
  await admin.$client.end();
});

test("[control:B18-GUESS] only canonical evidence leaves the resolver, including with RLS off", async () => {
  await asService(api, "read only", async (db) => {
    const blue = { resolved: true, merchantId: cafe, canonicalName: "Blue Tit" } as const;
    const unresolved = {
      resolved: false,
      merchantId: null,
      source: "descriptor",
      confidence: null,
    } as const;
    expect(await merchantGuess(db, owner, "SQ *BLUE TIT CAFE")).toEqual({
      ...blue,
      source: "normalized",
      confidence: 90,
    });
    for (const [space, own, foreign] of [
      [owner, "Morning cafe", "Corner cafe"],
      [other, "Corner cafe", "Morning cafe"],
    ] as const) {
      expect(await merchantGuess(db, space, own)).toEqual({
        ...blue,
        source: "exact",
        confidence: 95,
      });
      for (const name of [foreign, "", "Bay Books", "Bay Kiosk", "Bay Cafe", "BLUE SHOES"])
        expect(await merchantGuess(db, space, name)).toEqual(unresolved);
      const find = (query: string) => searchMerchants(db, space, { query, limit: 1 });
      expect(await find(own)).toMatchObject([{ id: cafe, displayName: own }]);
      expect(await find(foreign)).toEqual([]);
      expect(await find("Bay ")).toEqual([]);
      expect(await find("Blue Tit Cafe")).toEqual([]);
    }
  });
});

test("[control:B18-SEARCH] approved names and private names match without accents", async () => {
  const roles = await openRoleTestDb();
  try {
    await roles.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const id = crypto.randomUUID();
      await db
        .insert(merchants)
        .values({ id, slug: id, canonicalName: "Café Lumière", status: "approved" });
      const find = (query: string) => searchMerchants(db, owner, { query, limit: 50 });
      expect(await find("cafe")).toContainEqual(
        expect.objectContaining({ id, canonicalName: "Café Lumière" }),
      );
      expect(await find(" Morning café ")).toMatchObject([
        { id: cafe, displayName: "Morning cafe" },
      ]);
      expect(await searchMerchants(db, other, { query: "Morning café", limit: 5 })).toEqual([]);
    });
  } finally {
    await roles.close();
  }
});

test("[control:B18-RESOURCE] browsing applies only the caller's private name with RLS off", async () => {
  await asService(api, "read only", async (db) => {
    for (const [spaceId, privateName] of [
      [owner, "Morning cafe"],
      [other, "Corner cafe"],
    ] as const) {
      const hits = await searchMerchants(db, spaceId, { query: "", limit: 50 });
      expect(hits.find(({ id }) => id === cafe)).toMatchObject({
        canonicalName: "Blue Tit",
        displayName: privateName,
        privateName,
        logo: { name: privateName },
      });
    }
  });
});

test.each([
  [" Blue Tit ", 1, [cafe]],
  ["   ", 1, [cafe]],
  ["\u0301", 50, []],
  ["%", 50, []],
  ["_", 50, []],
  ["\\", 50, []],
  ["", 0, []],
  ["", 1.5, []],
  ["Blue Tit", 0, []],
  ["Blue Tit", -1, []],
] as const)(
  "[control:B18-SEARCH] direct query '%s' with limit %d",
  async (query, limit, expected) => {
    await asService(api, "read only", async (db) => {
      const hits = await searchMerchants(db, owner, { query, limit });
      expect(hits.map(({ id }) => id)).toEqual([...expected]);
    });
  },
);

test.each([
  ["csv", "BLUE TIT CAFE"],
  ["csv", "Blue Tit"],
  ["csv", "Olive Kitchen"],
  ["saltedge", "Sage Bistro"],
  ["plaid", "Cedar Grill"],
] as const)(
  "[control:B18-SPACE] %s correction for %s takes precedence over global results",
  async (provider, pattern) => {
    const canonicalName = "Olive Kitchen";
    const roles = await openRoleTestDb();
    try {
      await roles.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
        const merchantId = crypto.randomUUID();
        await db
          .insert(merchants)
          .values({ id: merchantId, slug: merchantId, canonicalName, status: "approved" });
        await db.insert(merchantAliases).values({
          merchantId,
          spaceId: owner,
          scope: "space",
          provider,
          kind: "normalized",
          pattern,
          weight: 1,
        });
        expect(await merchantGuess(db, owner, pattern)).toEqual({
          resolved: true,
          merchantId,
          canonicalName,
          source: "normalized",
          confidence: 90,
        });
      });
    } finally {
      await roles.close();
    }
  },
);

test("[control:B18-TIERS] each Provider uses the resolver order before the receipt compares matches", async () => {
  const roles = await openRoleTestDb();
  try {
    await roles.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const id = crypto.randomUUID();
      await db
        .insert(merchants)
        .values({ id, slug: id, canonicalName: "Olive Kitchen", status: "approved" });
      const global = { scope: "global", weight: 1, kind: "exact" } as const;
      await db.insert(merchantAliases).values([
        { ...global, merchantId: cafe, provider: "manual", pattern: "Blue Tit" },
        { ...global, merchantId: cafe, pattern: "Oak House" },
        { ...global, merchantId: id, provider: "csv", pattern: "Bay Tree" },
        { ...global, merchantId: cafe, provider: "plaid", pattern: "Bay Tree" },
        {
          scope: "space",
          spaceId: owner,
          merchantId: id,
          provider: "csv",
          pattern: "Oak House",
          kind: "normalized",
          weight: 1,
        },
      ]);
      for (const pattern of ["Blue Tit", "Oak House"]) {
        expect(await merchantGuess(db, owner, pattern)).toMatchObject({
          merchantId: cafe,
          source: "exact",
          confidence: 95,
        });
      }
      expect(await merchantGuess(db, owner, "Bay Tree")).toMatchObject({ resolved: false });
    });
  } finally {
    await roles.close();
  }
});

test("[control:B18-CONFLICT] a receipt cannot decide between different private CSV and manual matches", async () => {
  const roles = await openRoleTestDb();
  try {
    await roles.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const id = crypto.randomUUID();
      await db
        .insert(merchants)
        .values({ id, slug: id, canonicalName: "Olive Kitchen", status: "approved" });
      await db.insert(merchantAliases).values({
        merchantId: id,
        spaceId: owner,
        scope: "space",
        provider: "manual",
        kind: "exact",
        pattern: "Morning cafe",
        weight: 1,
      });
      expect(await merchantGuess(db, owner, "Morning cafe")).toEqual({
        resolved: false,
        merchantId: null,
        source: "descriptor",
        confidence: null,
      });
    });
  } finally {
    await roles.close();
  }
});

test("[control:I9b_directory_admits_space_data_by_submission_or_three_spaces] governance never returns Space data", async () => {
  const doors = await openFourDoors(api, undefined, {}, z.url().parse(process.env.SUPABASE_URL));
  const users = await openFourDoors(api);
  const person = await users.mintPerson("private-proposal", {
    homeCountry: "IE",
    baseCurrency: "EUR",
  });
  const { spaceId } = person;
  const accept = crypto.randomUUID(),
    decline = crypto.randomUUID(),
    alias = crypto.randomUUID(),
    loserId = crypto.randomUUID(),
    winnerId = crypto.randomUUID(),
    erase = crypto.randomUUID();
  let merchantId: string | undefined;
  try {
    await admin.insert(merchantSubmissions).values(
      [accept, decline].map((id) => ({
        id,
        spaceId,
        kind: "new" as const,
        proposedName: "Lime Grove",
        descriptor: "lime grove",
        evidence: "Hidden evidence",
      })),
    );
    await admin.insert(merchants).values([
      { id: erase, slug: erase, canonicalName: "Maple Arcade", status: "approved" },
      { id: loserId, slug: loserId, canonicalName: "Old Arcade", status: "approved" },
      { id: winnerId, slug: winnerId, canonicalName: "New Arcade", status: "approved" },
    ]);
    await admin.insert(merchantAliases).values({
      id: alias,
      merchantId: loserId,
      spaceId,
      scope: "space",
      provider: "manual",
      kind: "exact",
      pattern: "Hidden alias",
      weight: 1,
    });
    await admin.insert(spaceMerchantOverrides).values([
      { spaceId, merchantId: erase, displayName: "Hidden override" },
      { spaceId, merchantId: loserId, displayName: "Hidden match" },
    ]);
    await withLocalTotpUser("governance", async ({ id, enrolTotp }) => {
      const bearer = await enrolTotp();
      const checkPublic = (wire: string) => {
        for (const value of [
          owner,
          other,
          spaceId,
          person.user.id,
          id,
          alias,
          "Hidden",
          "Morning cafe",
          "Corner cafe",
        ])
          expect(wire).not.toContain(value);
        expect(wire).not.toMatch(
          /space_?id|reviewer_?id|private_?name|logo_?path|aliases|overrides|evidence/i,
        );
      };
      const check = async (name: string, input: Record<string, unknown>) => {
        const command = { procedure: `merchants.${name}`, bearer, input };
        let answer = await doors.call("trpc", command);
        if (name !== "reviewQueue") {
          if (answer.ok || !answer.confirmToken) throw new Error("Expected confirmation");
          expect(answer.status).toBe(412);
          expect(answer.refusal.code).toBe("CONFIRM_REQUIRED");
          expect(answer.refusal.reason).toMatch(/\S/);
          checkPublic(answer.text);
          answer = await doors.call("trpc", { ...command, confirmToken: answer.confirmToken });
        }
        const raw = dataOf(answer);
        checkPublic(JSON.stringify(raw));
        return raw;
      };
      expect(JSON.stringify(await check("reviewQueue", { view: "submissions" }))).toContain(accept);
      await check("reject", { submissionId: decline });
      const approved = await check("approve", {
        submissionId: accept,
        canonicalName: "Lime Grove",
        aliasKind: "normalized",
        pattern: "lime grove",
      });
      merchantId = z.object({ merchantId: z.guid() }).parse(approved).merchantId;
      await check("update", { merchantId, canonicalName: "Lime Grove Studio" });
      await check("takedown", { merchantId, lifted: false });
      await check("takedown", { merchantId, lifted: true });
      await check("retire", { merchantId, reason: "invalid" });
      await check("merge", { loserId, winnerId });
      await check("retire", { merchantId: erase, reason: "erasure" });
      for (const view of ["directory", "audit", "access"]) await check("reviewQueue", { view });
    });
  } finally {
    await person.user.drop();
    await admin.delete(merchants).where(eq(merchants.id, loserId));
    await admin.delete(merchants).where(eq(merchants.id, winnerId));
    await admin.delete(merchants).where(eq(merchants.id, erase));
    if (merchantId) {
      await admin.delete(merchantAliases).where(eq(merchantAliases.merchantId, merchantId));
      await admin.delete(merchants).where(eq(merchants.id, merchantId));
    }
    await users.close();
    await doors.close();
  }
}, 30000);
