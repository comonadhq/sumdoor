import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import { notificationPreferences } from "@sumdoor/notifications/policy";
import { sql } from "drizzle-orm";

import {
  asServiceRole,
  type MintedUser,
  mintUser,
  openDatabase,
  OWNER_ID,
  spaceIdOf,
  userPrincipal,
} from "../../__tests__/harness";
import type { SpacePrincipal } from "../../api/resolve-principal";
import { asService, rlsContextStatement, serviceContextStatement } from "../../api/roles";
import {
  baseCurrency,
  currentInboxAddress,
  homeCountry,
  readNotificationPreferences,
  spaceForInboxSlug,
  spaceOwnerId,
  timeZone,
} from "./read-contracts";
import { rotateInboxAddress } from "./write-contracts";

class RolledBack extends Error {}

const database = openDatabase();
let travellerUser: MintedUser;
let newcomerUser: MintedUser;
let traveller: SpacePrincipal;
let newcomer: SpacePrincipal;
let owner: SpacePrincipal;

function asUser<R>(principal: SpacePrincipal, read: (db: Db) => Promise<R>): Promise<R> {
  return database.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(principal));
    return read(tx);
  });
}

beforeAll(async () => {
  travellerUser = await mintUser(`traveller-${crypto.randomUUID()}@sumdoor.localhost`);
  newcomerUser = await mintUser(`newcomer-${crypto.randomUUID()}@sumdoor.localhost`);
  traveller = userPrincipal(travellerUser.id, await spaceIdOf(database, travellerUser.id));
  newcomer = userPrincipal(newcomerUser.id, await spaceIdOf(database, newcomerUser.id));
  owner = userPrincipal(OWNER_ID, await spaceIdOf(database, OWNER_ID));
  await asUser(traveller, (db) =>
    db.execute(sql`update public.users set timezone = 'Pacific/Auckland'
      where id = ${travellerUser.id}`),
  );
});
afterAll(async () => {
  await travellerUser?.drop();
  await newcomerUser?.drop();
  await database.$client.end();
});

describe("timeZone", () => {
  test("[control:T31-USER-ZONE] answers the time zone of the Space's User, for that User and for a service read", async () => {
    expect([
      await asUser(traveller, (db) => timeZone(db, traveller.spaceId)),
      await asUser(owner, (db) => timeZone(db, owner.spaceId)),
      await asService(database, "read only", (db) => timeZone(db, traveller.spaceId)),
    ]).toEqual(["Pacific/Auckland", "Europe/London", "Pacific/Auckland"]);
  });

  test("answers null while the User has set no time zone", async () => {
    const [stored] = await asServiceRole(
      database,
      sql`select timezone from public.users where id = ${newcomerUser.id}`,
    );
    expect(stored).toEqual({ timezone: null });
    expect(await asUser(newcomer, (db) => timeZone(db, newcomer.spaceId))).toBeNull();
  });

  test("[control:T31-TIME-ZONE] answers null to a User for the Space of another User", async () => {
    expect(await asUser(owner, (db) => timeZone(db, traveller.spaceId))).toBeNull();
    expect(await asUser(traveller, (db) => timeZone(db, owner.spaceId))).toBeNull();
  });

  test("answers no role that has not entered the User or the service plane", async () => {
    const refusal = await timeZone(database, traveller.spaceId).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.cause : error),
    );
    expect(refusal).toMatchObject({ code: "42501" });
  });
});

describe("readNotificationPreferences", () => {
  test.each(["{}", '{"notifications":null}'])(
    "uses defaults for the owner's settings %s",
    async (settings) => {
      await asUser(traveller, async (db) => {
        await db.execute(
          sql`update public.spaces set settings = ${settings}::jsonb where id = ${traveller.spaceId}`,
        );
        expect(await readNotificationPreferences(db, traveller.spaceId)).toEqual(
          notificationPreferences.parse({}),
        );
      });
    },
  );

  test("reads the owner's saved notification settings", async () => {
    await asUser(traveller, async (db) => {
      await db.execute(sql`update public.spaces set settings = '{"notifications":{"quiet_hours":false,"email_detail":"full"}}'
        where id = ${traveller.spaceId}`);
      expect(await readNotificationPreferences(db, traveller.spaceId)).toEqual({
        quiet_hours: false,
        email_detail: "full",
      });
    });
  });

  test("returns null for another User's Space", async () => {
    expect(
      await asUser(newcomer, (db) => readNotificationPreferences(db, traveller.spaceId)),
    ).toBeNull();
  });

  test("returns null for an unknown Space even under the service role", async () => {
    expect(
      await asService(database, "read only", (db) =>
        readNotificationPreferences(db, crypto.randomUUID()),
      ),
    ).toBeNull();
  });

  test("refuses a direct read by sumdoor_api", async () => {
    await expect(readNotificationPreferences(database, traveller.spaceId)).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  });
});

