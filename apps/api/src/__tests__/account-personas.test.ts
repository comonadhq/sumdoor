import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ACCOUNT, ACCOUNTS_READ } from "../services/ledger/accounts";
import { WALLET } from "../services/ledger/wallets";
import {
  accountRowsOf,
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "./four-doors";
import { openDatabase } from "./harness";

const database = openDatabase();
const FORBIDDEN = { code: "FORBIDDEN" };

type Named = { readonly id: string; readonly name: string };

let doors: FourDoors;
let owner: Person;
let other: Person;
let ownerKey: string;
let otherKey: string;
let readKey: string;
let mine: Named;
let disabled: Named;
let twins: readonly Named[];
let theirs: Named;
let myWallet: string;
let theirWallet: string;

async function account(who: Person, name: string): Promise<Named> {
  const input = { name, kind: "checking", currency: "GBP" };
  return ACCOUNT.parse(
    dataOf(
      await doors.call("trpc", { bearer: who.jwt, procedure: "accounts.createManual", input }),
    ),
  );
}

async function wallet(who: Person, name: string): Promise<string> {
  return WALLET.parse(
    dataOf(
      await doors.call("trpc", {
        bearer: who.jwt,
        procedure: "wallets.upsert",
        input: { name },
      }),
    ),
  ).id;
}

beforeAll(async () => {
  doors = await openFourDoors(database);
  const home = { homeCountry: "GB", baseCurrency: "GBP" };
  owner = await doors.mintPerson("persona-owner", home);
  other = await doors.mintPerson("persona-other", home);
  ownerKey = await doors.mintKey(owner, ["all"]);
  otherKey = await doors.mintKey(other, ["all"]);
  readKey = await doors.mintKey(owner, ["read"]);
  mine = await account(owner, "Everyday");
  disabled = await account(owner, "Old savings");
  twins = [await account(owner, "Joint"), await account(owner, "joint")];
  theirs = await account(other, "Their account");
  myWallet = await wallet(owner, "My Wallet");
  theirWallet = await wallet(other, "Their Wallet");
  dataOf(
    await doors.call("trpc", {
      bearer: owner.jwt,
      procedure: "accounts.update",
      input: { id: disabled.id, enabled: false },
    }),
  );
});
afterAll(async () => {
  await owner.user.drop();
  await other.user.drop();
  await doors.close();
  await database.$client.end();
});

const rowsOfBoth = async () => [
  await accountRowsOf(database, owner.spaceId),
  await accountRowsOf(database, other.spaceId),
];

describe("owner, other User and read-only key on every Door", () => {
  test.each(DOORS)("%s lists each User's own Accounts and Wallets only", async (door) => {
    const read = async (bearer: string, procedure: string) =>
      dataOf(await doors.call(door, { bearer, procedure }));
    const names = async (bearer: string) =>
      ACCOUNTS_READ.parse(await read(bearer, "accounts.list"))
        .data.map(({ name }) => name)
        .sort();
    const owned = ["Everyday", "Joint", "Old savings", "joint"];

    expect([await names(ownerKey), await names(readKey), await names(otherKey)]).toEqual([
      owned,
      owned,
      ["Their account"],
    ]);
    const walletRead = (id: string, name: string) => ({
      state: "ready",
      data: [{ id, name, institutionId: null }],
    });
    expect([
      await read(ownerKey, "wallets.list"),
      await read(readKey, "wallets.list"),
      await read(otherKey, "wallets.list"),
    ]).toEqual([
      walletRead(myWallet, "My Wallet"),
      walletRead(myWallet, "My Wallet"),
      walletRead(theirWallet, "Their Wallet"),
    ]);
  });

  test.each(DOORS)(
    "[control:B08-S1-ONE-403] %s answers one 403 body for another User's row and for a missing one, and writes nothing",
    async (door) => {
      const before = await rowsOfBoth();
      const textOf = async (procedure: string, input: Readonly<Record<string, unknown>>) => {
        const answer = await doors.call(door, { bearer: ownerKey, procedure, input });
        expect(refusalOf(answer)).toEqual(FORBIDDEN);
        return answer.ok ? "" : answer.text.replace(/"requestId":"[^"]+"/, '"requestId":""');
      };
      const missing = crypto.randomUUID();
      expect(await textOf("accounts.get", { id: theirs.id })).toBe(
        await textOf("accounts.get", { id: missing }),
      );
      expect(await textOf("accounts.update", { id: theirs.id, name: "Taken" })).toBe(
        await textOf("accounts.update", { id: missing, name: "Taken" }),
      );
      expect(await textOf("wallets.upsert", { id: theirWallet, name: "Taken" })).toBe(
        await textOf("wallets.upsert", { id: missing, name: "Taken" }),
      );
      expect(await rowsOfBoth()).toEqual(before);
    },
  );

  test("a walletId of another User and an unknown one answer the same 400 and write nothing", async () => {
    const before = await rowsOfBoth();
    const refusals = [];
    for (const walletId of [theirWallet, crypto.randomUUID()]) {
      for (const [procedure, input] of [
        ["accounts.createManual", { name: "New", kind: "checking", currency: "GBP" }],
        ["accounts.update", { id: mine.id, name: "New" }],
      ] as const) {
        const answer = await doors.call("rest", {
          bearer: ownerKey,
          procedure,
          input: { ...input, walletId },
        });
        refusals.push(refusalOf(answer));
      }
    }
    const refusal = {
      code: "BAD_REQUEST",
      reason: "walletId: no Wallet of this Space has this id",
    };
    expect(refusals).toEqual([refusal, refusal, refusal, refusal]);
    expect(await rowsOfBoth()).toEqual(before);
  });

  test.each(DOORS)("%s refuses each mutation of a read-only key by its Scope", async (door) => {
    const before = await rowsOfBoth();
    for (const [procedure, input] of [
      ["accounts.createManual", { name: "New", kind: "checking", currency: "GBP" }],
      ["accounts.update", { id: mine.id, name: "New" }],
      ["wallets.upsert", { name: "New" }],
    ] as const) {
      expect(refusalOf(await doors.call(door, { bearer: readKey, procedure, input }))).toEqual({
        code: "SCOPE_REQUIRED",
        requiredScope: "accounts.write",
      });
    }
    expect(await rowsOfBoth()).toEqual(before);
  });
});

describe("an MCP tool takes an Account by name or id", () => {
  const get = (bearer: string, id: string) =>
    doors.call("mcp", { bearer, procedure: "accounts.get", input: { id } });
  const reads = async (id: string) => dataOf(await get(readKey, id));

  test("a name reads its Account without regard to case, a disabled one among them", async () => {
    expect(await reads(" everyDAY ")).toMatchObject({ data: { id: mine.id, enabled: true } });
    expect(await reads("Old savings")).toMatchObject({
      data: { id: disabled.id, enabled: false },
    });
    expect(await reads(mine.id.toUpperCase())).toMatchObject({ data: { id: mine.id } });
  });

  test("a name with no match answers 400 with the names of this Space only", async () => {
    for (const name of ["Nowhere", theirs.name]) {
      expect(refusalOf(await get(readKey, name))).toEqual({
        code: "BAD_REQUEST",
        reason: `Unknown Account "${name}". Available: Everyday, Joint, Old savings, joint`,
      });
    }
  });

  test("a name that two Accounts share answers 400 with both ids and changes neither", async () => {
    const before = await rowsOfBoth();
    const [first, second] = [...twins].sort((a, b) => (a.id < b.id ? -1 : 1));
    const refusal = {
      code: "BAD_REQUEST",
      reason: `Multiple Accounts match "JOINT". Send one of these ids: ${first?.name} (${first?.id}), ${second?.name} (${second?.id})`,
    };
    expect(refusalOf(await get(readKey, "JOINT"))).toEqual(refusal);
    const update = { id: "JOINT", enabled: false };
    expect(
      refusalOf(
        await doors.call("mcp", {
          bearer: ownerKey,
          procedure: "accounts.update",
          input: update,
        }),
      ),
    ).toEqual(refusal);
    expect(await rowsOfBoth()).toEqual(before);
  });

  test("a key without accounts.read updates by id and gets no name resolved", async () => {
    const writeKey = await doors.mintKey(owner, ["accounts.write"]);
    const update = (id: string) =>
      doors.call("mcp", {
        bearer: writeKey,
        procedure: "accounts.update",
        input: { id, kind: "savings" },
      });
    for (const name of [mine.name, "Nowhere"]) {
      expect(refusalOf(await update(name))).toEqual({
        code: "SCOPE_REQUIRED",
        requiredScope: "accounts.read",
      });
    }
    expect(refusalOf(await update(theirs.id))).toEqual(FORBIDDEN);
    expect(dataOf(await update(mine.id))).toMatchObject({ id: mine.id, kind: "savings" });
  });

  test("REST refuses a name where an id belongs", async () => {
    const answer = await doors.call("rest", {
      bearer: ownerKey,
      procedure: "accounts.get",
      input: { id: "Everyday" },
    });
    expect(refusalOf(answer)).toEqual({
      code: "BAD_REQUEST",
      reason: "id: an Account id is a UUID",
    });
  });
});
