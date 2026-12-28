import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import * as accountQueries from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import * as spaceQueries from "@sumdoor/db/queries/space_base_currency";
import { findOrCreateTagByName } from "@sumdoor/db/queries/tags";
import {
  getTransactionById,
  insertTransactions,
  searchTransactions,
  TRANSACTIONS_LIST_MAX_LIMIT,
  updateTransactionSnapshot,
} from "@sumdoor/db/queries/transactions";
import {
  accounts,
  activities,
  attachments,
  categories,
  importBatches,
  tags,
  transactions,
  transactionSplits,
} from "@sumdoor/db/schema";
import { FLOW_TYPES } from "@sumdoor/db/vocabularies";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import superjson from "superjson";
import { z } from "zod";

import { buildRegistry } from "../api/registry";
import { asService } from "../api/roles";
import { createApp } from "../app";
import { emit } from "../services/emission";
import { BALANCES_READ } from "../services/ledger/balances";
import { TAGS_READ } from "../services/ledger/tags";
import {
  TRANSACTION_DETAIL,
  TRANSACTIONS_BULK_RESULT,
  TRANSACTIONS_DELETE_RESULT,
  TRANSACTIONS_READ,
} from "../services/ledger/transactions";
import { createCallerFactory } from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import {
  type Answer,
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "./four-doors";
import {
  contextFor,
  keepPatReadLastUsed,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  spaceIdOf,
  userPrincipal,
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
    expect(truncated.data.items).toHaveLength(27);
    expect(truncated.data.items[0]).toMatchObject({ merchantId: null, logo: null });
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

function stripRequestId(answer: Answer): string {
  return answer.ok ? "" : answer.text.replace(/"requestId":"[^"]+"/, '"requestId":"<id>"');
}

async function spaceActivities(spaceId: string, types?: readonly string[]) {
  return inService((db) =>
    db
      .select()
      .from(activities)
      .where(
        types === undefined
          ? eq(activities.spaceId, spaceId)
          : and(eq(activities.spaceId, spaceId), inArray(activities.type, [...types])),
      )
      .orderBy(asc(activities.createdAt), asc(activities.id)),
  );
}

async function globalCategoryId(slug: string): Promise<string> {
  const [row] = await inService((db) =>
    db
      .select({ id: categories.id })
      .from(categories)
      .where(and(isNull(categories.spaceId), eq(categories.slug, slug))),
  );
  if (row === undefined) throw new Error(`no seeded global Category ${slug}`);
  return row.id;
}

describe("transactions.updateBulk, transactions.exclude, and transactions.delete (B09/S3)", () => {
  test("[control:B09-S3-UPDATE-BULK-DOORS] updates Category and Tags on all four Doors, enforces I5_locked_fields_survive and deriveFlowType(), keeps Splits intact, and emits I13_doors_emit_audit", async () => {
    const person = await doors.mintPerson("tx-bulk-update", HOME);
    const otherPerson = await doors.mintPerson("tx-bulk-other", HOME);
    try {
      const writeKey = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
      const readKey = await doors.mintKey(person, ["transactions.read"]);
      const rentId = await globalCategoryId("rent");
      const diningId = await globalCategoryId("pets");
      const otherCat = z.object({ id: z.guid() }).parse(
        dataOf(
          await doors.call("trpc", {
            bearer: otherPerson.jwt,
            procedure: "categories.create",
            input: { name: "Other Private Cat" },
          }),
        ),
      );

      const accId = await insertAccount(person, "2026-01-01");
      const otherAccId = await insertAccount(otherPerson, "2026-01-01");

      const rowOutflow = crypto.randomUUID();
      const rowInflow = crypto.randomUUID();
      const rowOverride = crypto.randomUUID();
      const rowLockedFlow = crypto.randomUUID();
      const rowSplit = crypto.randomUUID();
      const rowOther = crypto.randomUUID();

      await inService(async (db) => {
        await insertTransactions(db, person.spaceId, [
          {
            ...posted(accId, rowOutflow, -1200),
            bookedDate: "2026-06-15",
            rawDescription: "OUTFLOW ONE",
            notes: "keep my note",
          },
          {
            ...posted(accId, rowInflow, 50000),
            bookedDate: "2026-06-14",
            rawDescription: "INFLOW ONE",
            flowType: "income",
          },
          {
            ...posted(accId, rowOverride, -2000),
            bookedDate: "2026-06-13",
            rawDescription: "OVERRIDE ONE",
            flowType: "savings_investment",
            flowTypeOverride: "savings_investment",
          },
          {
            ...posted(accId, rowLockedFlow, -3000),
            bookedDate: "2026-06-12",
            rawDescription: "LOCKED FLOW",
            flowType: "fees_interest",
            lockedFields: ["flow_type"],
          },
          {
            ...posted(accId, rowSplit, -1000),
            bookedDate: "2026-06-11",
            rawDescription: "SPLIT PARENT",
          },
        ]);
        await db.insert(transactionSplits).values([
          {
            spaceId: person.spaceId,
            transactionId: rowSplit,
            amountMinor: -400,
            currency: "EUR",
            categoryId: groceries,
            flowType: "discretionary_irregular",
          },
          {
            spaceId: person.spaceId,
            transactionId: rowSplit,
            amountMinor: -600,
            currency: "EUR",
            categoryId: rentId,
            flowType: "essential_regular",
          },
        ]);
        await insertTransactions(db, otherPerson.spaceId, [
          { ...posted(otherAccId, rowOther, -500), rawDescription: "FOREIGN TXN" },
        ]);
      });

      // Read-back across all four Doors for Category assignment (one Door per write, read back on all 4)
      const expectedCategory = [rentId, diningId, groceries, rentId] as const;
      for (let i = 0; i < DOORS.length; i += 1) {
        const door = DOORS[i];
        const targetCategory = expectedCategory[i];
        if (door === undefined || targetCategory === undefined) continue;
        const written = TRANSACTIONS_BULK_RESULT.parse(
          dataOf(
            await doors.call(door, {
              bearer: writeKey,
              procedure: "transactions.updateBulk",
              input: {
                ids: [rowOutflow, rowInflow, rowOverride, rowLockedFlow, rowSplit],
                categoryId: targetCategory,
              },
            }),
          ),
        );
        expect(written.count).toBe(5);
        const listed = itemsOf(await readOnEachDoor(writeKey, {}));
        const byId = new Map(listed.map((row) => [row.id, row]));
        expect(byId.get(rowOutflow)?.category?.id).toBe(targetCategory);
        expect(byId.get(rowInflow)?.category?.id).toBe(targetCategory);
        expect(byId.get(rowOverride)?.category?.id).toBe(targetCategory);
        expect(byId.get(rowLockedFlow)?.category?.id).toBe(targetCategory);
        expect(byId.get(rowSplit)?.category?.id).toBe(targetCategory);
      }

      // I5_locked_fields_survive + deriveFlowType() + Splits preserved + single-field leaves notes intact
      const [outflowDetail, inflowDetail, overrideDetail, lockedFlowDetail, splitDetail] =
        await inService((db) =>
          Promise.all([
            getTransactionById(db, person.spaceId, rowOutflow),
            getTransactionById(db, person.spaceId, rowInflow),
            getTransactionById(db, person.spaceId, rowOverride),
            getTransactionById(db, person.spaceId, rowLockedFlow),
            getTransactionById(db, person.spaceId, rowSplit),
          ]),
        );

      expect(outflowDetail?.lockedFields).toEqual(["category_id"]);
      expect(outflowDetail?.lockedFields).not.toContain("flow_type");
      expect(outflowDetail?.flowType).toBe("essential_regular");
      expect(outflowDetail?.notes).toBe("keep my note");

      expect(inflowDetail?.flowType).toBe("income");
      expect(inflowDetail?.lockedFields).toEqual(["category_id"]);

      expect(overrideDetail?.flowType).toBe("savings_investment");
      expect(overrideDetail?.flowTypeOverride).toBe("savings_investment");
      expect(overrideDetail?.lockedFields).toEqual(["category_id"]);

      expect(lockedFlowDetail?.flowType).toBe("fees_interest");
      expect(lockedFlowDetail?.lockedFields).toEqual(["flow_type", "category_id"]);

      expect(splitDetail?.categoryId).toBe(rentId);
      expect(
        splitDetail?.splits.map((s) => ({
          amountMinor: s.amountMinor,
          categoryId: s.categoryId,
          flowType: s.flowType,
        })),
      ).toEqual(
        expect.arrayContaining([
          { amountMinor: -400, categoryId: groceries, flowType: "discretionary_irregular" },
          { amountMinor: -600, categoryId: rentId, flowType: "essential_regular" },
        ]),
      );

      // Clearing Category via CLI flags (--no-category-id) re-derives outflow to uncategorised and keeps category_id lock
      const clearedCli = await doors.cli(writeKey, [
        "--json",
        "tx",
        "update-bulk",
        "--id",
        rowOutflow,
        "--no-category-id",
      ]);
      expect(clearedCli.exitCode).toBe(0);
      const afterClear = await inService((db) =>
        getTransactionById(db, person.spaceId, rowOutflow),
      );
      expect(afterClear?.categoryId).toBeNull();
      expect(afterClear?.flowType).toBe("uncategorised");
      expect(afterClear?.lockedFields).toEqual(["category_id"]);

      // Bulk Tags: add existing + newly created Tag in one tx, preserving existing Tags and emitting tag_created + 1 transaction_updated per row
      const existingTag = await inService((db) =>
        findOrCreateTagByName(db, person.spaceId, "ExistingTag"),
      );
      await doors.call("trpc", {
        bearer: writeKey,
        procedure: "transactions.updateBulk",
        input: { ids: [rowOutflow], addTags: ["ExistingTag"] },
      });

      const beforeTagActs = await spaceActivities(person.spaceId, [
        "tag_created",
        "transaction_updated",
      ]);
      const tagged = TRANSACTIONS_BULK_RESULT.parse(
        dataOf(
          await doors.call("rest", {
            bearer: writeKey,
            procedure: "transactions.updateBulk",
            input: {
              ids: [rowOutflow, rowInflow],
              addTags: ["BrandNewTag", "ExistingTag"],
            },
          }),
        ),
      );
      expect(tagged.count).toBe(2);

      const [outflowTagged, inflowTagged] = await inService((db) =>
        Promise.all([
          getTransactionById(db, person.spaceId, rowOutflow),
          getTransactionById(db, person.spaceId, rowInflow),
        ]),
      );
      expect(outflowTagged?.tags.map((t) => t.name).sort()).toEqual([
        "BrandNewTag",
        existingTag.tag.name,
      ]);
      expect(inflowTagged?.tags.map((t) => t.name).sort()).toEqual([
        "BrandNewTag",
        existingTag.tag.name,
      ]);

      const afterTagActs = (
        await spaceActivities(person.spaceId, ["tag_created", "transaction_updated"])
      ).slice(beforeTagActs.length);
      const tagCreatedActs = afterTagActs.filter((a) => a.type === "tag_created");
      expect(tagCreatedActs).toHaveLength(1);
      expect(tagCreatedActs[0]).toMatchObject({
        band: "audit",
        actorKind: "agent",
        actorId: person.user.id,
        door: "rest",
      });
      const txTagActs = afterTagActs.filter((a) => a.type === "transaction_updated");
      expect(txTagActs).toHaveLength(2);
      for (const act of txTagActs) {
        expect(act.band).toBe("audit");
        expect(act.actorKind).toBe("agent");
        expect(act.actorId).toBe(person.user.id);
        expect(act.door).toBe("rest");
        expect(act.undo).toMatchObject({ op: "transaction.revert" });
      }

      // Remove Tag via CLI flags
      const detachedCli = await doors.cli(writeKey, [
        "--json",
        "tx",
        "update-bulk",
        "--id",
        rowOutflow,
        "--remove-tag",
        "BrandNewTag",
        "--remove-tag",
        "NeverCreatedTag",
      ]);
      expect(detachedCli.exitCode).toBe(0);
      const afterDetach = await inService((db) =>
        getTransactionById(db, person.spaceId, rowOutflow),
      );
      expect(afterDetach?.tags.map((t) => t.name)).toEqual(["ExistingTag"]);
      expect(await readTagsOnEachDoor(writeKey, { search: "NeverCreatedTag" })).toEqual({
        state: "empty",
      });

      const mixed = await doors.call("rest", {
        bearer: writeKey,
        procedure: "transactions.updateBulk",
        requestId: "mixed-removal",
        input: { ids: [rowOutflow, rowInflow], removeTags: ["BrandNewTag"] },
      });
      expect(dataOf(mixed)).toEqual({ updatedIds: [rowInflow], count: 1 });
      const mixedAudit = (await spaceActivities(person.spaceId, ["transaction_updated"])).filter(
        (row) => row.correlationId === "mixed-removal",
      );
      expect(mixedAudit).toHaveLength(2);
      expect(
        mixedAudit.find((row) => row.dedupKey === `${rowOutflow}:mixed-removal`)?.undo,
      ).toBeNull();
      expect(
        mixedAudit.find((row) => row.dedupKey === `${rowInflow}:mixed-removal`)?.undo,
      ).toMatchObject({
        op: "transaction.revert",
        tags: { op: "attach" },
      });

      // Refusals: foreign/missing Category 400 byte-identical, foreign/missing Transaction 403 byte-identical, 201 ceiling 400, pat-read 403 SCOPE_REQUIRED, 0 Activities
      const actCountBeforeRefusals = (await spaceActivities(person.spaceId)).length;
      const missingCatId = crypto.randomUUID();
      const missingTxnId = crypto.randomUUID();
      for (const door of DOORS) {
        const readOnlyRefusal = refusalOf(
          await doors.call(door, {
            bearer: readKey,
            procedure: "transactions.updateBulk",
            input: { ids: [rowOutflow], categoryId: rentId },
          }),
        );
        expect(readOnlyRefusal).toMatchObject({
          code: "SCOPE_REQUIRED",
          requiredScope: "transactions.write",
        });

        const foreignCatRes = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.updateBulk",
          input: { ids: [rowOutflow], categoryId: otherCat.id },
          requestId: "same-cat",
        });
        const missingCatRes = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.updateBulk",
          input: { ids: [rowOutflow], categoryId: missingCatId },
          requestId: "same-cat",
        });
        expect(refusalOf(foreignCatRes)).toMatchObject({ code: "BAD_REQUEST" });
        expect(stripRequestId(foreignCatRes)).toBe(stripRequestId(missingCatRes));

        const foreignTxnRes = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.updateBulk",
          input: { ids: [rowOutflow, rowOther], addTags: ["ShouldNotCreateTag"] },
          requestId: "same-txn",
        });
        const missingTxnRes = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.updateBulk",
          input: { ids: [rowOutflow, missingTxnId], addTags: ["ShouldNotCreateTag"] },
          requestId: "same-txn",
        });
        expect(refusalOf(foreignTxnRes)).toMatchObject({ code: "FORBIDDEN" });
        expect(stripRequestId(foreignTxnRes)).toBe(stripRequestId(missingTxnRes));

        const tooMany = refusalOf(
          await doors.call(door, {
            bearer: writeKey,
            procedure: "transactions.updateBulk",
            input: {
              ids: Array.from({ length: 201 }, () => crypto.randomUUID()),
              categoryId: rentId,
            },
          }),
        );
        expect(tooMany).toMatchObject({ code: "BAD_REQUEST" });
      }
      expect(await readTagsOnEachDoor(writeKey, { search: "ShouldNotCreateTag" })).toEqual({
        state: "empty",
      });
      expect((await spaceActivities(person.spaceId)).length).toBe(actCountBeforeRefusals);
    } finally {
      await person.user.drop();
      await otherPerson.user.drop();
    }
  });

  test.each(["removeTags", "addTags", "categoryId"] as const)(
    "audits a bulk no-op for %s once per Transaction without offering an inverse",
    async (field) => {
      const person = await doors.mintPerson("tx-bulk-noop", HOME);
      try {
        const bearer = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
        const procedure = "transactions.updateBulk";
        const accId = await insertAccount(person, "2026-01-01");
        const first = crypto.randomUUID();
        const second = crypto.randomUUID();
        const selected = [first, second];
        await inService((db) =>
          insertTransactions(db, person.spaceId, [
            posted(accId, first, -100),
            posted(accId, second, -200),
          ]),
        );
        const edits = { categoryId: groceries, addTags: ["Attached"] };
        const setup = await doors.call("rest", {
          bearer,
          procedure,
          input: { ids: selected, ...edits },
        });
        expect(dataOf(setup)).toEqual({ updatedIds: selected, count: 2 });
        const readRows = () =>
          inService((db) =>
            Promise.all(selected.map((id) => getTransactionById(db, person.spaceId, id))),
          );
        const before = await readRows();
        const requestId = "bulk-noop";
        const values = { ...edits, removeTags: ["Absent"] };
        const result = await doors.call("rest", {
          bearer,
          procedure,
          requestId,
          input: { ids: [...selected, first.toUpperCase()], [field]: values[field] },
        });
        expect(dataOf(result)).toEqual({ updatedIds: [], count: 0 });
        expect(await readRows()).toEqual(before);
        expect(await readTagsOn("rest", bearer, { search: "Absent" })).toEqual({ state: "empty" });
        const audit = (await spaceActivities(person.spaceId)).filter(
          (row) => row.correlationId === requestId,
        );
        expect(audit).toHaveLength(2);
        for (const transactionId of selected) {
          expect(
            audit.find((row) => row.dedupKey === `${transactionId}:${requestId}`),
          ).toMatchObject({
            type: "transaction_updated",
            band: "audit",
            actorKind: "agent",
            actorId: person.user.id,
            door: "rest",
            payload: { transactionId, diff: [], lockedFields: ["category_id"] },
            undo: null,
          });
        }
      } finally {
        await person.user.drop();
      }
    },
  );

  test("refuses a bulk no-op with a missing, foreign or removed Transaction before audit", async () => {
    const person = await doors.mintPerson("tx-bulk-refusal", HOME);
    try {
      const bearer = await doors.mintKey(person, ["transactions.write"]);
      const accId = await insertAccount(person, "2026-01-01");
      const visible = crypto.randomUUID();
      const removed = crypto.randomUUID();
      await inService((db) =>
        insertTransactions(db, person.spaceId, [
          posted(accId, visible, -100),
          { ...posted(accId, removed, -200), removedAt: "2026-06-11T00:00:00Z" },
        ]),
      );
      const before = await spaceActivities(person.spaceId);
      const answers = [];
      for (const id of [crypto.randomUUID(), ids.foreign, removed]) {
        const refused = await doors.call("rest", {
          bearer,
          procedure: "transactions.updateBulk",
          input: { ids: [visible, id], removeTags: ["Absent"] },
        });
        expect(refused).toMatchObject({ ok: false, status: 403, refusal: { code: "FORBIDDEN" } });
        answers.push(stripRequestId(refused));
      }
      expect(new Set(answers).size).toBe(1);
      expect(await spaceActivities(person.spaceId)).toEqual(before);
    } finally {
      await person.user.drop();
    }
  });

  test("adds and removes İstanbul by the same Tag name in a bulk update", async () => {
    const person = await doors.mintPerson("tx-bulk-istanbul", HOME);
    try {
      const bearer = await doors.mintKey(person, ["transactions.write"]);
      const accId = await insertAccount(person, "2026-01-01");
      const id = crypto.randomUUID();
      await inService((db) => insertTransactions(db, person.spaceId, [posted(accId, id, -100)]));
      const update = (edits: Input) =>
        doors.call("rest", {
          bearer,
          procedure: "transactions.updateBulk",
          requestId: crypto.randomUUID(),
          input: { ids: [id], ...edits },
        });
      const readTags = async () =>
        (await inService((db) => getTransactionById(db, person.spaceId, id)))?.tags;
      const changed = { updatedIds: [id], count: 1 };
      expect(dataOf(await update({ addTags: ["İstanbul"] }))).toEqual(changed);
      expect(await readTags()).toMatchObject([{ name: "İstanbul" }]);
      const removed = await update({ removeTags: ["İstanbul"] });
      expect(await readTags()).toEqual([]);
      expect(dataOf(removed)).toEqual(changed);

      const names = ["  İstanbul  ", "i\u0307stanbul", "istanbul"];
      const expected = new Set<string>();
      for (const name of names) {
        const { tag } = await inService((db) => findOrCreateTagByName(db, person.spaceId, name));
        expected.add(tag.id);
      }
      expect(dataOf(await update({ addTags: names }))).toEqual(changed);
      expect((await readTags())?.map((tag) => tag.id).sort()).toEqual([...expected].sort());
      expect(dataOf(await update({ removeTags: names }))).toEqual(changed);
      expect(await readTags()).toEqual([]);

      const before = await spaceActivities(person.spaceId);
      const conflict = await update({ addTags: [" New ", "İstanbul"], removeTags: ["İSTANBUL"] });
      expect(conflict).toMatchObject({ ok: false, status: 400, refusal: { code: "BAD_REQUEST" } });
      expect(await spaceActivities(person.spaceId)).toEqual(before);
      expect(await readTags()).toEqual([]);
    } finally {
      await person.user.drop();
    }
  });

  test("adds and removes 115 distinct Tags across 200 Transactions over REST without MAX_PARAMETERS_EXCEEDED", async () => {
    const person = await doors.mintPerson("tx-bulk-tags-max", HOME);
    try {
      const writeKey = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
      const accId = await insertAccount(person, "2026-01-01");
      const txnIds = Array.from({ length: 200 }, () => crypto.randomUUID());
      const tagNames = Array.from(
        { length: 115 },
        (_, i) => `BulkMaxTag-${String(i).padStart(3, "0")}`,
      );

      await inService(async (db) => {
        await insertTransactions(
          db,
          person.spaceId,
          txnIds.map((id, i) => ({
            ...posted(accId, id, -(i + 1) * 10),
            bookedDate: "2026-06-15",
            rawDescription: `BULK TAG MAX ${i}`,
          })),
        );
      });

      const addAnswer = await doors.call("rest", {
        bearer: writeKey,
        procedure: "transactions.updateBulk",
        input: { ids: txnIds, addTags: tagNames },
      });
      expect(addAnswer.ok).toBe(true);
      const added = TRANSACTIONS_BULK_RESULT.parse(dataOf(addAnswer));
      expect(added.count).toBe(200);

      const firstTxn = txnIds[0];
      if (firstTxn === undefined) throw new Error("expected first transaction id");
      const withTags = await inService((db) => getTransactionById(db, person.spaceId, firstTxn));
      expect(withTags?.tags).toHaveLength(115);

      const removeAnswer = await doors.call("rest", {
        bearer: writeKey,
        procedure: "transactions.updateBulk",
        input: { ids: txnIds, removeTags: tagNames },
      });
      expect(removeAnswer.ok).toBe(true);
      const removed = TRANSACTIONS_BULK_RESULT.parse(dataOf(removeAnswer));
      expect(removed.count).toBe(200);

      const withoutTags = await inService((db) => getTransactionById(db, person.spaceId, firstTxn));
      expect(withoutTags?.tags).toEqual([]);
    } finally {
      await person.user.drop();
    }
  }, 30_000);

  test("[control:B09-S3-EXCLUDE-DOORS] excludes and restores posted rows on all four Doors, refuses non-posted/non-excluded all-or-nothing, and updates accounts.balances after commit", async () => {
    const person = await doors.mintPerson("tx-exclude", HOME);
    const otherPerson = await doors.mintPerson("tx-exclude-other", HOME);
    try {
      const writeKey = await doors.mintKey(person, [
        "transactions.read",
        "transactions.write",
        "accounts.read",
        "accounts.write",
      ]);
      const readKey = await doors.mintKey(person, ["transactions.read"]);
      const gbpAccountId = crypto.randomUUID();
      await inService((db) =>
        db.insert(accounts).values({
          id: gbpAccountId,
          spaceId: person.spaceId,
          name: "Exclude GBP",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
          historyCompleteFrom: "2026-06-01",
        }),
      );
      const otherAccId = await insertAccount(otherPerson, "2026-06-01");

      const postedA = crypto.randomUUID();
      const postedB = crypto.randomUUID();
      const pendingRow = crypto.randomUUID();
      const reviewRow = crypto.randomUUID();
      const otherRow = crypto.randomUUID();

      await inService(async (db) => {
        await insertTransactions(db, person.spaceId, [
          {
            id: postedA,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "posted",
            bookedDate: "2026-06-02",
            amountMinor: -2500,
            fingerprint: null,
            rawDescription: "POSTED A",
            baseAmountMinor: -2500,
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: "2026-06-02",
          },
          {
            id: postedB,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "posted",
            bookedDate: "2026-06-02",
            amountMinor: -1500,
            fingerprint: null,
            rawDescription: "POSTED B",
            baseAmountMinor: -1500,
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: "2026-06-02",
          },
          {
            id: pendingRow,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "pending",
            bookedDate: "2026-06-03",
            amountMinor: -400,
            fingerprint: null,
            rawDescription: "PENDING ROW",
            ...NO_SNAPSHOT,
          },
          {
            id: reviewRow,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "needs_review",
            bookedDate: "2026-06-03",
            amountMinor: null,
            fingerprint: null,
            rawDescription: "REVIEW ROW",
            ...NO_SNAPSHOT,
          },
        ]);
        await insertTransactions(db, otherPerson.spaceId, [
          { ...posted(otherAccId, otherRow, -100), rawDescription: "OTHER EXCLUDE" },
        ]);
      });

      // Set opening anchor Valuation on 2026-06-01 = 100_000 -> rolled balance on 2026-06-05 = 96_000
      dataOf(
        await doors.call("trpc", {
          bearer: writeKey,
          procedure: "accounts.setValuation",
          input: {
            id: gbpAccountId,
            date: "2026-06-01",
            value: { amountMinor: 100_000, currency: "GBP" },
            kind: "opening_anchor",
          },
        }),
      );

      const balanceOn = async (date: string) => {
        const read = BALANCES_READ.parse(
          dataOf(
            await doors.call("trpc", {
              bearer: writeKey,
              procedure: "accounts.balances",
              input: { date },
            }),
          ),
        );
        if (read.state !== "ready" && read.state !== "partial") {
          throw new Error(`unexpected balance state ${read.state}`);
        }
        const entry = read.data.accounts.find((a) => a.accountId === gbpAccountId);
        return entry?.balance.state === "ready" ? entry.balance.data.amountMinor : null;
      };
      expect(await balanceOn("2026-06-05")).toBe(96_000);

      // Refusals: pending & needs_review rows refused 409 not_posted all-or-nothing, 0 snapshot runs, 0 Activities
      const snapCountBefore = (await spaceActivities(person.spaceId, ["balances_snapshotted"]))
        .length;
      const actCountBefore = (await spaceActivities(person.spaceId)).length;
      for (const badId of [pendingRow, reviewRow]) {
        expect(
          refusalOf(
            await doors.call("rest", {
              bearer: writeKey,
              procedure: "transactions.exclude",
              input: { ids: [postedA, badId], excluded: true },
            }),
          ),
        ).toEqual({ code: "CONFLICT", reason: "not_posted" });
      }
      expect(
        refusalOf(
          await doors.call("trpc", {
            bearer: writeKey,
            procedure: "transactions.exclude",
            input: { ids: [postedA], excluded: false },
          }),
        ),
      ).toEqual({ code: "CONFLICT", reason: "not_excluded" });
      expect((await spaceActivities(person.spaceId, ["balances_snapshotted"])).length).toBe(
        snapCountBefore,
      );
      expect((await spaceActivities(person.spaceId)).length).toBe(actCountBefore);
      expect(await balanceOn("2026-06-05")).toBe(96_000);

      // Exclude and restore on each of the four Doors + verify balance read-back, status lock, and I13_doors_emit_audit
      for (const door of DOORS) {
        const actsBeforeDoor = (await spaceActivities(person.spaceId, ["transaction_updated"]))
          .length;
        const excludedRes = TRANSACTIONS_BULK_RESULT.parse(
          dataOf(
            await doors.call(door, {
              bearer: writeKey,
              procedure: "transactions.exclude",
              input: { ids: [postedA, postedB], excluded: true },
            }),
          ),
        );
        expect(excludedRes).toEqual({ updatedIds: [postedA, postedB], count: 2 });
        expect(await balanceOn("2026-06-05")).toBe(100_000);

        const listedExcluded = itemsOf(await readOnEachDoor(writeKey, { status: ["excluded"] }));
        expect(listedExcluded.map((r) => r.id).sort()).toEqual([postedA, postedB].sort());
        const detailExcluded = await inService((db) =>
          getTransactionById(db, person.spaceId, postedA),
        );
        expect(detailExcluded?.status).toBe("excluded");
        expect(detailExcluded?.removedAt).toBeNull();
        expect(detailExcluded?.lockedFields).toContain("status");

        const excludeActs = (await spaceActivities(person.spaceId, ["transaction_updated"])).slice(
          actsBeforeDoor,
        );
        expect(excludeActs).toHaveLength(2);
        for (const act of excludeActs) {
          expect(act).toMatchObject({
            band: "audit",
            actorKind: "agent",
            actorId: person.user.id,
            door,
            undo: { op: "transaction.revert", columns: { before: { status: "posted" } } },
          });
        }

        const restoredRes = TRANSACTIONS_BULK_RESULT.parse(
          dataOf(
            await doors.call(door, {
              bearer: writeKey,
              procedure: "transactions.exclude",
              input: { ids: [postedA, postedB], excluded: false },
            }),
          ),
        );
        expect(restoredRes).toEqual({ updatedIds: [postedA, postedB], count: 2 });
        expect(await balanceOn("2026-06-05")).toBe(96_000);

        const restoreActs = (await spaceActivities(person.spaceId, ["transaction_updated"])).slice(
          actsBeforeDoor + 2,
        );
        expect(restoreActs).toHaveLength(2);
        for (const act of restoreActs) {
          expect(act).toMatchObject({
            band: "audit",
            actorKind: "agent",
            actorId: person.user.id,
            door,
            undo: { op: "transaction.revert", columns: { before: { status: "excluded" } } },
          });
        }
      }

      // CLI flags round-trip
      const cliExclude = await doors.cli(writeKey, [
        "--json",
        "tx",
        "exclude",
        "--id",
        postedB,
        "--excluded",
        "true",
      ]);
      expect(cliExclude.exitCode).toBe(0);
      expect(await balanceOn("2026-06-05")).toBe(97_500);

      // pat-read 403 SCOPE_REQUIRED, other@ 403 byte-identical to missing id, 201 ceiling 400
      const missingId = crypto.randomUUID();
      for (const door of DOORS) {
        expect(
          refusalOf(
            await doors.call(door, {
              bearer: readKey,
              procedure: "transactions.exclude",
              input: { ids: [postedA], excluded: true },
            }),
          ),
        ).toMatchObject({ code: "SCOPE_REQUIRED", requiredScope: "transactions.write" });

        const foreignRes = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.exclude",
          input: { ids: [otherRow], excluded: true },
          requestId: "same-exc",
        });
        const missingRes = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.exclude",
          input: { ids: [missingId], excluded: true },
          requestId: "same-exc",
        });
        expect(refusalOf(foreignRes)).toMatchObject({ code: "FORBIDDEN" });
        expect(stripRequestId(foreignRes)).toBe(stripRequestId(missingRes));

        expect(
          refusalOf(
            await doors.call(door, {
              bearer: writeKey,
              procedure: "transactions.exclude",
              input: {
                ids: Array.from({ length: 201 }, () => crypto.randomUUID()),
                excluded: true,
              },
            }),
          ),
        ).toMatchObject({ code: "BAD_REQUEST" });
      }
    } finally {
      await person.user.drop();
      await otherPerson.user.drop();
    }
  });

  test("[control:B09-S3-DELETE-CONFIRM] enforces Confirm token flow, refusal-before-mint order, G20 soft removal, undo diff, and balance read-back on all four Doors", async () => {
    const person = await doors.mintPerson("tx-delete", HOME);
    const otherPerson = await doors.mintPerson("tx-delete-other", HOME);
    try {
      const writeKey = await doors.mintKey(person, [
        "transactions.read",
        "transactions.write",
        "accounts.read",
        "accounts.write",
      ]);
      const readKey = await doors.mintKey(person, ["transactions.read"]);

      const gbpAccountId = crypto.randomUUID();
      const secondAccountId = crypto.randomUUID();
      const otherAccId = await insertAccount(otherPerson, "2026-06-01");
      const batchId = crypto.randomUUID();

      await inService(async (db) => {
        await db.insert(accounts).values([
          {
            id: gbpAccountId,
            spaceId: person.spaceId,
            name: "Primary Cash",
            kind: "cash",
            classification: "asset",
            currency: "GBP",
            manual: true,
            historyCompleteFrom: "2026-06-01",
          },
          {
            id: secondAccountId,
            spaceId: person.spaceId,
            name: "Holiday Cash",
            kind: "cash",
            classification: "asset",
            currency: "GBP",
            manual: true,
            historyCompleteFrom: "2026-06-01",
          },
        ]);
        await db.insert(importBatches).values({
          id: batchId,
          spaceId: person.spaceId,
          accountId: gbpAccountId,
          source: "csv",
          fileSha256: "f".repeat(64),
          mapping: {},
          signage: "outflow_negative",
          rowCount: 1,
          status: "completed",
        });
      });

      const manualByDoor = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ] as const;
      const importedRow = crypto.randomUUID();
      const secondAccRow = crypto.randomUUID();
      const providerRow = crypto.randomUUID();
      const syntheticRow = crypto.randomUUID();
      const otherRow = crypto.randomUUID();

      await inService(async (db) => {
        await insertTransactions(db, person.spaceId, [
          ...manualByDoor.map((id, idx) => ({
            id,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "posted" as const,
            bookedDate: "2026-06-02",
            amountMinor: -1000 * (idx + 1),
            fingerprint: null,
            rawDescription: `MANUAL ${idx}`,
            manual: true,
            baseAmountMinor: -1000 * (idx + 1),
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: "2026-06-02",
          })),
          {
            id: importedRow,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "posted",
            bookedDate: "2026-06-02",
            amountMinor: -500,
            fingerprint: null,
            rawDescription: "IMPORTED ROW",
            manual: false,
            importBatchId: batchId,
            baseAmountMinor: -500,
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: "2026-06-02",
          },
          {
            id: secondAccRow,
            accountId: secondAccountId,
            currency: "GBP",
            status: "posted",
            bookedDate: "2026-06-02",
            amountMinor: -700,
            fingerprint: null,
            rawDescription: "SECOND ACCOUNT ROW",
            manual: true,
            baseAmountMinor: -700,
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: "2026-06-02",
          },
          {
            id: providerRow,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "posted",
            bookedDate: "2026-06-02",
            amountMinor: -900,
            fingerprint: null,
            rawDescription: "PROVIDER ROW",
            manual: false,
            providerTxnId: "provider-ref-999",
            ...NO_SNAPSHOT,
          },
          {
            id: syntheticRow,
            accountId: gbpAccountId,
            currency: "GBP",
            status: "posted",
            bookedDate: "2026-06-02",
            amountMinor: -100,
            fingerprint: null,
            rawDescription: "SYNTHETIC ROW",
            manual: true,
            synthetic: true,
            ...NO_SNAPSHOT,
          },
        ]);
        await insertTransactions(db, otherPerson.spaceId, [
          { ...posted(otherAccId, otherRow, -300), manual: true, rawDescription: "OTHER MANUAL" },
        ]);
      });

      dataOf(
        await doors.call("trpc", {
          bearer: writeKey,
          procedure: "accounts.setValuation",
          input: {
            id: gbpAccountId,
            date: "2026-06-01",
            value: { amountMinor: 50_000, currency: "GBP" },
            kind: "opening_anchor",
          },
        }),
      );

      const primaryBalance = async () => {
        const read = BALANCES_READ.parse(
          dataOf(
            await doors.call("trpc", {
              bearer: writeKey,
              procedure: "accounts.balances",
              input: { date: "2026-06-05" },
            }),
          ),
        );
        if (read.state !== "ready" && read.state !== "partial") {
          throw new Error(`unexpected balance state ${read.state}`);
        }
        const entry = read.data.accounts.find((a) => a.accountId === gbpAccountId);
        return entry?.balance.state === "ready" ? entry.balance.data.amountMinor : null;
      };
      // 50_000 - (1000+2000+3000+4000+500+900+100) = 38_500
      expect(await primaryBalance()).toBe(38_500);

      const totalRowsCount = async () => {
        const [row] = await inService((db) =>
          db
            .select({ total: sql<number>`count(*)::int` })
            .from(transactions)
            .where(eq(transactions.spaceId, person.spaceId)),
        );
        return row?.total ?? 0;
      };
      const rowCountBefore = await totalRowsCount();

      // Refusal order: 403 SCOPE_REQUIRED, 403 foreign/missing, 409 not_removable (provider, synthetic, mixed) BEFORE minting any token!
      const actCountBefore = (await spaceActivities(person.spaceId)).length;
      const missingId = crypto.randomUUID();
      for (const door of DOORS) {
        const scopeRefusal = await doors.call(door, {
          bearer: readKey,
          procedure: "transactions.delete",
          input: { ids: [manualByDoor[0]] },
        });
        expect(refusalOf(scopeRefusal)).toMatchObject({
          code: "SCOPE_REQUIRED",
          requiredScope: "transactions.write",
        });
        expect(scopeRefusal.ok ? undefined : scopeRefusal.confirmToken).toBeUndefined();

        const foreignRefusal = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.delete",
          input: { ids: [otherRow] },
          requestId: "same-del",
        });
        const missingRefusal = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.delete",
          input: { ids: [missingId] },
          requestId: "same-del",
        });
        expect(refusalOf(foreignRefusal)).toMatchObject({ code: "FORBIDDEN" });
        expect(foreignRefusal.ok ? undefined : foreignRefusal.confirmToken).toBeUndefined();
        expect(stripRequestId(foreignRefusal)).toBe(stripRequestId(missingRefusal));

        for (const badIds of [[providerRow], [syntheticRow], [manualByDoor[0], providerRow]]) {
          const conflictRes = await doors.call(door, {
            bearer: writeKey,
            procedure: "transactions.delete",
            input: { ids: badIds },
          });
          expect(refusalOf(conflictRes)).toEqual({
            code: "CONFLICT",
            reason: "not_removable",
          });
          expect(conflictRes.ok ? undefined : conflictRes.confirmToken).toBeUndefined();
          expect(conflictRes.ok ? "" : conflictRes.text).toContain("transactions_exclude");
        }
      }
      // Mixed manual + provider changed neither row and emitted 0 Activities
      expect(
        await inService((db) => getTransactionById(db, person.spaceId, manualByDoor[0])),
      ).not.toBeNull();
      expect((await spaceActivities(person.spaceId)).length).toBe(actCountBefore);
      expect(await primaryBalance()).toBe(38_500);

      // Multi-account effect sentence
      const multiPrompt = await doors.call("rest", {
        bearer: writeKey,
        procedure: "transactions.delete",
        input: { ids: [manualByDoor[0], secondAccRow] },
      });
      expect(refusalOf(multiPrompt)).toEqual({
        code: "CONFIRM_REQUIRED",
        reason:
          "Removes 2 transactions across 2 accounts; they leave every list, search and report.",
      });
      expect(multiPrompt.ok ? undefined : multiPrompt.confirmToken).toMatch(/^sumdoor_cfm_/);

      // Wrong-input token refused and writes nothing
      const wrongInputReplay = await doors.call("rest", {
        bearer: writeKey,
        procedure: "transactions.delete",
        input: { ids: [manualByDoor[1]] },
        confirmToken: multiPrompt.ok ? undefined : multiPrompt.confirmToken,
      });
      expect(refusalOf(wrongInputReplay).code).toBe("CONFIRM_REQUIRED");
      expect(
        await inService((db) => getTransactionById(db, person.spaceId, manualByDoor[1])),
      ).not.toBeNull();

      // CLI --dry-run and declined (exit 4)
      const dryRun = await doors.cli(writeKey, [
        "--json",
        "--dry-run",
        "tx",
        "delete",
        "--id",
        manualByDoor[3],
      ]);
      expect(dryRun.exitCode).toBe(0);
      expect(JSON.parse(dryRun.stdout)).toEqual({
        dryRun: true,
        method: "POST",
        path: "/v1/transactions/delete",
        body: { ids: [manualByDoor[3]] },
        effect: "Removes 1 transaction from Primary Cash; it leaves every list, search and report.",
      });
      const declined = await doors.cli(writeKey, [
        "--json",
        "tx",
        "delete",
        "--id",
        manualByDoor[3],
      ]);
      expect(declined.exitCode).toBe(4);
      expect(
        await inService((db) => getTransactionById(db, person.spaceId, manualByDoor[3])),
      ).not.toBeNull();
      expect((await spaceActivities(person.spaceId)).length).toBe(actCountBefore);

      // First call (412) + confirmed call on each of the 4 Doors; also removes importedRow on trpc
      for (let i = 0; i < DOORS.length; i += 1) {
        const door = DOORS[i];
        const targetId = manualByDoor[i];
        if (door === undefined || targetId === undefined) continue;
        const targetIds: string[] = i === 0 ? [targetId, importedRow] : [targetId];
        const expectedEffect =
          targetIds.length === 2
            ? "Removes 2 transactions from Primary Cash; they leave every list, search and report."
            : "Removes 1 transaction from Primary Cash; it leaves every list, search and report.";

        const actsBeforeFirst = (await spaceActivities(person.spaceId)).length;
        const snapsBeforeFirst = (await spaceActivities(person.spaceId, ["balances_snapshotted"]))
          .length;
        const first = await doors.call(door, {
          bearer: writeKey,
          procedure: "transactions.delete",
          input: { ids: targetIds },
        });
        expect(refusalOf(first)).toEqual({
          code: "CONFIRM_REQUIRED",
          reason: expectedEffect,
        });
        if (door === "trpc" || door === "rest") {
          expect(first).toMatchObject({
            status: 412,
            confirmToken: expect.stringMatching(/^sumdoor_cfm_/),
          });
        }
        expect((await spaceActivities(person.spaceId)).length).toBe(actsBeforeFirst);
        expect((await spaceActivities(person.spaceId, ["balances_snapshotted"])).length).toBe(
          snapsBeforeFirst,
        );
        expect(
          await inService((db) => getTransactionById(db, person.spaceId, targetId)),
        ).not.toBeNull();

        const confirmed = TRANSACTIONS_DELETE_RESULT.parse(
          dataOf(
            await doors.confirmed(door, {
              bearer: writeKey,
              procedure: "transactions.delete",
              input: { ids: targetIds },
            }),
          ),
        );
        expect(confirmed).toEqual({ removedIds: targetIds, count: targetIds.length });

        const afterActs = (await spaceActivities(person.spaceId, ["transaction_updated"])).filter(
          (a) =>
            typeof a.payload === "object" &&
            a.payload !== null &&
            "transactionId" in a.payload &&
            targetIds.includes(String(a.payload.transactionId)),
        );
        expect(afterActs).toHaveLength(targetIds.length);
        for (const act of afterActs) {
          expect(act.band).toBe("audit");
          expect(act.actorKind).toBe("agent");
          expect(act.actorId).toBe(person.user.id);
          expect(act.door).toBe(door);
          expect(act.undo).toMatchObject({
            op: "transaction.revert",
            columns: { before: { removed_at: null } },
          });
        }

        // Removed rows leave transactions_list on all 4 Doors, stay in public.transactions, and answer 403 byte-identical to missing id
        const listedIds = new Set(itemsOf(await readOnEachDoor(writeKey, {})).map((r) => r.id));
        for (const removedId of targetIds) {
          expect(listedIds.has(removedId)).toBe(false);
          const [storedRow] = await inService((db) =>
            db.select().from(transactions).where(eq(transactions.id, removedId)),
          );
          expect(storedRow?.removedAt).not.toBeNull();
          expect(storedRow?.lockedFields).toContain("removed_at");
        }
      }

      // Total row count unchanged (G20 interim soft removal), and balance updated!
      // Remaining posted on Primary Cash: providerRow (-900) + syntheticRow (-100) = -1000 -> 50_000 - 1_000 = 49_000
      expect(await totalRowsCount()).toBe(rowCountBefore);
      expect(await primaryBalance()).toBe(49_000);

      // Already-removed row answers 403 identical to missing id on all three bulk Doors
      for (const proc of [
        {
          procedure: "transactions.updateBulk",
          input: { ids: [manualByDoor[0]], categoryId: groceries },
        },
        { procedure: "transactions.exclude", input: { ids: [manualByDoor[0]], excluded: true } },
        { procedure: "transactions.delete", input: { ids: [manualByDoor[0]] } },
      ] as const) {
        const removedAns = await doors.call("rest", {
          bearer: writeKey,
          procedure: proc.procedure,
          input: proc.input,
          requestId: "same-removed",
        });
        const missingAns = await doors.call("rest", {
          bearer: writeKey,
          procedure: proc.procedure,
          input: { ...proc.input, ids: [missingId] },
          requestId: "same-removed",
        });
        expect(refusalOf(removedAns)).toMatchObject({ code: "FORBIDDEN" });
        expect(removedAns.ok ? "" : removedAns.text).toBe(missingAns.ok ? "" : missingAns.text);
      }

      // Seeded pat-read persona gets 403 SCOPE_REQUIRED with requiredScope: transactions.write on all three Doors across all four surfaces (and no Confirm token)
      const [seededRow] = itemsOf(await readOnEachDoor(SEED_PAT_READ, { limit: 1 }));
      if (seededRow === undefined) throw new Error("expected at least one seeded Transaction");
      for (const door of DOORS) {
        for (const call of [
          {
            procedure: "transactions.updateBulk",
            input: { ids: [seededRow.id], categoryId: groceries },
          },
          { procedure: "transactions.exclude", input: { ids: [seededRow.id], excluded: true } },
          { procedure: "transactions.delete", input: { ids: [seededRow.id] } },
        ] as const) {
          const ans = await doors.call(door, {
            bearer: SEED_PAT_READ,
            procedure: call.procedure,
            input: call.input,
          });
          expect(refusalOf(ans)).toMatchObject({
            code: "SCOPE_REQUIRED",
            requiredScope: "transactions.write",
          });
          expect(ans.ok ? undefined : ans.confirmToken).toBeUndefined();
        }
      }

      // 201 IDs refused 400
      expect(
        refusalOf(
          await doors.call("rest", {
            bearer: writeKey,
            procedure: "transactions.delete",
            input: { ids: Array.from({ length: 201 }, () => crypto.randomUUID()) },
          }),
        ),
      ).toMatchObject({ code: "BAD_REQUEST" });
    } finally {
      await person.user.drop();
      await otherPerson.user.drop();
    }
  });

  test("[control:B09-S3-CONCURRENT-LOCKS] two concurrent edits of different fields of one Transaction preserve both names in locked_fields and each Activity undo holds the prior value", async () => {
    const person = await doors.mintPerson("tx-concurrent", HOME);
    try {
      const writeKey = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
      const accId = await insertAccount(person, "2026-01-01");
      const rentId = await globalCategoryId("rent");
      const targetId = crypto.randomUUID();

      await inService((db) =>
        insertTransactions(db, person.spaceId, [
          {
            ...posted(accId, targetId, -1800),
            rawDescription: "CONCURRENT ROW",
            categoryId: null,
            lockedFields: [],
          },
        ]),
      );

      const [catRes, excRes] = await Promise.all([
        doors.call("trpc", {
          bearer: writeKey,
          procedure: "transactions.updateBulk",
          input: { ids: [targetId], categoryId: rentId },
          requestId: "concurrent-cat",
        }),
        doors.call("rest", {
          bearer: writeKey,
          procedure: "transactions.exclude",
          input: { ids: [targetId], excluded: true },
          requestId: "concurrent-exc",
        }),
      ]);
      expect(catRes.ok).toBe(true);
      expect(excRes.ok).toBe(true);

      const stored = await inService((db) => getTransactionById(db, person.spaceId, targetId));
      expect(stored?.categoryId).toBe(rentId);
      expect(stored?.status).toBe("excluded");
      expect([...(stored?.lockedFields ?? [])].sort()).toEqual(["category_id", "status"]);
      expect(stored?.lockedFields).not.toContain("flow_type");

      const acts = await spaceActivities(person.spaceId, ["transaction_updated"]);
      expect(acts).toHaveLength(2);
      const catAct = acts.find((a) => a.correlationId === "concurrent-cat");
      const excAct = acts.find((a) => a.correlationId === "concurrent-exc");
      expect(catAct?.undo).toMatchObject({
        op: "transaction.revert",
        transactionId: targetId,
        columns: { before: { category_id: null } },
      });
      expect(excAct?.undo).toMatchObject({
        op: "transaction.revert",
        transactionId: targetId,
        columns: { before: { status: "posted" } },
      });
    } finally {
      await person.user.drop();
    }
  });

  test("concurrent bulk updates creating ten shared Tags in opposite orders never deadlock", async () => {
    const person = await doors.mintPerson("tx-tag-deadlock", HOME);
    try {
      const writeKey = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
      const accId = await insertAccount(person, "2026-01-01");
      const txnA = crypto.randomUUID();
      const txnB = crypto.randomUUID();
      await inService((db) =>
        insertTransactions(db, person.spaceId, [
          { ...posted(accId, txnA, -1000), rawDescription: "DEADLOCK A" },
          { ...posted(accId, txnB, -2000), rawDescription: "DEADLOCK B" },
        ]),
      );

      for (let round = 0; round < 5; round += 1) {
        const names = Array.from(
          { length: 10 },
          (_, index) => `Deadlock-R${round}-${String(index).padStart(2, "0")}`,
        );
        const reversed = [...names].reverse();
        const [resA, resB] = await Promise.all([
          doors.call("rest", {
            bearer: writeKey,
            procedure: "transactions.updateBulk",
            input: { ids: [txnA], addTags: names },
            requestId: `deadlock-a-${round}`,
          }),
          doors.call("rest", {
            bearer: writeKey,
            procedure: "transactions.updateBulk",
            input: { ids: [txnB], addTags: reversed },
            requestId: `deadlock-b-${round}`,
          }),
        ]);
        expect(resA.ok).toBe(true);
        expect(resB.ok).toBe(true);
      }

      const [detailA, detailB] = await inService((db) =>
        Promise.all([
          getTransactionById(db, person.spaceId, txnA),
          getTransactionById(db, person.spaceId, txnB),
        ]),
      );
      expect(detailA?.tags).toHaveLength(50);
      expect(detailB?.tags).toHaveLength(50);
    } finally {
      await person.user.drop();
    }
  });

  test("attaches and detaches an existing 101-character Tag via bulk update on all four Doors", async () => {
    const person = await doors.mintPerson("tx-long-tag", HOME);
    try {
      const writeKey = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
      const accId = await insertAccount(person, "2026-01-01");
      const txnId = crypto.randomUUID();
      const longTagName = `LongTag-${"x".repeat(93)}`;
      expect(longTagName.length).toBe(101);

      await inService(async (db) => {
        await findOrCreateTagByName(db, person.spaceId, longTagName);
        await insertTransactions(db, person.spaceId, [
          { ...posted(accId, txnId, -1500), rawDescription: "LONG TAG TXN" },
        ]);
      });

      for (const door of DOORS) {
        const added = TRANSACTIONS_BULK_RESULT.parse(
          dataOf(
            await doors.call(door, {
              bearer: writeKey,
              procedure: "transactions.updateBulk",
              input: { ids: [txnId], addTags: [longTagName] },
            }),
          ),
        );
        expect(added).toEqual({ updatedIds: [txnId], count: 1 });

        const withTag = await inService((db) => getTransactionById(db, person.spaceId, txnId));
        expect(withTag?.tags.map((tag) => tag.name)).toEqual([longTagName]);

        const removed = TRANSACTIONS_BULK_RESULT.parse(
          dataOf(
            await doors.call(door, {
              bearer: writeKey,
              procedure: "transactions.updateBulk",
              input: { ids: [txnId], removeTags: [longTagName] },
            }),
          ),
        );
        expect(removed).toEqual({ updatedIds: [txnId], count: 1 });
      }
    } finally {
      await person.user.drop();
    }
  });
});

