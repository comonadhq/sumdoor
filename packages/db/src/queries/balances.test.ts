import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";

import { accountBalancesDaily, accounts } from "../schema";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount, updateAccount } from "./accounts";
import {
  type DailyBalanceRow,
  deleteRolledBalances,
  hasDailyBalance,
  listAccountBalances,
  listAccountsOnDay,
  listDailyBalances,
  listDailyFlows,
  listSpacesWithAccounts,
  listSpaceValuations,
  lockAccountsToRoll,
  lockSpaceRoll,
  saveRolledBalances,
} from "./balances";
import type { Db } from "./db";
import { saveValuation } from "./valuations";

let helper: RoleTestDb;
let second: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  second = await openRoleTestDb();
  personas = await helper.seededPersonas();
});
afterAll(async () => {
  await helper?.close();
  await second?.close();
});

type Account = { readonly spaceId: string; readonly accountId: string };

async function open(tx: Db, spaceId: string, name: string, currency = "GBP"): Promise<Account> {
  const kind = "savings";
  const { account } = await createAccount(tx, spaceId, {
    name,
    kind,
    classification: "asset",
    currency,
  });
  return { spaceId, accountId: account.id };
}

const asService = <T>(work: (tx: Db) => Promise<T>) =>
  helper.withRolledBackRole({ role: "sumdoor_service" }, work);

const day = (
  { accountId }: Account,
  date: string,
  balanceMinor: number,
  source: DailyBalanceRow["source"] = "derived",
) => ({ accountId, date, balanceMinor, source, currency: "GBP" });

const seed = (tx: Db, { spaceId }: Account, rows: readonly ReturnType<typeof day>[]) =>
  tx.insert(accountBalancesDaily).values(rows.map((row) => ({ ...row, spaceId })));

const heldBy = async (tx: Db, { spaceId, accountId }: Account) =>
  (await listDailyBalances(tx, spaceId))
    .filter((row) => row.accountId === accountId)
    .map(({ date, balanceMinor, source }) => [date, balanceMinor, source])
    .sort();

describe("the rolled Daily balances", () => {
  test("[control:B08-S3-KEEPS-REPORTED] a save replaces a rolled row and a delete removes one, and neither touches a reported row", async () => {
    await asService(async (tx) => {
      const mine = await open(tx, personas.owner.spaceId, "Rolled");
      await seed(tx, mine, [
        day(mine, "2026-01-01", 1, "provider"),
        day(mine, "2026-01-02", 2, "adjustment"),
        day(mine, "2026-01-03", 3, "reverse_derived"),
        day(mine, "2026-01-04", 4),
      ]);
      const dates = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-05"];
      await saveRolledBalances(
        tx,
        mine.spaceId,
        dates.map((date) => day(mine, date, 90, "valuation")),
      );
      expect(await heldBy(tx, mine)).toEqual([
        ["2026-01-01", 1, "provider"],
        ["2026-01-02", 2, "adjustment"],
        ["2026-01-03", 90, "valuation"],
        ["2026-01-04", 4, "derived"],
        ["2026-01-05", 90, "valuation"],
      ]);
      await deleteRolledBalances(tx, mine.spaceId, mine.accountId, [...dates, "2026-01-04"]);
      expect(await heldBy(tx, mine)).toEqual([
        ["2026-01-01", 1, "provider"],
        ["2026-01-02", 2, "adjustment"],
      ]);
    });
  });

  test("a save leaves the Holdings part of a row as it stands", async () => {
    await asService(async (tx) => {
      const mine = await open(tx, personas.owner.spaceId, "Held");
      await seed(tx, mine, [day(mine, "2026-01-01", 1)]);
      const own = eq(accountBalancesDaily.accountId, mine.accountId);
      await tx.update(accountBalancesDaily).set({ holdingsMinor: 7 }).where(own);
      await saveRolledBalances(tx, mine.spaceId, [day(mine, "2026-01-01", 2)]);
      expect(await tx.select().from(accountBalancesDaily).where(own)).toMatchObject([
        { balanceMinor: 2, holdingsMinor: 7 },
      ]);
    });
  });

  test("saves and deletes more rows than one statement takes", async () => {
    await asService(async (tx) => {
      const mine = await open(tx, personas.owner.spaceId, "Long");
      const dates = Array.from({ length: 2_001 }, (_, at) =>
        new Date(Date.UTC(2020, 0, 1 + at)).toISOString().slice(0, 10),
      );
      await saveRolledBalances(
        tx,
        mine.spaceId,
        dates.map((date, at) => day(mine, date, at)),
      );
      expect(await heldBy(tx, mine)).toHaveLength(2_001);
      await deleteRolledBalances(tx, mine.spaceId, mine.accountId, dates);
      expect(await heldBy(tx, mine)).toEqual([]);
    });
  });
});

