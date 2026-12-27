import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { openRoleTestDb, type RoleTestDb } from "@sumdoor/db/test/roles";
import { ACCOUNT_KINDS } from "@sumdoor/db/vocabularies";

import { accountKindLabels, countryDefaults } from "./read-contracts";

let database: RoleTestDb;
let userId: string;

beforeAll(async () => {
  database = await openRoleTestDb();
  userId = (await database.seededPersonas()).owner.userId;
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