async function detailOnEveryDoor(bearer: string, id: string) {
  const answers = await Promise.all(
    DOORS.map(async (door) =>
      dataOf(await doors.call(door, { bearer, procedure: "transactions.get", input: { id } })),
    ),
  );
  const first = TRANSACTION_DETAIL.parse(answers[0]);
  for (const answer of answers) expect(answer).toEqual(first);
  return first;
}

async function postTransactionUpdate(key: string, input: Input) {
  const app = createApp({ database, env: {}, router: appRouter });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  try {
    const response = await fetch(new URL("/trpc/transactions.update", server.url), {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(superjson.serialize(input)),
    });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return z
      .object({ result: z.object({ data: z.object({ json: TRANSACTION_DETAIL }) }) })
      .parse(body).result.data.json;
  } finally {
    await server.stop(true);
  }
}

describe("transactions.get and transactions.update (B09/S4)", () => {
  for (const transport of ["caller", "HTTP"] as const) {
    test(`a Tag edit with an undefined Category preserves every other field over tRPC ${transport}`, async () => {
      const person = await doors.mintPerson("tx-tag-edit", HOME);
      try {
        const accountId = await insertAccount(person, "2026-01-01");
        const id = crypto.randomUUID();
        await inService((db) =>
          insertTransactions(db, person.spaceId, [
            { ...posted(accountId, id, -1200), categoryId: groceries, notes: "Keep receipt" },
          ]),
        );
        const caller = createCallerFactory(appRouter)(
          contextFor(database, userPrincipal(person.user.id, person.spaceId)),
        );
        const before = await caller.transactions.get({ id });
        const input = { id, tags: ["Work"], categoryId: undefined };
        const result =
          transport === "caller"
            ? await caller.transactions.update(input)
            : await postTransactionUpdate(
                await doors.mintKey(person, ["transactions.write"]),
                input,
              );
        const after = await caller.transactions.get({ id });
        expect(result).toEqual(after);
        expect(after.tags.map((tag) => tag.name)).toEqual(["Work"]);
        expect(after).toEqual({ ...before, tags: after.tags });
      } finally {
        await person.user.drop();
      }
    });
  }

  test("[control:B09-S4-READ] returns only the record's Splits, Tags and Attachment names, preserving unavailable amounts", async () => {
    const door = buildRegistry(appRouter).find(({ path }) => path === "transactions.get");
    expect(door?.mcp?.description).toContain(ECB_SOURCE);
    const read = await detailOnEveryDoor(ownerKey, ids.foreign);
    expect(read.originalAmountMinor).toEqual({
      state: "ready",
      data: { amountMinor: -1200, currency: "USD" },
    });
    expect((await detailOnEveryDoor(ownerKey, ids.unpriced)).baseAmountMinor).toEqual({
      state: "not_available",
      reason: "missing_rate",
    });
    expect((await detailOnEveryDoor(ownerKey, ids.held)).amountMinor).toEqual({
      state: "not_available",
      reason: "needs_review",
    });
    const list = itemsOf(await readOn("rest", SEED_PAT_READ, { ...OCTOBER, limit: 1 }));
    const seeded = list[0];
    if (!seeded) throw new Error("missing seeded Transaction");
    expect(await detailOnEveryDoor(SEED_PAT_READ, seeded.id)).toMatchObject(seeded);
  });

  test("[control:B09-S4-WRITE] each Door writes and reads the same detail, I5_locked_fields_survive and I13_doors_emit_audit", async () => {
    const person = await doors.mintPerson("tx-detail", HOME);
    try {
      const key = await doors.mintKey(person, ["transactions.write"]);
      const readKey = await doors.mintKey(person, ["transactions.read"]);
      const rent = await globalCategoryId("rent");
      const acc = await insertAccount(person, "2026-01-01");
      const id = crypto.randomUUID();
      const child = { spaceId: person.spaceId, transactionId: id };
      await inService(async (db) => {
        await insertTransactions(db, person.spaceId, [posted(acc, id, -1200)]);
        await db.insert(transactionSplits).values(
          [-800, -400].map((amountMinor) => ({
            ...child,
            amountMinor,
            currency: "EUR",
            categoryId: groceries,
          })),
        );
        await db
          .insert(attachments)
          .values({ ...child, kind: "receipt", path: `${person.spaceId}/attachments/receipt.pdf` });
      });
      let count = 0;
      const change = async (door: (typeof DOORS)[number], patch: Input) => {
        const requestId = `edit-${++count}`;
        const result = dataOf(
          await doors.call(door, {
            bearer: door === "trpc" ? person.jwt : key,
            procedure: "transactions.update",
            requestId,
            input: { id, ...patch },
          }),
        );
        const read = await detailOnEveryDoor(readKey, id);
        expect(result).toEqual(read);
        const audit = await spaceActivities(person.spaceId, ["transaction_updated"]);
        expect(audit).toHaveLength(count);
        expect(audit.at(-1)).toMatchObject({ correlationId: requestId, door, band: "audit" });
        return read;
      };
      const categorized = await change("trpc", { categoryId: rent });
      expect(categorized).toMatchObject({
        category: { id: rent },
        flowType: "essential_regular",
        lockedFields: ["category_id"],
      });
      expect(categorized.splits.map((s) => s.amountMinor).sort()).toEqual([-400, -800]);
      expect(categorized.attachments).toMatchObject([{ kind: "receipt", name: "receipt.pdf" }]);
      expect(
        (await spaceActivities(person.spaceId, ["transaction_updated"]))[0]?.undo,
      ).toMatchObject({
        op: "transaction.revert",
        transactionId: id,
        columns: {
          before: { category_id: null, flow_type: "uncategorised", locked_fields: [] },
          after: {
            category_id: rent,
            flow_type: "essential_regular",
            locked_fields: ["category_id"],
          },
        },
      });
      const noted = await change("rest", { notes: "Keep receipt" });
      expect(noted.notes).toBe("Keep receipt");
      expect([...noted.lockedFields].sort()).toEqual(["category_id", "notes"]);
      const tagged = await change("mcp", { tags: [" Food ", "food", "Paid"] });
      expect(tagged.tags.map((tag) => tag.name)).toEqual(["Food", "Paid"]);
      expect(await spaceActivities(person.spaceId, ["tag_created"])).toHaveLength(2);
      expect([...tagged.lockedFields].sort()).toEqual(["category_id", "notes"]);
      expect(
        (await spaceActivities(person.spaceId, ["transaction_updated"])).at(-1)?.undo,
      ).toMatchObject({
        tags: { op: "set", before: [], after: tagged.tags.map((t) => t.id).sort() },
      });
      for (const flowTypeOverride of FLOW_TYPES) {
        const overridden = await change("cli", { flowTypeOverride });
        expect(overridden).toMatchObject({
          category: { id: rent },
          flowTypeOverride,
          flowType: flowTypeOverride,
          notes: "Keep receipt",
          tags: tagged.tags,
        });
        expect([...overridden.lockedFields].sort()).toEqual([
          "category_id",
          "flow_type_override",
          "notes",
        ]);
      }
      expect((await change("rest", { flowTypeOverride: null })).flowType).toBe("essential_regular");
      const cleared = await change("trpc", { categoryId: null, notes: null, tags: [] });
      expect(cleared).toMatchObject({
        category: null,
        flowType: "uncategorised",
        flowTypeOverride: null,
        notes: null,
        tags: [],
      });
      expect([...cleared.lockedFields].sort()).toEqual([
        "category_id",
        "flow_type_override",
        "notes",
      ]);
      expect(
        (await spaceActivities(person.spaceId, ["transaction_updated"])).at(-1)?.undo,
      ).toMatchObject({
        columns: {
          before: { notes: "Keep receipt", category_id: rent, flow_type: "essential_regular" },
        },
        tags: { op: "set", before: tagged.tags.map((t) => t.id).sort(), after: [] },
      });
      expect(await change("rest", { tags: [] })).toEqual(cleared);
      const cli = await doors.cli(key, [
        "tx",
        "update",
        "--id",
        id,
        "--tag",
        "Paid",
        "--tag",
        "Food",
        "--notes",
        "Saved",
        "--flow-type-override",
        "refund",
        "--json",
      ]);
      expect(cli.exitCode).toBe(0);
      expect(await detailOnEveryDoor(readKey, id)).toMatchObject({
        notes: "Saved",
        tags: tagged.tags,
        flowType: "refund",
      });
    } finally {
      await person.user.drop();
    }
  }, 20000);

  test("[control:B09-S4-REFUSE] byte-identical 403, SCOPE_REQUIRED and strict fields leave data and audit unchanged", async () => {
    const person = await doors.mintPerson("tx-detail-refusal", HOME);
    try {
      const bearer = await doors.mintKey(person, ["transactions.read", "transactions.write"]);
      const acc = await insertAccount(person, "2026-01-01");
      const id = crypto.randomUUID();
      const removed = crypto.randomUUID();
      const missing = crypto.randomUUID();
      await inService((db) =>
        insertTransactions(db, person.spaceId, [
          posted(acc, id, -100),
          { ...posted(acc, removed, -200), removedAt: "2026-06-11T00:00:00Z" },
        ]),
      );
      const foreign = z.object({ id: z.guid() }).parse(
        dataOf(
          await doors.call("trpc", {
            bearer: other.jwt,
            procedure: "categories.create",
            input: { name: "Other detail category" },
          }),
        ),
      );
      const before = await spaceActivities(person.spaceId);
      const original = await detailOnEveryDoor(bearer, id);
      for (const door of DOORS) {
        for (const procedure of ["transactions.get", "transactions.update"]) {
          const answers = [];
          for (const target of [missing, ids.foreign, removed]) {
            const reply = await doors.call(door, {
              bearer,
              procedure,
              requestId: "same-request",
              input:
                procedure === "transactions.get"
                  ? { id: target }
                  : { id: target, notes: "ignored" },
            });
            expect(refusalOf(reply).code).toBe("FORBIDDEN");
            if (door === "rest") expect(reply).toMatchObject({ status: 403 });
            if (!reply.ok) answers.push(reply.text);
          }
          expect(new Set(answers).size).toBe(1);
        }
        const scoped = await doors.call(door, {
          bearer: SEED_PAT_READ,
          procedure: "transactions.update",
          input: { id, notes: "ignored" },
        });
        expect(refusalOf(scoped)).toMatchObject({
          code: "SCOPE_REQUIRED",
          requiredScope: "transactions.write",
        });
        if (door === "rest") expect(scoped).toMatchObject({ status: 403 });
      }
      const bad = async (patch: Input) => {
        const answer = await doors.call("rest", {
          bearer,
          procedure: "transactions.update",
          input: { id, ...patch },
        });
        expect(answer).toMatchObject({
          ok: false,
          status: 400,
          refusal: { code: "BAD_REQUEST", reason: expect.any(String) },
        });
        return stripRequestId(answer);
      };
      await bad({});
      await bad({ flowTypeOverride: "invalid" });
      await bad({ notes: "bad\u0000text" });
      expect(await bad({ categoryId: foreign.id, tags: ["Ignored"] })).toBe(
        await bad({ categoryId: missing }),
      );
      for (const field of [
        "display_name",
        "displayName",
        "merchant",
        "merchantId",
        "amount",
        "amountMinor",
        "date",
        "bookedDate",
        "authorizedDate",
        "description",
        "rawDescription",
        "account",
        "accountId",
        "kind",
        "status",
        "currency",
      ]) {
        await bad({ [field]: "forbidden", notes: "ignored" });
      }
      expect(await detailOnEveryDoor(bearer, id)).toEqual(original);
      expect(await spaceActivities(person.spaceId)).toEqual(before);
    } finally {
      await person.user.drop();
    }
  });
});