describe("the Accounts to roll", () => {
  test("[control:B08-S3-XXX] are each Account with a known currency, disabled ones among them", async () => {
    await asService(async (tx) => {
      const { spaceId } = personas.owner;
      const enabled = await open(tx, spaceId, "Enabled");
      const disabled = await open(tx, spaceId, "Disabled");
      const unknown = await open(tx, spaceId, "Unknown", "XXX");
      await updateAccount(tx, spaceId, disabled.accountId, { enabled: false });
      const rows = new Map(
        (await lockAccountsToRoll(tx, spaceId)).map((row) => [row.accountId, row]),
      );
      expect(rows.get(enabled.accountId)).toEqual({
        accountId: enabled.accountId,
        classification: "asset",
        connectionId: null,
        currency: "GBP",
        currentMinor: null,
        enabled: true,
        historyCompleteFrom: null,
      });
      expect(rows.get(disabled.accountId)?.enabled).toBe(false);
      expect(rows.has(unknown.accountId)).toBe(false);
    });
  });

  test("[control:B08-S3-LOCK] one transaction at a time rolls a Space, and another Space does not wait", async () => {
    const lockWithin = (spaceId: string) =>
      second.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
        await tx.execute(sql`select set_config('lock_timeout', '100ms', true)`);
        await lockSpaceRoll(tx, spaceId);
      });
    const [rolling, another] = [crypto.randomUUID(), crypto.randomUUID()];
    await asService(async (tx) => {
      await lockSpaceRoll(tx, rolling);
      await lockWithin(another);
      await expect(lockWithin(rolling)).rejects.toMatchObject({ cause: { code: "55P03" } });
    });
    await lockWithin(rolling);
  });
});

describe("the balances on one day", () => {
  test("[control:B08-S3-ON-DAY] give each enabled Account by name, its row on that day and whether it holds any", async () => {
    await asService(async (tx) => {
      const { spaceId } = personas.owner;
      const b = await open(tx, spaceId, "s3 b");
      const a = await open(tx, spaceId, "S3 A");
      const c = await open(tx, spaceId, "S3 C");
      const off = await open(tx, spaceId, "S3 D");
      await updateAccount(tx, spaceId, off.accountId, { enabled: false });
      await tx
        .update(accounts)
        .set({ historyCompleteFrom: "2026-01-01" })
        .where(eq(accounts.id, a.accountId));
      await seed(tx, a, [
        day(a, "2026-01-01", 5, "valuation"),
        day(b, "2026-01-02", 6),
        day(off, "2026-01-01", 7),
      ]);
      const mine = new Set([a, b, c, off].map(({ accountId }) => accountId));
      const rows = (await listAccountsOnDay(tx, spaceId, "2026-01-01")).filter((row) =>
        mine.has(row.accountId),
      );
      const none = { currency: "GBP", historyCompleteFrom: null, balanceMinor: null, source: null };
      expect(rows).toEqual([
        {
          accountId: a.accountId,
          currency: "GBP",
          historyCompleteFrom: "2026-01-01",
          balanceMinor: 5,
          source: "valuation",
          hasDailyBalance: true,
        },
        { ...none, accountId: b.accountId, hasDailyBalance: true },
        { ...none, accountId: c.accountId, hasDailyBalance: false },
      ]);
    });
  });
});

test("the Daily balances of one Account come in date order, both ends included", async () => {
  await asService(async (tx) => {
    const mine = await open(tx, personas.owner.spaceId, "Range");
    await seed(
      tx,
      mine,
      [4, 2, 1, 3].map((at) => day(mine, `2026-01-0${at}`, at)),
    );
    const range = { from: "2026-01-02", to: "2026-01-03" };
    const rows = await listAccountBalances(tx, mine.spaceId, mine.accountId, range);
    expect(rows.map(({ date }) => date)).toEqual(["2026-01-02", "2026-01-03"]);
  });
});

test("[control:B08-S3-QUERY-ISOLATION] each query touches one Space only, beside the rows of the other User", async () => {
  await asService(async (tx) => {
    const mine = await open(tx, personas.owner.spaceId, "Mine");
    const theirs = await open(tx, personas.other.spaceId, "Theirs");
    const date = "2026-01-01";
    const range = { from: date, to: date };
    for (const account of [mine, theirs]) {
      await seed(tx, account, [day(account, date, 1)]);
      await saveValuation(tx, {
        ...account,
        date,
        valueMinor: 1,
        currency: "GBP",
        kind: "current_anchor",
        note: null,
      });
    }
    await tx.execute(sql`insert into public.transactions
        (space_id, account_id, currency, booked_date, amount_minor, status)
      values (${mine.spaceId}, ${mine.accountId}, 'GBP', ${date}, 1, 'posted'),
        (${theirs.spaceId}, ${theirs.accountId}, 'GBP', ${date}, 1, 'posted')`);
    for (const [here, there] of [
      [mine, theirs],
      [theirs, mine],
    ] as const) {
      const read = [
        await lockAccountsToRoll(tx, here.spaceId),
        await listSpaceValuations(tx, here.spaceId),
        await listDailyFlows(tx, here.spaceId, date),
        await listDailyBalances(tx, here.spaceId),
        await listAccountsOnDay(tx, here.spaceId, date),
      ].map((rows) => new Set(rows.map(({ accountId }) => accountId)));
      expect(read.map((ids) => [ids.has(here.accountId), ids.has(there.accountId)])).toEqual(
        read.map(() => [true, false]),
      );
      expect(await hasDailyBalance(tx, here.spaceId, here.accountId)).toBe(true);
      expect(await hasDailyBalance(tx, here.spaceId, there.accountId)).toBe(false);
      expect(await listAccountBalances(tx, here.spaceId, there.accountId, range)).toEqual([]);
    }
    await deleteRolledBalances(tx, mine.spaceId, theirs.accountId, [date]);
    expect(await heldBy(tx, theirs)).toEqual([[date, 1, "derived"]]);
    const spaces = await listSpacesWithAccounts(tx);
    expect(spaces.filter((id) => id === mine.spaceId || id === theirs.spaceId)).toHaveLength(2);
    expect(spaces).not.toContain(personas.admin.spaceId);
  });
});
