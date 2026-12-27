import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { openRoleTestDb, type RoleTestDb } from "@sumdoor/db/test/roles";
import { ACCOUNT_KINDS } from "@sumdoor/db/vocabularies";
import { sql } from "drizzle-orm";

import {
  accountKindLabels,
  countryCodes,
  countryDefaults,
  hasClientAuthorisation,
  isCountry,
} from "./read-contracts";

let database: RoleTestDb;
let userId: string;
let spaceId: string;
let otherSpaceId: string;

beforeAll(async () => {
  database = await openRoleTestDb();
  const { owner, other } = await database.seededPersonas();
  userId = owner.userId;
  spaceId = owner.spaceId;
  otherSpaceId = other.spaceId;
});
afterAll(async () => {
  await database?.close();
});

describe("countryDefaults", () => {
  test("gives a User the defaults of the nine profiled countries and no other", async () => {
    const defaults = await database.withRolledBackRole(
      { role: "authenticated", userId },
      countryDefaults,
    );
    expect(defaults.map(({ code }) => code)).toEqual([
      "CA",
      "DE",
      "ES",
      "FR",
      "GB",
      "IE",
      "IT",
      "NL",
      "US",
    ]);
    expect(defaults[0]).toEqual({
      code: "CA",
      currencyDefault: "CAD",
      localeDefault: "en-CA",
      timezoneDefault: "America/Toronto",
    });
    expect(defaults.find(({ code }) => code === "JP")).toBeUndefined();
  });

  test("gives a service the same rows", async () => {
    const [asUser, asService] = [
      await database.withRolledBackRole({ role: "authenticated", userId }, countryDefaults),
      await database.withRolledBackRole({ role: "sumdoor_service" }, countryDefaults),
    ];
    expect(asService).toEqual(asUser);
  });
});

describe("accountKindLabels", () => {
  const labelsOf = (country: string) =>
    database.withRolledBackRole({ role: "authenticated", userId }, (tx) =>
      accountKindLabels(tx, country),
    );
  const checkingIn = async (country: string) =>
    (await labelsOf(country)).find(({ kind }) => kind === "checking")?.labels;

  test("names each of the thirteen Account kinds once", async () => {
    const kinds = (await labelsOf("GB")).map(({ kind }) => kind);
    expect(kinds).toHaveLength(13);
    expect(kinds).toEqual([...ACCOUNT_KINDS].sort());
  });

  test("gives the names of the market it is asked for", async () => {
    expect(await checkingIn("GB")).toEqual({ "en-GB": "Current account" });
    expect(await checkingIn("US")).toEqual({ "en-GB": "Checking account" });
  });

  test("gives an empty list for a country with no names", async () => {
    expect(await labelsOf("JP")).toEqual([]);
  });
});

describe("isCountry and countryCodes", () => {
  test("both roles can read all country codes in order, including countries without a profile", async () => {
    const asUser = await database.withRolledBackRole(
      { role: "authenticated", userId },
      countryCodes,
    );
    const asService = await database.withRolledBackRole({ role: "sumdoor_service" }, countryCodes);
    expect(asUser).toEqual(asService);
    const codes = asUser.map(({ code }) => code);
    expect(codes).toHaveLength(250);
    expect(codes).toEqual([...new Set(codes)].sort());
    expect(codes).toContain("JP");
    expect(codes).toContain("XK");
  });

  test("both roles distinguish a country without a profile from a missing code", async () => {
    for (const role of [{ role: "authenticated", userId }, { role: "sumdoor_service" }] as const) {
      await database.withRolledBackRole(role, async (tx) => {
        expect(await isCountry(tx, "JP")).toBe(true);
        expect(await isCountry(tx, "ZZ")).toBe(false);
      });
    }
  });
});

describe("hasClientAuthorisation", () => {
  test("the service reads an authorisation only for the matching client and Space", async () => {
    const client = crypto.randomUUID();
    await database.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      expect(await hasClientAuthorisation(tx, client, spaceId)).toBe(false);
      await tx.execute(sql`select private.record_platform_operation(
        null, 'oauth.authorize', 'oauth_client', ${client}, ${spaceId}::uuid,
        null, null, ${crypto.randomUUID()}
      )`);
      expect(await hasClientAuthorisation(tx, client, spaceId)).toBe(true);
      expect(await hasClientAuthorisation(tx, crypto.randomUUID(), spaceId)).toBe(false);
      expect(await hasClientAuthorisation(tx, client, otherSpaceId)).toBe(false);
    });
  });

  test("[control:S551-PLATFORM] the authenticated role cannot read the audit table", async () => {
    await expect(
      database.withRolledBackRole({ role: "authenticated", userId }, (tx) =>
        hasClientAuthorisation(tx, crypto.randomUUID(), spaceId),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});
