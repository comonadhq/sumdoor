import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import { insertTransactions, updateTransactionSnapshot } from "@sumdoor/db/queries/transactions";
import { accounts, categories, transactions } from "@sumdoor/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { buildRegistry } from "../api/registry";
import { asService } from "../api/roles";
import { TRANSACTIONS_READ } from "../services/ledger/transactions";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { keepPatReadLastUsed, openDatabase, OWNER_ID, SEED_PAT_READ, spaceIdOf } from "./harness";

const HOME = { homeCountry: "GB", baseCurrency: "GBP" };
const OCTOBER = { dateFrom: "2026-10-01", dateTo: "2026-10-31" };
const ECB_SOURCE = "Source: European Central Bank (ECB) euro foreign exchange reference rates";
const NO_SNAPSHOT = { baseAmountMinor: null, baseCurrency: null, fxRate: null, fxRateDate: null };

const database = openDatabase();

type Input = Readonly<Record<string, unknown>>;

let doors: FourDoors;
let restorePatRead: () => Promise<unknown>;
let owner: Person;
let other: Person;
let ownerKey: string;
let account: string;
let otherAccount: string;
let groceries: string;
let ids: Readonly<Record<"foreign" | "unpriced" | "held" | "pending", string>>;

const inService = <T>(run: (db: Db) => Promise<T>) => asService(database, "read write", run);

async function insertAccount({ spaceId }: Person, historyCompleteFrom: string | null) {
  const id = crypto.randomUUID();
  await inService((db) =>
    db.insert(accounts).values({
      id,
      spaceId,
      name: "Door account",
      kind: "checking",
      classification: "asset",
      currency: "EUR",
      manual: true,
      historyCompleteFrom,
    }),
  );
  return id;
}

const posted = (accountId: string, id: string, amountMinor: number) => ({
  id,
  accountId,
  currency: "EUR",
  status: "posted" as const,
  bookedDate: "2026-06-10",
  amountMinor,
  fingerprint: null,
  rawDescription: "DOOR ROW",
  ...NO_SNAPSHOT,
});

async function readOn(door: (typeof DOORS)[number], bearer: string, input?: Input) {
  return TRANSACTIONS_READ.parse(
    dataOf(await doors.call(door, { bearer, procedure: "transactions.list", input })),
  );
}

async function readOnEachDoor(bearer: string, input: Input) {
  const [first, ...rest] = await Promise.all(DOORS.map((door) => readOn(door, bearer, input)));
  if (first === undefined) throw new Error("no Door answered");
  expect(rest).toEqual(rest.map(() => first));
  return first;
}

const itemsOf = (read: z.output<typeof TRANSACTIONS_READ>) =>
  read.state === "empty" ? [] : read.data.items;

beforeAll(async () => {
  restorePatRead = await keepPatReadLastUsed(database);
  doors = await openFourDoors(database);
  owner = await doors.mintPerson("tx-owner", HOME);
  other = await doors.mintPerson("tx-other", HOME);
  ownerKey = await doors.mintKey(owner, ["transactions.read"]);
  account = await insertAccount(owner, "2026-05-01");
  otherAccount = await insertAccount(other, null);
  ids = {
    foreign: crypto.randomUUID(),
    unpriced: crypto.randomUUID(),
    held: crypto.randomUUID(),
    pending: crypto.randomUUID(),
  };
  await inService(async (db) => {
    const [category] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(isNull(categories.spaceId), eq(categories.slug, "groceries")));
    if (category === undefined) throw new Error("no seeded Category");
    groceries = category.id;
    await insertTransactions(db, owner.spaceId, [
      {
        ...posted(account, ids.foreign, -1000),
        categoryId: groceries,
        flowType: "discretionary_irregular",
        displayName: "Corner shop",
        originalAmountMinor: -1200,
        originalCurrency: "USD",
        baseAmountMinor: -850,
        baseCurrency: "GBP",
        fxRate: "0.8500000000",
        fxRateDate: "2026-06-10",
      },
      posted(account, ids.unpriced, 2500),
      {
        id: ids.held,
        accountId: account,
        currency: "EUR",
        status: "needs_review",
        bookedDate: "2026-06-09",
        amountMinor: null,
        fingerprint: null,
        ...NO_SNAPSHOT,
      },
      { ...posted(account, ids.pending, -300), status: "pending", bookedDate: "2026-06-08" },
    ]);
    await insertTransactions(db, other.spaceId, [posted(otherAccount, crypto.randomUUID(), -77)]);
  });
});

afterAll(async () => {
  await owner.user.drop();
  await other.user.drop();
  await doors.close();
  await restorePatRead();
  await database.$client.end();
});

