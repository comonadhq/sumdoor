import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import { findOrCreateTagByName } from "@sumdoor/db/queries/tags";
import {
  insertTransactions,
  searchTransactions,
  updateTransactionSnapshot,
} from "@sumdoor/db/queries/transactions";
import { accounts, categories, tags, transactions } from "@sumdoor/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { buildRegistry } from "../api/registry";
import { asService } from "../api/roles";
import { TAGS_READ } from "../services/ledger/tags";
import { TRANSACTIONS_READ } from "../services/ledger/transactions";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import {
  keepPatReadLastUsed,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  spaceIdOf,
} from "./harness";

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
let ids: Readonly<Record<"foreign" | "unpriced" | "held" | "pending" | "synthetic", string>>;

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

async function readOn(
  door: (typeof DOORS)[number],
  bearer: string,
  input?: Input,
  procedure: "transactions.list" | "transactions.search" = "transactions.list",
) {
  return TRANSACTIONS_READ.parse(dataOf(await doors.call(door, { bearer, procedure, input })));
}

async function readOnEachDoor(
  bearer: string,
  input: Input,
  procedure: "transactions.list" | "transactions.search" = "transactions.list",
) {
  const [first, ...rest] = await Promise.all(
    DOORS.map((door) => readOn(door, bearer, input, procedure)),
  );
  if (first === undefined) throw new Error("no Door answered");
  expect(rest).toEqual(rest.map(() => first));
  return first;
}

async function readTagsOn(door: (typeof DOORS)[number], bearer: string, input?: Input) {
  return TAGS_READ.parse(dataOf(await doors.call(door, { bearer, procedure: "tags.list", input })));
}

async function readTagsOnEachDoor(bearer: string, input?: Input) {
  const [first, ...rest] = await Promise.all(DOORS.map((door) => readTagsOn(door, bearer, input)));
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
    synthetic: crypto.randomUUID(),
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
        rawDescription: "UNPRICED REVIEW",
        accountId: account,
        currency: "EUR",
        status: "needs_review",
        bookedDate: "2026-06-09",
        amountMinor: null,
        fingerprint: null,
        ...NO_SNAPSHOT,
      },
      { ...posted(account, ids.pending, -300), status: "pending", bookedDate: "2026-06-08" },
      {
        ...posted(account, ids.synthetic, -50),
        kind: "adjustment",
        rawDescription: "SYNTHETIC ADJUSTMENT",
        synthetic: true,
        bookedDate: "2026-06-07",
      },
    ]);
    await insertTransactions(db, other.spaceId, [
      { ...posted(otherAccount, crypto.randomUUID(), -77), rawDescription: "OTHER SPACE ROW" },
      {
        ...posted(otherAccount, crypto.randomUUID(), -88),
        rawDescription: "OTHER SYNTHETIC ADJUSTMENT",
        synthetic: true,
        bookedDate: "2026-06-07",
      },
    ]);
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
        const filters = { status: ["needs_review"] };
        const listed = await readOnEachDoor(ownerKey, filters);
        const searched = await readOnEachDoor(
          ownerKey,
          { ...filters, query: "UNPRICED" },
          "transactions.search",
        );
        expect(itemsOf(searched)).toEqual(itemsOf(listed));
        expect(itemsOf(listed)).toMatchObject([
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
      expect(theirs.map(({ accountId }) => accountId)).toEqual([otherAccount, otherAccount]);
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

  test("[control:B09-S2-SYNTHETIC-DOOR] synthetic round-trips as a boolean on REST, tRPC, MCP and CLI, and refuses non-boolean REST values", async () => {
    const onlySynth = itemsOf(await readOnEachDoor(ownerKey, { synthetic: true }));
    expect(onlySynth.map(({ id }) => id)).toEqual([ids.synthetic]);
    expect(onlySynth.every(({ synthetic }) => synthetic)).toBe(true);

    const nonSynth = itemsOf(await readOnEachDoor(ownerKey, { synthetic: false }));
    expect(nonSynth.map(({ id }) => id).sort()).toEqual(
      [ids.foreign, ids.unpriced, ids.held, ids.pending].sort(),
    );
    expect(nonSynth.every(({ synthetic }) => !synthetic)).toBe(true);

    const cliSynth = await doors.cli(ownerKey, ["--json", "tx", "list", "--synthetic", "true"]);
    expect(
      itemsOf(TRANSACTIONS_READ.parse(JSON.parse(cliSynth.stdout))).map(({ id }) => id),
    ).toEqual([ids.synthetic]);

    const badRest = refusalOf(
      await doors.call("rest", {
        bearer: ownerKey,
        procedure: "transactions.list",
        input: { synthetic: "maybe" },
      }),
    );
    expect(badRest).toMatchObject({ code: "BAD_REQUEST" });
  });
});

