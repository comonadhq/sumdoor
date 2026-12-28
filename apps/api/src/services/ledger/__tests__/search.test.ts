import { afterAll, beforeAll, expect, test } from "bun:test";

import { accounts, transactions } from "@sumdoor/db/schema";

import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
} from "../../../__tests__/four-doors";
import { keepPatReadLastUsed, openDatabase, SEED_PAT_READ } from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import { ACCOUNTS_READ } from "../accounts";
import { SEARCH_READ } from "../search";
import { TRANSACTIONS_READ } from "../transactions";

const database = openDatabase();
let doors: FourDoors;
let restorePat: () => Promise<unknown>;
let owner: Person;
let other: Person;
beforeAll(async () => {
  doors = await openFourDoors(database);
  restorePat = await keepPatReadLastUsed(database);
  const home = { baseCurrency: "EUR", homeCountry: "DE" };
  owner = await doors.mintPerson("search", home);
  other = await doors.mintPerson("foreign-search", home);
  for (const { spaceId } of [owner, other]) {
    await asService(database, "read write", async (db) => {
      const accountId = crypto.randomUUID();
      await db.insert(accounts).values({
        id: accountId,
        spaceId,
        kind: "checking",
        classification: "asset",
        name: "Café Town",
        currency: "EUR",
        manual: true,
      });
      await db.insert(transactions).values({
        accountId,
        spaceId,
        status: "posted",
        amountMinor: 101,
        bookedDate: "2026-10-01",
        currency: "EUR",
        rawDescription: "TOWN MARKET",
        manual: true,
      });
    });
  }
});
afterAll(async () => {
  await owner.user.drop();
  await other.user.drop();
  await restorePat();
  await doors.close();
  await database.$client.end();
});

test("[control:B09-S6-SEARCH] global search preserves list shapes, order, default size, fallback and empty across all Doors", async () => {
  const bearer = SEED_PAT_READ;
  for (const [query, limit] of [
    ["travel", undefined],
    ["GREENFIELD", 2],
    ["BRIGHTWATE", 3],
    ["noneexistxyz", undefined],
  ] as const) {
    const input = limit ? { query, limit } : { query };
    const listed = TRANSACTIONS_READ.parse(
      dataOf(
        await doors.call("trpc", {
          bearer,
          procedure: "transactions.search",
          input: { query, limit: 20 },
        }),
      ),
    );
    const rows = listed.state === "empty" ? [] : listed.data.items.slice(0, limit ?? 5);
    const accountsRead = ACCOUNTS_READ.parse(
      dataOf(await doors.call("trpc", { bearer, procedure: "accounts.list", input: {} })),
    );
    const hits = accountsRead.data.filter((row) =>
      row.name.toLowerCase().includes(query.toLowerCase()),
    );
    if (query === "travel") {
      expect(rows).toHaveLength(5);
      expect(hits).toHaveLength(3);
    }
    if (query === "BRIGHTWATE") expect(rows.length).toBeGreaterThan(0);
    const expected =
      query === "noneexistxyz"
        ? { state: "empty" }
        : { state: "ready", data: { transactions: rows, accounts: hits } };
    for (const door of DOORS)
      expect(dataOf(await doors.call(door, { bearer, procedure: "search.global", input }))).toEqual(
        expected,
      );
  }
});
async function search(query: string) {
  const result = await doors.call("rest", {
    procedure: "search.global",
    bearer: SEED_PAT_READ,
    input: { query },
  });
  return SEARCH_READ.parse(dataOf(result));
}

test("global search treats NUL bytes as word separators", async () => {
  expect(await search("a\0b")).toEqual(await search("a b"));
  const wallet = await search("Travel\0Wallet");
  if (wallet.state !== "ready") throw new Error("expected Wallet hits");
  expect(wallet.data.accounts).toHaveLength(3);
});

test("global search returns no hits for a standalone combining accent", async () => {
  expect(await search("\u0301")).toEqual({ state: "empty" });
});

test("global search trims both Transaction and Account queries", async () => {
  const result = await search(" travel ");
  if (result.state !== "ready") throw new Error("expected travel hits");
  expect(result.data.transactions.map((row) => row.rawDescription)).toEqual(
    Array(5).fill("METROLINE TRAVEL"),
  );
  expect(result.data.accounts.map((row) => row.name)).toEqual([
    "Travel Wallet EUR",
    "Travel Wallet GBP",
    "Travel Wallet USD",
  ]);
});

test("scope filtering precedes the empty state and never exposes the other Space", async () => {
  const full = await doors.mintKey(owner, ["accounts.read", "transactions.read"]);
  const limited = await doors.mintKey(owner, ["transactions.read"]);
  const query = async (bearer: string, query: string) =>
    SEARCH_READ.parse(
      dataOf(await doors.call("rest", { procedure: "search.global", input: { query }, bearer })),
    );
  const answer = await query(full, "town");
  if (answer.state !== "ready") throw new Error("expected hits");
  expect(answer.data.accounts).toHaveLength(1);
  expect(answer.data.transactions).toHaveLength(1);
  expect(await query(other.jwt, "town")).not.toEqual(answer);
  expect(await query(limited, "town")).toEqual({
    state: "ready",
    data: { transactions: answer.data.transactions, accounts: [] },
  });
  expect(await query(full, "cafe")).toMatchObject({ state: "ready", data: { transactions: [] } });
  expect(await query(limited, "cafe")).toEqual({ state: "empty" });
  const denied = await doors.mintKey(owner, ["accounts.read"]);
  expect(
    await doors.call("rest", {
      procedure: "search.global",
      input: { query: "town" },
      bearer: denied,
    }),
  ).toMatchObject({
    status: 403,
    refusal: { code: "SCOPE_REQUIRED", requiredScope: "transactions.read" },
  });
  for (const input of [
    { query: "town", limit: 21 },
    { query: "town", cursor: "next" },
    { query: " " },
  ]) {
    expect(
      await doors.call("rest", { procedure: "search.global", input, bearer: full }),
    ).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
  }
});