describe("B09/S5", () => {
  const write = async (person: Person) =>
    doors.mintKey(person, [
      "transactions.read",
      "transactions.write",
      "accounts.read",
      "accounts.write",
    ]);
  const foreignCategory = async () =>
    z.object({ id: z.guid() }).parse(
      dataOf(
        await doors.call("trpc", {
          bearer: other.jwt,
          procedure: "categories.create",
          input: { name: crypto.randomUUID() },
        }),
      ),
    ).id;
  test("[control:B09-S5-REFUSE] hidden Transactions and Attachments give the same 403 before confirmation", async () => {
    const person = await doors.mintPerson("tx-hidden", HOME);
    try {
      const bearer = await write(person);
      const acc = await insertAccount(person, "2026-01-01");
      const removed = crypto.randomUUID();
      const id = crypto.randomUUID();
      const attachmentId = crypto.randomUUID();
      await inService(async (db) => {
        await insertTransactions(db, person.spaceId, [
          posted(acc, id, -100),
          { ...posted(acc, removed, -300), removedAt: "2026-06-11T00:00:00Z" },
        ]);
        await db.insert(attachments).values({
          spaceId: person.spaceId,
          transactionId: id,
          id: attachmentId,
          kind: "receipt",
          path: `${person.spaceId}/attachments/${attachmentId}.pdf`,
        });
      });
      const bodies = new Set<string>();
      const forbidden = async (key: string, procedure: string, input: Input) => {
        const reply = await doors.call("rest", {
          bearer: key,
          procedure,
          input,
          requestId: "same-request",
        });
        expect(reply).toMatchObject({ status: 403, refusal: { code: "FORBIDDEN" } });
        if (reply.ok) throw new Error("expected refusal");
        expect(reply.confirmToken).toBeUndefined();
        bodies.add(reply.text);
      };
      const uploadPath = `${person.spaceId}/uploads/${crypto.randomUUID()}`;
      const file = Buffer.from("%PDF-1.7\n%%EOF").toString("base64");
      for (const target of [crypto.randomUUID(), ids.foreign, removed]) {
        await forbidden(bearer, "transactions.split", { id: target, splits: [] });
        await forbidden(bearer, "transactions.attach", { id: target, uploadPath });
        await forbidden(bearer, "transactions.attach", { id: target, file });
        await forbidden(bearer, "transactions.detach", { id: target, attachmentId });
      }
      const own = await write(owner);
      for (const file of [crypto.randomUUID(), attachmentId]) {
        await forbidden(own, "transactions.detach", { id: ids.pending, attachmentId: file });
      }
      expect(bodies.size).toBe(1);
      expect(await spaceActivities(person.spaceId, ["transaction_updated"])).toEqual([]);
    } finally {
      await person.user.drop();
    }
  });

  test("[control:B09-S5-BOUND] a balanced Split set must fit in one Transaction page", async () => {
    const person = await doors.mintPerson("tx-split-bound", HOME);
    try {
      const bearer = await write(person);
      const accountId = await insertAccount(person, null);
      const id = crypto.randomUUID();
      await inService((db) =>
        insertTransactions(db, person.spaceId, [
          posted(accountId, id, -TRANSACTIONS_LIST_MAX_LIMIT),
        ]),
      );
      const splits = Array.from({ length: TRANSACTIONS_LIST_MAX_LIMIT }, () => ({
        amountMinor: -1,
        categoryId: null,
      }));
      const replace = (lines: typeof splits) =>
        doors.call("rest", {
          bearer,
          procedure: "transactions.split",
          input: { id, splits: lines },
        });
      const tooMany = [
        ...splits.slice(1),
        { amountMinor: 1, categoryId: null },
        { amountMinor: -2, categoryId: null },
      ];
      expect(await replace(tooMany)).toMatchObject({
        status: 400,
        refusal: { code: "BAD_REQUEST" },
      });
      expect(await spaceActivities(person.spaceId, ["transaction_updated"])).toEqual([]);
      expect(TRANSACTION_DETAIL.parse(dataOf(await replace(splits))).splits).toHaveLength(
        TRANSACTIONS_LIST_MAX_LIMIT,
      );
    } finally {
      await person.user.drop();
    }
  });

  test("[control:B09-S5-SPLIT] I1_splits_sum_to_parent and I13_doors_emit_audit across replacement, override and clear", async () => {
    const person = await doors.mintPerson("tx-splits", HOME);
    try {
      const bearer = await write(person);
      const acc = await insertAccount(person, "2026-01-01");
      const id = crypto.randomUUID();
      const rent = await globalCategoryId("rent");
      const foreign = await foreignCategory();
      await inService((db) =>
        insertTransactions(db, person.spaceId, [
          { ...posted(acc, id, -300), categoryId: groceries, splitsStale: true, status: "pending" },
        ]),
      );
      const original = await detailOnEveryDoor(bearer, id);
      const audit = () => spaceActivities(person.spaceId, ["transaction_updated"]);
      const procedure = "transactions.split";
      const parts = (a: number, b: number) => [
        { amountMinor: a, categoryId: rent, note: "Rent" },
        { amountMinor: b, categoryId: groceries },
      ];
      for (const splits of [
        [{ amountMinor: -300, categoryId: rent }],
        parts(-300, 0),
        parts(-10, -10),
        parts(Number.MAX_SAFE_INTEGER, 1),
        [...parts(-100, -100), { amountMinor: -100, categoryId: foreign }],
      ]) {
        const reply = await doors.call("rest", { bearer, procedure, input: { id, splits } });
        expect(reply).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
      }
      const own = await write(owner);
      expect(
        await doors.call("rest", { bearer: own, procedure, input: { id: ids.held, splits: [] } }),
      ).toMatchObject({ status: 409, refusal: { reason: "amount_not_available" } });
      expect(await audit()).toEqual([]);
      expect(await detailOnEveryDoor(bearer, id)).toEqual(original);
      let count = 0;
      const change = async (door: (typeof DOORS)[number], input: Input) => {
        const result = dataOf(
          await doors.call(door, {
            bearer,
            procedure: "splits" in input ? procedure : "transactions.update",
            input: { id, ...input },
            requestId: `split-${++count}`,
          }),
        );
        const detail = await detailOnEveryDoor(bearer, id);
        expect(result).toEqual(detail);
        expect(detail.category?.id).toBe(groceries);
        expect(detail.splitsStale).toBe(false);
        expect(detail.lockedFields).not.toContain("splits_stale");
        expect(await audit()).toHaveLength(count);
        return detail;
      };
      const split = await change("trpc", { splits: parts(-200, -100) });
      expect(split.splitCount).toBe(2);
      expect((await audit())[0]?.undo).toMatchObject({
        columns: { before: { splits_stale: true } },
        splits: { before: [] },
      });
      for (const query of ["transactions.list", "transactions.search"] as const) {
        const page = await readOnEachDoor(
          bearer,
          query === "transactions.list" ? {} : { query: "DOOR" },
          query,
        );
        expect(itemsOf(page)[0]?.splitCount).toBe(2);
      }
      const mixed = await change("rest", { splits: parts(-400, 100) });
      const byAmount = (row: typeof mixed) =>
        [...row.splits].sort((a, b) => a.amountMinor - b.amountMinor).map((s) => s.flowType);
      expect(byAmount(mixed)).toEqual(["essential_regular", "income"]);
      const set = await change("cli", { flowTypeOverride: "refund" });
      expect(byAmount(set)).toEqual(["refund", "refund"]);
      expect(set.splits.map((s) => s.id)).toEqual(mixed.splits.map((s) => s.id));
      expect(byAmount(await change("mcp", { splits: parts(-450, 150) }))).toEqual([
        "refund",
        "refund",
      ]);
      expect(byAmount(await change("trpc", { flowTypeOverride: null }))).toEqual([
        "essential_regular",
        "income",
      ]);
      expect((await change("cli", { splits: [] })).splits).toEqual([]);
    } finally {
      await person.user.drop();
    }
  });

  test("[control:B09-S5-LOCK] manual creation locks the Space before the Account", async () => {
    const bearer = await write(owner);
    const locks: string[] = [];
    const holdSpace = spaceQueries.holdSpaceBaseCurrency;
    const lockAccount = accountQueries.lockAccount;
    const space = spyOn(spaceQueries, "holdSpaceBaseCurrency").mockImplementation(
      async (...args) => {
        await holdSpace(...args);
        locks.push("space");
      },
    );
    const accountLock = spyOn(accountQueries, "lockAccount").mockImplementation((...args) => {
      locks.push("account");
      return lockAccount(...args);
    });
    try {
      const response = await doors.call("rest", {
        bearer,
        procedure: "transactions.create",
        input: {
          accountId: account,
          currency: "ZZZ",
          amountMinor: 100,
          bookedDate: "2026-06-12",
          description: "Wrong currency",
        },
      });
      expect(response).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
      expect(locks).toEqual(["space", "account"]);
    } finally {
      accountLock.mockRestore();
      space.mockRestore();
    }
  });

  test("[control:B09-S5-CREATE] manual create on four Doors, exact FX, balance roll and one audit on redelivery", async () => {
    const person = await doors.mintPerson("tx-create", HOME);
    try {
      const { spaceId } = person;
      const bearer = await write(person);
      const accountId = await insertAccount(person, "2026-01-01");
      const cash = crypto.randomUUID();
      const bank = crypto.randomUUID();
      const rent = await globalCategoryId("rent");
      const categoryId = await foreignCategory();
      await inService((db) =>
        db.insert(accounts).values([
          {
            id: cash,
            spaceId,
            name: "Cash",
            kind: "cash",
            classification: "asset",
            currency: "GBP",
            manual: true,
            historyCompleteFrom: "2026-06-01",
          },
          {
            id: bank,
            spaceId,
            name: "Bank",
            kind: "checking",
            classification: "asset",
            currency: "GBP",
            manual: false,
          },
        ]),
      );
      const procedure = "transactions.create";
      const input = {
        accountId,
        amountMinor: -10000,
        currency: "EUR",
        bookedDate: "2025-11-01",
        description: "Hand made",
      };
      const call = (patch: Input) =>
        doors.call("rest", {
          procedure,
          bearer,
          input: { ...input, ...patch },
          requestId: "same-request",
        });
      const missing = await call({ accountId: crypto.randomUUID() });
      expect(missing).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
      expect(await call({ accountId: otherAccount })).toEqual(missing);
      for (const patch of [
        { categoryId },
        { currency: "GBP" },
        { tags: [] },
        { status: "posted" },
      ]) {
        expect(await call(patch)).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
      }
      expect(await call({ accountId: bank, currency: "GBP" })).toMatchObject({
        status: 409,
        refusal: { reason: "account_not_manual" },
      });
      const audits = () => spaceActivities(spaceId, ["transactions_posted"]);
      expect(await audits()).toEqual([]);
      expect(itemsOf(await readOn("rest", bearer, {}))).toEqual([]);
      dataOf(
        await doors.call("trpc", {
          bearer,
          procedure: "accounts.setValuation",
          input: {
            id: cash,
            date: "2026-06-01",
            kind: "opening_anchor",
            value: { amountMinor: 100000, currency: "GBP" },
          },
        }),
      );
      const variations = [
        { categoryId: rent, notes: "A note" },
        { bookedDate: "1990-01-01" },
        { accountId: cash, currency: "GBP", bookedDate: "2026-06-02" },
        { amountMinor: 1000, notes: "Inflow" },
      ];
      for (const [index, door] of DOORS.entries()) {
        const values = { ...input, ...variations[index] };
        const result = TRANSACTION_DETAIL.parse(
          dataOf(
            await doors.call(door, {
              bearer,
              procedure,
              input: values,
              requestId: `create-${index}`,
            }),
          ),
        );
        const detail = await detailOnEveryDoor(bearer, result.id);
        expect(result.displayName).toBeNull();
        expect(detail).toEqual({ ...result, displayName: input.description });
        expect(detail).toMatchObject({
          status: "posted",
          rawDescription: input.description,
          manual: true,
          synthetic: false,
          amountMinor: {
            state: "ready",
            data: { currency: values.currency, amountMinor: values.amountMinor },
          },
        });
        const row = await inService((db) => getTransactionById(db, spaceId, result.id));
        expect(row).toMatchObject({
          providerTxnId: null,
          fingerprint: fingerprint(values),
          flowType: ["essential_regular", "uncategorised", "uncategorised", "income"][index],
          lockedFields: [["category_id", "notes"], [], [], ["notes"]][index],
        });
        if (index === 0)
          expect(row).toMatchObject({
            baseAmountMinor: -8816,
            baseCurrency: "GBP",
            fxRate: "0.8816000000",
            fxRateDate: values.bookedDate,
          });
        if (index === 1) {
          expect(row).toMatchObject(NO_SNAPSHOT);
          expect(detail.baseAmountMinor).toEqual({
            state: "not_available",
            reason: "missing_rate",
          });
        }
        if (index === 2) {
          expect(row).toMatchObject({
            baseAmountMinor: -10000,
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: values.bookedDate,
          });
          const balances = BALANCES_READ.parse(
            dataOf(
              await doors.call("rest", {
                bearer,
                procedure: "accounts.balances",
                input: { date: "2026-06-05" },
              }),
            ),
          );
          if (balances.state !== "ready" && balances.state !== "partial")
            throw new Error("balance unavailable");
          expect(balances.data.accounts.find((a) => a.accountId === cash)?.balance).toMatchObject({
            state: "ready",
            data: { amountMinor: 90000 },
          });
        }
        expect((await audits()).at(-1)).toMatchObject({
          band: "audit",
          door,
          undo: { op: "transactions_delete", ids: [result.id] },
        });
        const redelivered = await inService((db) =>
          emit(
            db,
            {
              spaceId,
              actorKind: "agent",
              actorId: person.user.id,
              door,
              correlationId: `create-${index}`,
            },
            [
              {
                event: "transaction.posted",
                keyParts: [result.id],
                payload: { transactionId: result.id },
              },
            ],
          ),
        );
        expect(redelivered[0]?.written).toBe(false);
        expect(await audits()).toHaveLength(index + 1);
      }
    } finally {
      await person.user.drop();
    }
  });

  test("[control:B09-S5-SCOPE] pat-read cannot write", async () => {
    const scoped = await openFourDoors(database);
    try {
      for (const [procedure, input] of [
        [
          "transactions.create",
          {
            accountId: account,
            currency: "EUR",
            amountMinor: 1,
            bookedDate: "2026-06-01",
            description: "Scope",
          },
        ],
        ["transactions.split", { id: ids.pending, splits: [] }],
        ["transactions.attach", { id: ids.pending, uploadPath: "x" }],
        [
          "transactions.attach",
          { id: ids.pending, file: Buffer.from("%PDF-1.7\n%%EOF").toString("base64") },
        ],
        ["transactions.detach", { id: ids.pending, attachmentId: crypto.randomUUID() }],
      ] as const) {
        for (const door of DOORS) {
          const answer = await scoped.call(door, { procedure, input, bearer: SEED_PAT_READ });
          expect(refusalOf(answer)).toMatchObject({
            code: "SCOPE_REQUIRED",
            requiredScope: "transactions.write",
          });
          if (door === "rest") expect(answer).toMatchObject({ status: 403 });
          if (!answer.ok) expect(answer.confirmToken).toBeUndefined();
        }
      }
    } finally {
      await scoped.close();
    }
  });
});