describe("baseCurrency", () => {
  test("answers the code and the exponent of the Space's Base currency, for its User and for a service read", async () => {
    await database
      .transaction(async (tx) => {
        await tx.execute(serviceContextStatement(null));
        await tx.execute(sql`update public.spaces set base_currency = 'JPY'
          where id = ${traveller.spaceId}`);
        expect(await baseCurrency(tx, traveller.spaceId)).toEqual({ code: "JPY", exponent: 0 });
        throw new RolledBack();
      })
      .catch((error: unknown) => {
        if (!(error instanceof RolledBack)) throw error;
      });
    expect(await asUser(owner, (db) => baseCurrency(db, owner.spaceId))).toEqual({
      code: "GBP",
      exponent: 2,
    });
  });

  test("answers null while the Space has none, and to a User for the Space of another User", async () => {
    expect([
      await asUser(newcomer, (db) => baseCurrency(db, newcomer.spaceId)),
      await asUser(traveller, (db) => baseCurrency(db, owner.spaceId)),
    ]).toEqual([null, null]);
  });
});

describe("homeCountry", () => {
  test("answers the home country of the Space, null before onboarding, and null for another User's Space", async () => {
    expect([
      await asUser(owner, (db) => homeCountry(db, owner.spaceId)),
      await asService(database, "read only", (db) => homeCountry(db, owner.spaceId)),
      await asUser(newcomer, (db) => homeCountry(db, newcomer.spaceId)),
      await asUser(newcomer, (db) => homeCountry(db, owner.spaceId)),
    ]).toEqual(["GB", "GB", null, null]);
  });
});

test("[control:S551-OWNER-RLS] the caller can read the owner of a visible Space only", async () => {
  expect([
    await asUser(traveller, (db) => spaceOwnerId(db, traveller.spaceId)),
    await asUser(owner, (db) => spaceOwnerId(db, traveller.spaceId)),
    await asService(database, "read only", (db) => spaceOwnerId(db, traveller.spaceId)),
    await asService(database, "read only", (db) => spaceOwnerId(db, crypto.randomUUID())),
  ]).toEqual([traveller.userId, null, traveller.userId, null]);
});

test("[control:INBOUND-CURRENT] only the current Inbox slug routes to its Space", async () => {
  const current = await asUser(owner, (db) => currentInboxAddress(db, owner.spaceId));
  if (!current) throw new Error("Missing owner's Inbox address");
  const lookup = (db: Db) => spaceForInboxSlug(db, current.inboxSlug);
  expect(await asUser(owner, lookup)).toEqual({
    spaceId: owner.spaceId,
    inboxSlug: current.inboxSlug,
  });
  expect(await asUser(newcomer, lookup)).toBeNull();
  await expect(lookup(database)).rejects.toMatchObject({ cause: { code: "42501" } });

  const { spaceId } = traveller;
  await expect(
    asService(database, "read write", async (tx) => {
      const before = await currentInboxAddress(tx, spaceId);
      if (!before) throw new Error("Missing Inbox address");
      const { inboxSlug } = before;
      expect(await spaceForInboxSlug(tx, ` ${inboxSlug.toUpperCase()} `)).toEqual({
        spaceId,
        inboxSlug,
      });
      const rotated = await rotateInboxAddress(tx, spaceId);
      if (!rotated) throw new Error("Missing rotated address");
      expect(await spaceForInboxSlug(tx, rotated.inboxSlug)).toEqual({
        spaceId,
        inboxSlug: rotated.inboxSlug,
      });
      for (const slug of [inboxSlug, "zzzzzzzzzz", "", " ", "iiiiiiiiii", `${inboxSlug}\0`]) {
        expect(await spaceForInboxSlug(tx, slug)).toBeNull();
      }
      throw new RolledBack();
    }),
  ).rejects.toBeInstanceOf(RolledBack);
});