test("[control:B09-S2-CLI-INTEGERS] search and Tag flags accept only base-10 integers", async () => {
  const search = ["tx", "search", "--query", "UNPRICED"];
  for (const { command, flag } of [
    { command: search, flag: "--amount-min-minor" },
    { command: search, flag: "--amount-max-minor" },
    { command: search, flag: "--limit" },
    { command: ["tags", "list"], flag: "--limit" },
  ]) {
    for (const value of ["0x10", "1e2", "1.5", "9007199254740992"]) {
      const result = await doors.cli(ownerKey, [...command, flag, value]);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(`${flag} takes a whole number`);
    }
  }
});

describe("transactions.search", () => {
  test("[control:B09-S2-SEARCH-DOORS] returns FTS and trigram fallback hits identically across all four Doors with ECB attribution", async () => {
    const ownerSpaceId = await spaceIdOf(database, OWNER_ID);
    const ftsDirect = await inService((db) =>
      searchTransactions(db, ownerSpaceId, { query: "GREENFIELD", limit: 20 }),
    );
    expect(ftsDirect.matchMode).toBe("fts");
    expect(ftsDirect.items.length).toBeGreaterThan(0);

    const ftsRead = await readOnEachDoor(
      SEED_PAT_READ,
      { query: "GREENFIELD", limit: 20 },
      "transactions.search",
    );
    expect(ftsRead.state).toBe("ready");
    expect(itemsOf(ftsRead).map(({ id }) => id)).toEqual(ftsDirect.items.map(({ id }) => id));
    expect(itemsOf(ftsRead).map(({ amountMinor }) => amountMinor)).toEqual(
      ftsDirect.items.map(({ amountMinor, currency }) => ({
        state: "ready" as const,
        data: { amountMinor: amountMinor ?? Number.NaN, currency },
      })),
    );

    const trgmDirect = await inService((db) =>
      searchTransactions(db, ownerSpaceId, { query: "BRIGHTWATE", limit: 20 }),
    );
    expect(trgmDirect.matchMode).toBe("trgm");
    expect(trgmDirect.items.length).toBeGreaterThan(0);

    const trgmRead = await readOnEachDoor(
      SEED_PAT_READ,
      { query: "BRIGHTWATE", limit: 20 },
      "transactions.search",
    );
    expect(trgmRead.state).toBe("ready");
    expect(itemsOf(trgmRead).map(({ id }) => id)).toEqual(trgmDirect.items.map(({ id }) => id));

    const cliSearch = await doors.cli(SEED_PAT_READ, [
      "--json",
      "tx",
      "search",
      "--query",
      "BRIGHTWATE",
      "--limit",
      "20",
    ]);
    expect(TRANSACTIONS_READ.parse(JSON.parse(cliSearch.stdout))).toEqual(trgmRead);

    const door = buildRegistry(appRouter).find(({ path }) => path === "transactions.search");
    expect(door?.mcp?.description).toContain(ECB_SOURCE);
  });

  test("[control:B09-S2-SEARCH-PARTIAL] answers partial history_shallow with completeFrom and undated coverage, and honours synthetic and cursor pagination", async () => {
    const withRows = await readOnEachDoor(
      SEED_PAT_READ,
      { query: "RIVERSIDE", dateFrom: "2025-10-15", dateTo: "2025-11-15", limit: 10 },
      "transactions.search",
    );
    expect(withRows).toMatchObject({
      state: "partial",
      reason: "history_shallow",
      completeFrom: "2025-11-01",
    });
    expect(itemsOf(withRows).length).toBeGreaterThan(0);

    const emptyPartial = await readOnEachDoor(
      SEED_PAT_READ,
      { query: "RIVERSIDE", dateFrom: "2025-10-01", dateTo: "2025-10-31", limit: 10 },
      "transactions.search",
    );
    expect(emptyPartial).toEqual({
      state: "partial",
      reason: "history_shallow",
      completeFrom: "2025-11-01",
      data: { items: [], nextCursor: null },
    });

    const undated = await readOnEachDoor(
      other.jwt,
      { query: "OTHER", dateFrom: "2026-06-01", dateTo: "2026-06-30" },
      "transactions.search",
    );
    expect(undated.state).toBe("partial");
    if (undated.state === "partial") {
      expect(undated.reason).toBe("history_shallow");
      expect(undated.completeFrom).toBeUndefined();
      expect(undated.data.items.length).toBe(2);
    }

    const synthOnly = await readOnEachDoor(
      ownerKey,
      { query: "ADJUSTMENT", synthetic: true },
      "transactions.search",
    );
    expect(itemsOf(synthOnly).map(({ id }) => id)).toEqual([ids.synthetic]);

    const walked: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await readOn(
        "rest",
        SEED_PAT_READ,
        { query: "GREENFIELD", limit: 10, ...(cursor === undefined ? {} : { cursor }) },
        "transactions.search",
      );
      walked.push(...itemsOf(page).map(({ id }) => id));
      cursor = page.state === "empty" ? null : page.data.nextCursor;
    } while (cursor !== null);
    const whole = itemsOf(
      await readOn(
        "trpc",
        SEED_PAT_READ,
        { query: "GREENFIELD", limit: 200 },
        "transactions.search",
      ),
    ).map(({ id }) => id);
    expect(walked).toEqual(whole);
  });

  test("[control:B09-S2-SEARCH-ISOLATION-REFUSALS] isolates other@ and refuses missing Scope and invalid inputs on all four Doors", async () => {
    for (const door of DOORS) {
      expect(await readOn(door, other.jwt, { query: "GREENFIELD" }, "transactions.search")).toEqual(
        { state: "empty" },
      );
      expect(
        itemsOf(await readOn(door, other.jwt, { query: "SYNTHETIC" }, "transactions.search")).every(
          ({ accountId }) => accountId === otherAccount,
        ),
      ).toBe(true);
    }

    const otherSpaceId = await spaceIdOf(database, OTHER_ID);
    const seededOther = await inService((db) =>
      searchTransactions(db, otherSpaceId, { query: "BUCHHANDLUNG" }),
    );
    expect(seededOther.items).toHaveLength(1);

    const profileKey = await doors.mintKey(owner, ["profile.read"]);
    for (const door of DOORS) {
      const refusal = async (bearer: string, input: Input) =>
        refusalOf(await doors.call(door, { bearer, procedure: "transactions.search", input }));
      expect(await refusal(profileKey, { query: "DOOR" })).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope: "transactions.read",
      });
      for (const input of [
        { query: "   " },
        { query: "DOOR", limit: 201 },
        { query: "DOOR", cursor: "bm90LWEtY3Vyc29y" },
        { query: "DOOR", dateFrom: "2026-10-02", dateTo: "2026-10-01" },
      ]) {
        expect(await refusal(ownerKey, input)).toMatchObject({ code: "BAD_REQUEST" });
      }
    }
  });

  test("[control:B09-S2-MCP-PAGE] an MCP search page at the default limit truncates, clears nextCursor, and a smaller limit walks all 37 rows on all four Doors", async () => {
    const query = { query: "GREENFIELD" };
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
            procedure: "transactions.search",
            input: query,
          }),
        ),
      );
    expect(truncated.data.items).toHaveLength(30);
    expect(truncated.meta.hint).toContain("smaller limit");

    const walk = async (door: (typeof DOORS)[number]) => {
      const walked: string[] = [];
      let cursor: string | null | undefined;
      do {
        const read = await readOn(
          door,
          SEED_PAT_READ,
          {
            ...query,
            limit: 20,
            ...(cursor === undefined ? {} : { cursor }),
          },
          "transactions.search",
        );
        walked.push(...itemsOf(read).map(({ id }) => id));
        cursor = read.state === "empty" ? null : read.data.nextCursor;
      } while (cursor !== null);
      return walked;
    };

    const [trpc, rest, mcp, cli] = await Promise.all([
      walk("trpc"),
      walk("rest"),
      walk("mcp"),
      walk("cli"),
    ]);
    expect(mcp).toHaveLength(37);
    expect(mcp).toEqual(trpc);
    expect(mcp).toEqual(rest);
    expect(mcp).toEqual(cli);

    const door = buildRegistry(appRouter).find(({ path }) => path === "transactions.search");
    expect(door?.mcp?.description).toContain(ECB_SOURCE);
    expect(door?.mcp?.description).not.toContain("50 to a page");
    expect(door?.mcp?.description).toContain("MCP response-size cap");
    expect(door?.mcp?.description).not.toContain("limit of 20");
  });
});