describe("transactions.list", () => {
  test("[control:B09-S1-DOORS] gives pat-read the seeded month on every Door, with the integers the table stores", async () => {
    const read = await readOnEachDoor(SEED_PAT_READ, { ...OCTOBER, limit: 20 });
    const spaceId = await spaceIdOf(database, OWNER_ID);
    const stored = await inService((db) =>
      db
        .select({ id: transactions.id, amountMinor: transactions.amountMinor })
        .from(transactions)
        .where(eq(transactions.spaceId, spaceId)),
    );
    const amounts = new Map(stored.map((row) => [row.id, row.amountMinor]));

    expect(read.state).toBe("ready");
    expect(itemsOf(read)).toHaveLength(20);
    expect(itemsOf(read).map(({ amountMinor }) => amountMinor)).toEqual(
      itemsOf(read).map(({ id, currency }) => ({
        state: "ready" as const,
        data: { amountMinor: amounts.get(id) ?? Number.NaN, currency },
      })),
    );
  });

  test("[control:B09-S1-CURSOR] walks three seeded months over the cursor with no row twice and none left out", async () => {
    const period = { dateFrom: "2026-08-01", dateTo: "2026-10-31" };
    const whole = itemsOf(await readOn("trpc", SEED_PAT_READ, { ...period, limit: 200 }));
    const walked: string[] = [];
    let cursor: string | null | undefined;
    do {
      const read = await readOn("rest", SEED_PAT_READ, {
        ...period,
        limit: 25,
        ...(cursor === undefined ? {} : { cursor }),
      });
      walked.push(...itemsOf(read).map(({ id }) => id));
      cursor = read.state === "empty" ? null : read.data.nextCursor;
    } while (cursor !== null);

    expect(walked).toHaveLength(72);
    expect(walked).toEqual(whole.map(({ id }) => id));
  });

  describe("[control:B09-S1-MONEY-STATES]", () => {
    test("gives each amount that is not known its reason on every Door", async () => {
      const byId = new Map(
        itemsOf(await readOnEachDoor(ownerKey, {})).map((item) => [
          item.id,
          [item.amountMinor, item.baseAmountMinor, item.originalAmountMinor],
        ]),
      );
      const money = (amountMinor: number, currency: string) => ({
        state: "ready" as const,
        data: { amountMinor, currency },
      });
      const absent = (reason: "needs_review" | "missing_rate" | "no_original_amount") => ({
        state: "not_available" as const,
        reason,
      });

      expect(byId.get(ids.foreign)).toEqual([
        money(-1000, "EUR"),
        money(-850, "GBP"),
        money(-1200, "USD"),
      ]);
      expect(byId.get(ids.unpriced)).toEqual([
        money(2500, "EUR"),
        absent("missing_rate"),
        absent("no_original_amount"),
      ]);
      expect(byId.get(ids.held)).toEqual([
        absent("needs_review"),
        absent("needs_review"),
        absent("no_original_amount"),
      ]);
    });

    test("hides a stored FX snapshot on every Door when the amount is unknown", async () => {
      const snapshot = {
        baseAmountMinor: -850,
        baseCurrency: "GBP",
        fxRate: "0.8500000000",
        fxRateDate: "2026-06-10",
      };
      const written = await inService((tx) =>
        updateTransactionSnapshot(tx, owner.spaceId, ids.held, snapshot),
      );
      try {
        expect(written).toMatchObject({ ok: true, items: [{ transaction: snapshot }] });
        const read = await readOnEachDoor(ownerKey, { status: ["needs_review"] });
        expect(itemsOf(read)).toMatchObject([
          {
            id: ids.held,
            amountMinor: { state: "not_available", reason: "needs_review" },
            baseAmountMinor: { state: "not_available", reason: "needs_review" },
            fxRate: null,
            fxRateDate: null,
          },
        ]);
      } finally {
        await inService((tx) =>
          updateTransactionSnapshot(tx, owner.spaceId, ids.held, NO_SNAPSHOT),
        );
      }
    });
  });

  test("[control:B09-S1-ARRAY-FILTER] a filter with two values keeps the rows of both on every Door", async () => {
    const listed = async (input: Input) =>
      itemsOf(await readOnEachDoor(ownerKey, input)).map(({ id }) => id);
    expect(await listed({ status: ["pending", "needs_review"] })).toEqual([ids.held, ids.pending]);
    expect(await listed({ status: ["pending"] })).toEqual([ids.pending]);
  });

  test("[control:B09-S1-CLI] sumdoor tx list takes --from and a repeated --status, and --table prints the state word", async () => {
    const filters = ["--from", "2026-06-01", "--status", "pending", "--status", "needs_review"];
    const json = await doors.cli(ownerKey, ["--json", "tx", "list", ...filters]);
    const table = await doors.cli(ownerKey, ["--table", "transactions", "list", ...filters]);
    expect(itemsOf(TRANSACTIONS_READ.parse(JSON.parse(json.stdout))).map(({ id }) => id)).toEqual([
      ids.held,
      ids.pending,
    ]);
    expect(table.stdout.split("\n").find((line) => line.startsWith(ids.held))).toContain(
      "not_available",
    );
  });

  test("[control:B09-S1-PARTIAL] states the coverage of the period on every Door", async () => {
    const states = [];
    for (const input of [
      { dateFrom: "2025-10-31", dateTo: "2025-11-01", limit: 5 },
      { dateFrom: "2025-11-01", dateTo: "2025-11-01", limit: 5 },
      { limit: 5 },
      { dateFrom: "2025-10-01", dateTo: "2025-10-31" },
      { dateFrom: "2027-01-01" },
    ]) {
      const read = await readOnEachDoor(SEED_PAT_READ, input);
      const { data: _data, ...state } = { data: undefined, ...read };
      states.push([state, itemsOf(read).length]);
    }
    const partial = {
      state: "partial",
      reason: "history_shallow",
      completeFrom: "2025-11-01",
    } as const;
    expect(states).toEqual([
      [partial, 2],
      [{ state: "ready" }, 2],
      [{ state: "ready" }, 5],
      [partial, 0],
      [{ state: "empty" }, 0],
    ]);
  });

  test("[control:B09-S1-ISOLATION] gives another User none of the owner's rows, also by Account id", async () => {
    const mine = itemsOf(await readOnEachDoor(ownerKey, {}));
    expect(mine.map(({ id }) => id).sort()).toEqual(Object.values(ids).sort());
    for (const door of DOORS) {
      const theirs = itemsOf(await readOn(door, other.jwt));
      expect(theirs.map(({ accountId }) => accountId)).toEqual([otherAccount]);
      expect(await readOn(door, other.jwt, { accountId: [account] })).toEqual({ state: "empty" });
    }
  });

  test("[control:B09-S1-CATEGORY] names the Category and the Account of a row, and null for a row with no Category", async () => {
    const items = new Map(itemsOf(await readOn("trpc", ownerKey)).map((item) => [item.id, item]));
    expect(items.get(ids.foreign)).toMatchObject({
      accountName: "Door account",
      displayName: "Corner shop",
      category: { id: groceries, name: "Groceries" },
    });
    expect(items.get(ids.unpriced)?.category).toBeNull();
  });

  test("[control:B09-S1-REFUSALS] refuses a key without the Scope, a limit above 200, a foreign cursor and a period that ends before it starts", async () => {
    const profileKey = await doors.mintKey(owner, ["profile.read"]);
    for (const door of DOORS) {
      const refusal = async (bearer: string, input: Input) =>
        refusalOf(await doors.call(door, { bearer, procedure: "transactions.list", input }));
      expect(await refusal(profileKey, {})).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope: "transactions.read",
      });
      for (const input of [
        { limit: 201 },
        { cursor: "bm90LWEtY3Vyc29y" },
        { dateFrom: "2026-10-02", dateTo: "2026-10-01" },
      ]) {
        expect(await refusal(ownerKey, input)).toMatchObject({ code: "BAD_REQUEST" });
      }
    }
  });

  test("[control:B09-S1-MCP-PAGE] an MCP page at the default limit truncates, clears nextCursor, and a smaller limit walks all 72 rows", async () => {
    const period = { dateFrom: "2026-08-01", dateTo: "2026-10-31" };
    const truncated = z
      .object({
        state: z.enum(["ready", "partial"]),
        data: z.object({
          items: z.array(z.unknown()),
          nextCursor: z.null(),
        }),
        meta: z.object({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          hint: z.string(),
        }),
      })
      .parse(
        dataOf(
          await doors.call("mcp", {
            bearer: SEED_PAT_READ,
            procedure: "transactions.list",
            input: period,
          }),
        ),
      );
    expect(truncated.meta.hint).toContain("smaller limit");

    const walk = async (door: (typeof DOORS)[number]) => {
      const ids: string[] = [];
      let cursor: string | null | undefined;
      do {
        const read = await readOn(door, SEED_PAT_READ, {
          ...period,
          limit: 20,
          ...(cursor === undefined ? {} : { cursor }),
        });
        ids.push(...itemsOf(read).map(({ id }) => id));
        cursor = read.state === "empty" ? null : read.data.nextCursor;
      } while (cursor !== null);
      return ids;
    };

    const [trpc, rest, mcp, cli] = await Promise.all([
      walk("trpc"),
      walk("rest"),
      walk("mcp"),
      walk("cli"),
    ]);
    expect(mcp).toHaveLength(72);
    expect(mcp).toEqual(trpc);
    expect(mcp).toEqual(rest);
    expect(mcp).toEqual(cli);

    const door = buildRegistry(appRouter).find(({ path }) => path === "transactions.list");
    expect(door?.mcp?.description).toContain(ECB_SOURCE);
    expect(door?.mcp?.description).not.toContain("limit of 20");
  });
});