describe("tags.list", () => {
  test("[control:B09-S2-TAGS-DOORS] reads back seeded Tags on all four Doors, answers empty for 0 Tags, isolates Spaces, and enforces Scope", async () => {
    const seededTags = await readTagsOnEachDoor(SEED_PAT_READ);
    expect(seededTags).toEqual({
      state: "ready",
      data: [
        { id: "00000000-0000-4000-8005-000000000001", name: "Lisbon trip" },
        { id: "00000000-0000-4000-8005-000000000002", name: "Side project" },
      ],
    });

    const cliJson = await doors.cli(SEED_PAT_READ, ["--json", "tags", "list"]);
    expect(TAGS_READ.parse(JSON.parse(cliJson.stdout))).toEqual(seededTags);
    const cliTable = await doors.cli(SEED_PAT_READ, ["--table", "tags", "list"]);
    expect(cliTable.stdout).toContain("Lisbon trip");
    expect(cliTable.stdout).toContain("Side project");

    expect(await readTagsOnEachDoor(ownerKey)).toEqual({ state: "empty" });
    expect(await readTagsOnEachDoor(other.jwt)).toEqual({ state: "empty" });

    const [ownerTag, otherTag] = await inService(async (db) => {
      const a = await findOrCreateTagByName(db, owner.spaceId, "OwnerOnly");
      const b = await findOrCreateTagByName(db, other.spaceId, "OtherOnly");
      return [a.tag, b.tag] as const;
    });
    expect(await readTagsOnEachDoor(ownerKey)).toEqual({
      state: "ready",
      data: [{ id: ownerTag.id, name: "OwnerOnly" }],
    });
    expect(await readTagsOnEachDoor(other.jwt)).toEqual({
      state: "ready",
      data: [{ id: otherTag.id, name: "OtherOnly" }],
    });

    const profileKey = await doors.mintKey(owner, ["profile.read"]);
    for (const door of DOORS) {
      expect(
        refusalOf(await doors.call(door, { bearer: profileKey, procedure: "tags.list" })),
      ).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope: "transactions.read",
      });
    }
  });

  test("[control:B09-S2-TAGS-PAGINATION] bare MCP tags_list truncates 400 Tags while search and afterId with limit reach every Tag on all four Doors and refuse missing or cross-Space afterId identically", async () => {
    const bulkOwner = await doors.mintPerson("tx-tags-bulk", HOME);
    const bulkOther = await doors.mintPerson("tx-tags-bulk-other", HOME);
    try {
      const bulkKey = await doors.mintKey(bulkOwner, ["transactions.read"]);
      const tagCount = 400;
      const inserted = await inService(async (db) => {
        const rows = await db
          .insert(tags)
          .values(
            Array.from({ length: tagCount }, (_, index) => ({
              spaceId: bulkOwner.spaceId,
              name: `Tag-${String(index + 1).padStart(3, "0")}`,
            })),
          )
          .returning({ id: tags.id, name: tags.name });
        const [otherRow] = await db
          .insert(tags)
          .values({ spaceId: bulkOther.spaceId, name: "Tag-400" })
          .returning({ id: tags.id, name: tags.name });
        return { rows, otherId: otherRow?.id ?? "" };
      });
      expect(inserted.rows).toHaveLength(tagCount);
      expect(inserted.otherId).not.toBe("");

      const expectedAll = [...inserted.rows]
        .sort(
          (a, b) =>
            a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id),
        )
        .map(({ id, name }) => ({ id, name }));

      const bareMcp = z
        .object({
          state: z.literal("ready"),
          data: z.array(z.object({ id: z.guid(), name: z.string() })),
          meta: z.object({
            truncated: z.literal(true),
            hasNextPage: z.literal(true),
            returnedItems: z.int(),
            hint: z.string(),
          }),
        })
        .parse(
          dataOf(
            await doors.call("mcp", {
              bearer: bulkKey,
              procedure: "tags.list",
              input: {},
            }),
          ),
        );
      expect(bareMcp.data.length).toBeLessThan(tagCount);
      expect(bareMcp.meta.returnedItems).toBe(bareMcp.data.length);

      const trailingTarget = expectedAll.at(-1);
      if (trailingTarget === undefined) throw new Error("expected trailing Tag");
      const foundBySearch = await readTagsOnEachDoor(bulkKey, { search: "tag-400" });
      expect(foundBySearch).toEqual({ state: "ready", data: [trailingTarget] });

      const cliSearch = await doors.cli(bulkKey, ["--json", "tags", "list", "--search", "tag-400"]);
      expect(TAGS_READ.parse(JSON.parse(cliSearch.stdout))).toEqual(foundBySearch);

      const walkDoor = async (door: (typeof DOORS)[number]) => {
        const collected: { readonly id: string; readonly name: string }[] = [];
        let afterId: string | undefined;
        while (true) {
          const page = await readTagsOn(door, bulkKey, {
            limit: 200,
            ...(afterId === undefined ? {} : { afterId }),
          });
          if (page.state === "empty") break;
          expect(page.data.length).toBeLessThanOrEqual(200);
          collected.push(...page.data);
          afterId = page.data.at(-1)?.id;
        }
        return collected;
      };

      const [trpcAll, restAll, mcpAll, cliAll] = await Promise.all([
        walkDoor("trpc"),
        walkDoor("rest"),
        walkDoor("mcp"),
        walkDoor("cli"),
      ]);
      expect(trpcAll).toEqual(expectedAll);
      expect(restAll).toEqual(expectedAll);
      expect(mcpAll).toEqual(expectedAll);
      expect(cliAll).toEqual(expectedAll);

      const firstBatch = await doors.cli(bulkKey, ["--json", "tags", "list", "--limit", "200"]);
      const firstParsed = TAGS_READ.parse(JSON.parse(firstBatch.stdout));
      expect(firstParsed.state).toBe("ready");
      if (firstParsed.state === "ready") {
        const lastOfFirst = firstParsed.data.at(-1);
        if (lastOfFirst === undefined) throw new Error("expected last Tag of first batch");
        const secondBatch = await doors.cli(bulkKey, [
          "--json",
          "tags",
          "list",
          "--limit",
          "200",
          "--after-id",
          lastOfFirst.id,
        ]);
        const secondParsed = TAGS_READ.parse(JSON.parse(secondBatch.stdout));
        expect(secondParsed).toEqual({ state: "ready", data: expectedAll.slice(200) });
      }

      const missingId = crypto.randomUUID();
      for (const door of DOORS) {
        const missingRefusal = refusalOf(
          await doors.call(door, {
            bearer: bulkKey,
            procedure: "tags.list",
            input: { afterId: missingId },
          }),
        );
        const crossSpaceRefusal = refusalOf(
          await doors.call(door, {
            bearer: bulkKey,
            procedure: "tags.list",
            input: { afterId: inserted.otherId },
          }),
        );
        expect(missingRefusal).toMatchObject({ code: "BAD_REQUEST" });
        expect(crossSpaceRefusal).toEqual(missingRefusal);

        for (const badInput of [{ search: "   " }, { limit: 0 }, { limit: 501 }]) {
          expect(
            refusalOf(
              await doors.call(door, {
                bearer: bulkKey,
                procedure: "tags.list",
                input: badInput,
              }),
            ),
          ).toMatchObject({ code: "BAD_REQUEST" });
        }
      }
    } finally {
      await bulkOwner.user.drop();
      await bulkOther.user.drop();
    }
  });
});
