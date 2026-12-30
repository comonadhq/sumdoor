import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ACCOUNT_KINDS } from "@sumdoor/db/vocabularies";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { afterMutation } from "../api/after-mutation";
import {
  ACCOUNT,
  ACCOUNT_CREATE,
  ACCOUNTS_READ,
  changeAccount,
  createManualAccount,
  readAccounts,
  revertAccountChange,
} from "../services/ledger/accounts";
import { revertWalletChange, WALLET, WALLETS_READ } from "../services/ledger/wallets";
import { createCallerFactory, router, spaceProcedure } from "../trpc/init";
import {
  accountRowsOf,
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "./four-doors";
import { asServiceRole, contextFor, openDatabase, recordTriggers, userPrincipal } from "./harness";

const database = openDatabase();
const NO_BALANCE = { state: "not_available", reason: "no_balance" };
const UNSUPPORTED = { state: "not_available", reason: "provider_unsupported" };

let doors: FourDoors;
const people: Person[] = [];

async function person(label: string, onboarded = true): Promise<Person> {
  const minted = await doors.mintPerson(
    label,
    onboarded ? { homeCountry: "GB", baseCurrency: "GBP" } : null,
  );
  people.push(minted);
  return minted;
}

beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  for (const { user } of people) await user.drop();
  await doors.close();
  await database.$client.end();
});

const onTrpc = (who: Person, procedure: string, input?: Readonly<Record<string, unknown>>) =>
  doors.call("trpc", { bearer: who.jwt, procedure, input });

const created = async (who: Person, input: Readonly<Record<string, unknown>>) =>
  ACCOUNT.parse(dataOf(await onTrpc(who, "accounts.createManual", { kind: "checking", ...input })));

const savedWallet = async (who: Person, input: Readonly<Record<string, unknown>>) =>
  WALLET.parse(dataOf(await onTrpc(who, "wallets.upsert", input)));

const listed = async (who: Person) =>
  ACCOUNTS_READ.parse(dataOf(await onTrpc(who, "accounts.list"))).data;

describe("read-back on the four Doors", () => {
  let who: Person;
  let key: string;

  beforeAll(async () => {
    who = await person("readback");
    key = await doors.mintKey(who, ["all"]);
  });

  test("a Space with no Account reads ready and empty data, and one with no Wallet reads empty", async () => {
    for (const door of DOORS) {
      const read = async (procedure: string) =>
        dataOf(await doors.call(door, { bearer: key, procedure }));
      expect([door, await read("accounts.list"), await read("wallets.list")]).toEqual([
        door,
        { state: "ready", data: [] },
        { state: "empty" },
      ]);
    }
  });

  test("[control:B08-S1-READ-BACK] an Account and a Wallet made over REST read back the same on every Door", async () => {
    const wallet = dataOf(
      await doors.call("rest", {
        bearer: key,
        procedure: "wallets.upsert",
        input: { name: "Travel" },
      }),
    );
    const { id: walletId } = WALLET.parse(wallet);
    expect(wallet).toEqual({ id: walletId, name: "Travel", institutionId: null });

    const account = dataOf(
      await doors.call("rest", {
        bearer: key,
        procedure: "accounts.createManual",
        input: { name: "Everyday", kind: "checking", currency: "GBP", walletId },
      }),
    );
    const { id } = ACCOUNT.parse(account);
    expect(account).toEqual({
      id,
      name: "Everyday",
      kind: "checking",
      classification: "asset",
      currency: "GBP",
      walletId,
      connectionId: null,
      enabled: true,
      manual: false,
      openedAt: null,
      historyCompleteFrom: null,
      current: NO_BALANCE,
      available: UNSUPPORTED,
      creditLimit: UNSUPPORTED,
    });

    for (const door of DOORS) {
      const read = async (procedure: string, input?: Readonly<Record<string, unknown>>) =>
        dataOf(await doors.call(door, { bearer: key, procedure, input }));
      expect([
        door,
        await read("accounts.list"),
        await read("accounts.get", { id }),
        await read("wallets.list"),
      ]).toEqual([
        door,
        { state: "ready", data: [account] },
        { state: "ready", data: account },
        { state: "ready", data: [wallet] },
      ]);
    }
  });

  test("the CLI flags write each field, clear the Wallet and name a missing id", async () => {
    const run = (command: string, ...values: string[]) =>
      doors.cli(key, ["--json", ...command.split(" "), ...values]);
    const wallet = await savedWallet(who, { name: "Flags" });
    const made = await run(
      "accounts create-manual --name Pocket --kind savings --currency EUR --opened-at 2025-01-31 --manual true --classification asset --wallet-id",
      wallet.id,
    );
    const account = ACCOUNT.parse(JSON.parse(made.stdout));
    expect(account).toMatchObject({
      name: "Pocket",
      kind: "savings",
      currency: "EUR",
      walletId: wallet.id,
      openedAt: "2025-01-31",
      manual: true,
    });

    const changed = await run("accounts update --no-wallet-id --enabled false --id", account.id);
    expect(JSON.parse(changed.stdout)).toEqual({ ...account, walletId: null, enabled: false });

    const missing = await run("accounts get");
    expect([missing.exitCode, missing.stdout, missing.stderr]).toEqual([2, "", "Provide --id\n"]);
  });
});

describe("accounts.list carries minor units on the four Doors", () => {
  test("each figure reads back ready and not_available, and a liability is positive when owed", async () => {
    const who = await person("money");
    const key = await doors.mintKey(who, ["accounts.read"]);
    await asServiceRole(
      database,
      sql`insert into public.accounts
        (space_id, name, kind, classification, currency, current_minor, available_minor, credit_limit_minor)
      values
        (${who.spaceId}, 'a card', 'credit_card', 'liability', 'GBP', 42500, 57500, 100000),
        (${who.spaceId}, 'b largest', 'savings', 'asset', 'JPY', 9007199254740991, null, null),
        (${who.spaceId}, 'c zero', 'checking', 'asset', 'EUR', 0, -1, null),
        (${who.spaceId}, 'd unknown', 'checking', 'asset', 'USD', null, null, null),
        (${who.spaceId}, 'e no currency', 'checking', 'asset', 'XXX', 100, null, null)`,
    );
    const ready = (amountMinor: number, currency: string) => ({
      state: "ready",
      data: { amountMinor, currency },
    });
    const figures = z.object({
      state: z.literal("ready"),
      data: z.array(
        z.object({
          classification: z.string(),
          current: z.unknown(),
          available: z.unknown(),
          creditLimit: z.unknown(),
        }),
      ),
    });
    for (const door of DOORS) {
      const answer = dataOf(await doors.call(door, { bearer: key, procedure: "accounts.list" }));
      expect([door, figures.parse(answer).data]).toEqual([
        door,
        [
          {
            classification: "liability",
            current: ready(42500, "GBP"),
            available: ready(57500, "GBP"),
            creditLimit: ready(100000, "GBP"),
          },
          {
            classification: "asset",
            current: ready(9007199254740991, "JPY"),
            available: UNSUPPORTED,
            creditLimit: UNSUPPORTED,
          },
          {
            classification: "asset",
            current: ready(0, "EUR"),
            available: ready(-1, "EUR"),
            creditLimit: UNSUPPORTED,
          },
          {
            classification: "asset",
            current: NO_BALANCE,
            available: UNSUPPORTED,
            creditLimit: UNSUPPORTED,
          },
          {
            classification: "asset",
            current: NO_BALANCE,
            available: UNSUPPORTED,
            creditLimit: UNSUPPORTED,
          },
        ],
      ]);
    }

    const { stdout } = await doors.cli(key, ["accounts", "list", "--table"]);
    const [header = "", , ...rows] = stdout.trimEnd().split("\n");
    const cells = (line: string) => line.trimEnd().split(/ {2,}/);
    const at = cells(header).indexOf("current");
    expect(rows.map((row) => cells(row)[at])).toEqual([
      '{"amountMinor":42500,"currency":"GBP"}',
      '{"amountMinor":9007199254740991,"currency":"JPY"}',
      '{"amountMinor":0,"currency":"EUR"}',
      "not_available",
      "not_available",
    ]);
  });
});

describe("accounts.createManual", () => {
  let who: Person;

  beforeAll(async () => {
    who = await person("create");
  });

  test("takes each kind and stores the classification and manual defaults", async () => {
    const liabilities = new Set<string>(["credit_card", "loan", "mortgage"]);
    for (const kind of ACCOUNT_KINDS) {
      const account = await created(who, { name: kind, kind, currency: "GBP" });
      expect(account).toMatchObject({
        kind,
        classification: liabilities.has(kind) ? "liability" : "asset",
        manual: kind === "cash",
        connectionId: null,
        current: NO_BALANCE,
      });
    }
  });

  test("stores a classification and a manual value as given", async () => {
    expect(
      await created(who, {
        name: "Given",
        kind: "loan",
        currency: "GBP",
        classification: "asset",
        manual: true,
      }),
    ).toMatchObject({ classification: "asset", manual: true });
  });

  test("openedAt starts complete history only on an Account kept by hand", async () => {
    const opened = { name: "Opened", currency: "GBP", openedAt: "2024-02-29" };
    expect([
      await created(who, { ...opened, manual: true }),
      await created(who, { ...opened, manual: false }),
    ]).toMatchObject([
      { openedAt: "2024-02-29", historyCompleteFrom: "2024-02-29" },
      { openedAt: "2024-02-29", historyCompleteFrom: null },
    ]);
  });

  test("two cash Accounts of one Space are both made", async () => {
    expect([
      await created(who, { name: "Coins", kind: "cash", currency: "GBP" }),
      await created(who, { name: "Coins", kind: "cash", currency: "EUR" }),
    ]).toMatchObject([
      { currency: "GBP", manual: true },
      { currency: "EUR", manual: true },
    ]);
  });

  test.each([
    ["a kind outside the thirteen", { kind: "isa" }, /^kind: /],
    ["cash that is not kept by hand", { kind: "cash", manual: false }, /^manual: /],
    ["a code that currencies does not hold", { currency: "ZZZ" }, /^currency: /],
    ["XXX", { currency: "XXX" }, /^currency: /],
    ["a blank name", { name: " \t" }, /^name: /],
    ["a name of invisible characters", { name: "\u200b" }, /^name: /],
    ["a name with a NUL character", { name: "a\u0000b" }, /^name: /],
    ["a name with half a surrogate pair", { name: "a\ud800" }, /^name: /],
    ["a day that no calendar holds", { openedAt: "2025-02-29" }, /^openedAt: /],
    ["the year zero", { openedAt: "0000-01-01" }, /^openedAt: /],
    ["an amount", { currentMinor: 100 }, /currentMinor/],
  ])("refuses %s with 400 and writes no row", async (_case, input, reason) => {
    const before = await accountRowsOf(database, who.spaceId);
    const answer = await onTrpc(who, "accounts.createManual", {
      name: "Refused",
      kind: "checking",
      currency: "GBP",
      ...input,
    });
    expect(refusalOf(answer)).toEqual({
      code: "BAD_REQUEST",
      reason: expect.stringMatching(reason),
    });
    expect(await accountRowsOf(database, who.spaceId)).toEqual(before);
  });
});

describe("accounts.update", () => {
  let who: Person;

  beforeAll(async () => {
    who = await person("update");
  });

  const updated = async (id: string, change: Readonly<Record<string, unknown>>) =>
    ACCOUNT.parse(dataOf(await onTrpc(who, "accounts.update", { id, ...change })));

  test("a call that names one field leaves every other field as it was", async () => {
    const wallet = await savedWallet(who, { name: "Group" });
    let expected = await created(who, { name: "One field", currency: "GBP", manual: true });
    for (const change of [
      { name: "Renamed" },
      { walletId: wallet.id },
      { kind: "savings" },
      { classification: "liability" },
      { enabled: false },
      { walletId: null },
    ]) {
      expected = ACCOUNT.parse({ ...expected, ...change });
      expect(await updated(expected.id, change)).toEqual(expected);
    }
    expect((await listed(who)).find(({ id }) => id === expected.id)).toEqual(expected);
  });

  test.each(DOORS)(
    "%s gives the figures of a changed Account only with accounts.read",
    async (door) => {
      const { id } = await created(who, { name: `Figures ${door}`, currency: "GBP" });
      await asServiceRole(
        database,
        sql`update public.accounts
          set current_minor = 700, available_minor = 650, credit_limit_minor = 1000
          where id = ${id}`,
      );
      const change = async (bearer: string, enabled: boolean) =>
        dataOf(
          await doors.call(door, { bearer, procedure: "accounts.update", input: { id, enabled } }),
        );
      const both = await doors.mintKey(who, ["accounts.read", "accounts.write"]);
      const writeOnly = await doors.mintKey(who, ["accounts.write"]);

      const full = await change(both, false);
      const { current, available, creditLimit, ...facts } = ACCOUNT.parse(full);
      expect([current, available, creditLimit]).toEqual(
        [700, 650, 1000].map((amountMinor) => ({
          state: "ready",
          data: { amountMinor, currency: "GBP" },
        })),
      );
      expect(await change(writeOnly, false)).toStrictEqual(facts);
      expect(await change(writeOnly, true)).toStrictEqual({ ...facts, enabled: true });
      expect(await change(who.jwt, false)).toEqual(full);
    },
  );

  test("a new kind never moves the classification, and leaving cash keeps manual", async () => {
    const cash = await created(who, { name: "Jar", kind: "cash", currency: "GBP" });
    expect(await updated(cash.id, { kind: "loan" })).toEqual({ ...cash, kind: "loan" });
  });

  test("kind cash on an Account that is not kept by hand answers 409 and writes nothing", async () => {
    const { id } = await created(who, { name: "Not by hand", currency: "GBP" });
    const before = await accountRowsOf(database, who.spaceId);
    const answer = await onTrpc(who, "accounts.update", { id, kind: "cash", name: "Moved" });
    expect(refusalOf(answer)).toEqual({ code: "CONFLICT", reason: "account_not_manual" });
    expect(await accountRowsOf(database, who.spaceId)).toEqual(before);
  });

  test.each([
    [
      "a removed Transaction",
      (id: string) => sql`insert into public.transactions
        (space_id, account_id, booked_date, amount_minor, currency, status, removed_at)
        values (${who.spaceId}, ${id}, '2026-05-01', -100, 'GBP', 'posted', now())`,
    ],
    [
      "a Valuation",
      (id: string) => sql`insert into public.valuations
        (space_id, account_id, date, value_minor, currency, kind)
        values (${who.spaceId}, ${id}, '2026-05-01', 100, 'GBP', 'opening_anchor')`,
    ],
    [
      "a Daily balance",
      (id: string) => sql`insert into public.account_balances_daily
        (space_id, account_id, date, balance_minor, currency, source)
        values (${who.spaceId}, ${id}, '2026-05-01', 100, 'GBP', 'derived')`,
    ],
  ])(
    "an Account that %s names keeps its classification and takes a new kind",
    async (_case, insert) => {
      const account = await created(who, { name: "Has rows", currency: "GBP" });
      await asServiceRole(database, insert(account.id));
      const before = await accountRowsOf(database, who.spaceId);

      const answer = await onTrpc(who, "accounts.update", {
        id: account.id,
        name: "Moved",
        classification: "liability",
      });
      expect(refusalOf(answer)).toEqual({ code: "CONFLICT", reason: "account_has_rows" });
      expect(await accountRowsOf(database, who.spaceId)).toEqual(before);

      const sameValue = { kind: "loan", classification: "asset" };
      expect(await updated(account.id, sameValue)).toEqual({ ...account, kind: "loan" });
    },
  );

  test("[control:B08-S1-ROW-LOCK] a Transaction cannot land between the check of an update and its write", async () => {
    const { id } = await created(who, { name: "Locked", currency: "GBP" });
    const insertWithin = (timeout: string) =>
      database.transaction(async (tx) => {
        await tx.execute(sql`select set_config('role', 'sumdoor_service', true),
          set_config('lock_timeout', ${timeout}, true)`);
        await tx.execute(sql`insert into public.transactions
          (space_id, account_id, booked_date, amount_minor, currency, status)
          values (${who.spaceId}, ${id}, '2026-05-01', -100, 'GBP', 'posted')`);
      });
    await database.transaction(async (tx) => {
      await tx.execute(sql`set local role sumdoor_service`);
      expect(
        await changeAccount(tx, who.spaceId, id, { name: "Held" }, recordTriggers().hooks),
      ).toMatchObject({
        ok: true,
        account: { id, name: "Held" },
      });
      await expect(insertWithin("100ms")).rejects.toMatchObject({ cause: { code: "55P03" } });
    });
    await insertWithin("5s");
    expect(
      refusalOf(await onTrpc(who, "accounts.update", { id, classification: "liability" })),
    ).toEqual({ code: "CONFLICT", reason: "account_has_rows" });
  });

  test("I12_account_identity_and_currency: no accounts.update changes the stored currency", async () => {
    const { id } = await created(who, { name: "Fixed", currency: "GBP" });
    const currencyOf = async () => {
      const [row] = await asServiceRole(
        database,
        sql`select currency from public.accounts where id = ${id}`,
      );
      return row?.currency;
    };
    const key = await doors.mintKey(who, ["all"]);
    for (const door of DOORS) {
      for (const input of [{ currency: "EUR" }, { currency: "EUR", name: "Moved" }]) {
        const answer = await doors.call(door, {
          bearer: key,
          procedure: "accounts.update",
          input: { id, ...input },
        });
        expect(refusalOf(answer)).toMatchObject({
          code: "BAD_REQUEST",
          reason: expect.stringContaining("currency"),
        });
        expect(await currencyOf()).toBe("GBP");
      }
    }
    await updated(id, { name: "Every field", kind: "savings", enabled: false });
    expect(await currencyOf()).toBe("GBP");
  });

  test.each([
    ["a blank name", { name: "" }, /^name: /],
    ["no field", {}, /name at least one of/],
    ["a manual value", { manual: true }, /manual/],
  ])("refuses %s with 400 and writes nothing", async (_case, change, reason) => {
    const { id } = await created(who, { name: "Refused change", currency: "GBP" });
    const before = await accountRowsOf(database, who.spaceId);
    const answer = await onTrpc(who, "accounts.update", { id, ...change });
    expect(refusalOf(answer)).toEqual({
      code: "BAD_REQUEST",
      reason: expect.stringMatching(reason),
    });
    expect(await accountRowsOf(database, who.spaceId)).toEqual(before);
  });
});

describe("Wallets", () => {
  let who: Person;

  beforeAll(async () => {
    who = await person("wallets");
  });

  test("three currencies list under one Wallet, which holds no balance and stays when it is empty", async () => {
    const revolut = await savedWallet(who, { name: "Revolut" });
    const empty = await savedWallet(who, { name: "Nothing yet" });
    for (const currency of ["GBP", "EUR", "USD"]) {
      await created(who, { name: currency, kind: "ewallet", currency, walletId: revolut.id });
    }
    const grouped = (await listed(who)).filter(({ walletId }) => walletId === revolut.id);
    expect(grouped.map(({ currency }) => currency)).toEqual(["EUR", "GBP", "USD"]);
    expect(dataOf(await onTrpc(who, "wallets.list"))).toEqual({
      state: "ready",
      data: [
        { id: empty.id, name: "Nothing yet", institutionId: null },
        { id: revolut.id, name: "Revolut", institutionId: null },
      ],
    });
  });

  test("an id renames that Wallet and makes no second one, and a blank name is refused", async () => {
    const wallet = await savedWallet(who, { name: "Before" });
    const wallets = async () => WALLETS_READ.parse(dataOf(await onTrpc(who, "wallets.list")));
    const count = async () => {
      const read = await wallets();
      return read.state === "ready" ? read.data.length : 0;
    };
    const before = await count();
    expect(await savedWallet(who, { id: wallet.id, name: "After" })).toEqual({
      ...wallet,
      name: "After",
    });
    for (const input of [{ name: " " }, { id: wallet.id, name: " " }]) {
      expect(refusalOf(await onTrpc(who, "wallets.upsert", input))).toEqual({
        code: "BAD_REQUEST",
        reason: expect.stringMatching(/^name: /),
      });
    }
    expect(await count()).toBe(before);
    expect(await wallets()).toMatchObject({
      data: expect.arrayContaining([{ ...wallet, name: "After" }]),
    });
  });

  test("Accounts and Wallets list by name without regard to case, and then by id", async () => {
    const ordered = await person("order");
    const accounts = [];
    const wallets = [];
    for (const name of ["B", "a", "c", "c"]) {
      accounts.push(await created(ordered, { name, currency: "GBP" }));
      wallets.push(await savedWallet(ordered, { name }));
    }
    const sorted = (rows: readonly { readonly id: string; readonly name: string }[]) => {
      const idsOf = (wanted: string) =>
        rows.flatMap(({ id, name }) => (name === wanted ? [id] : [])).sort();
      return [...idsOf("a"), ...idsOf("B"), ...idsOf("c")];
    };
    const walletRead = WALLETS_READ.parse(dataOf(await onTrpc(ordered, "wallets.list")));
    expect((await listed(ordered)).map(({ id }) => id)).toEqual(sorted(accounts));
    expect(walletRead.state === "ready" ? walletRead.data.map(({ id }) => id) : null).toEqual(
      sorted(wallets),
    );
  });
});

describe("the inverse of an update", () => {
  test.each([
    [
      "Account",
      async (who: Person) => (await created(who, { name: "Now", currency: "GBP" })).id,
      revertAccountChange,
      (accountId: string) => ({ op: "account.update", accountId }),
      sql`public.accounts`,
    ],
    [
      "Wallet",
      async (who: Person) => (await savedWallet(who, { name: "Now" })).id,
      revertWalletChange,
      (walletId: string) => ({ op: "wallet.update", walletId }),
      sql`public.wallets`,
    ],
  ])(
    "holds the %s from the test of its values to the end of the transaction",
    async (_case, make, revert, target, table) => {
      const who = await person("undo-lock");
      const id = await make(who);
      const renameWithin = (timeout: string) =>
        database.transaction(async (tx) => {
          await tx.execute(sql`select set_config('role', 'sumdoor_service', true),
            set_config('lock_timeout', ${timeout}, true)`);
          await tx.execute(sql`update ${table} set name = 'Later' where id = ${id}`);
        });
      const stale = { ...target(id), before: { name: "Before" }, after: { name: "After" } };
      await database.transaction(async (tx) => {
        await tx.execute(sql`set local role sumdoor_service`);
        expect(await revert(tx, who.spaceId, stale, recordTriggers().hooks)).toEqual({
          ok: false,
          refusal: { code: "CONFLICT", reason: "undo_stale" },
        });
        await expect(renameWithin("100ms")).rejects.toMatchObject({ cause: { code: "55P03" } });
      });
      await renameWithin("5s");
    },
  );
});

const ACTIVITY = z.object({
  type: z.string(),
  band: z.string(),
  actorKind: z.string(),
  actorId: z.string(),
  door: z.string(),
  payload: z.record(z.string(), z.unknown()),
  undo: z.unknown(),
});

describe("every mutation leaves an audit-band Activity after commit (I13)", () => {
  const activitiesOf = async (who: Person, requestId: string) => {
    const rows = await asServiceRole(
      database,
      sql`select type, band, actor_kind as "actorKind", actor_id as "actorId", door, payload, undo
        from public.activities
        where space_id = ${who.spaceId} and correlation_id = ${requestId} order by type`,
    );
    return rows.map((row) => ACTIVITY.parse(row));
  };

  test("[control:B08-S1-AUDIT-ROW] each of the four mutations carries the actor and the Door, and an update its undo", async () => {
    const who = await person("audit");
    const actor = { band: "audit", actorKind: "user", actorId: who.user.id, door: "trpc" };
    const run = async (
      requestId: string,
      procedure: string,
      input: Readonly<Record<string, unknown>>,
    ) =>
      z
        .object({ id: z.string() })
        .parse(dataOf(await doors.call("trpc", { bearer: who.jwt, procedure, input, requestId })))
        .id;

    const accountId = await run("audit-create", "accounts.createManual", {
      name: "Secret name",
      kind: "savings",
      currency: "GBP",
    });
    await run("audit-update", "accounts.update", { id: accountId, name: "New", enabled: false });
    await run("audit-repeat", "accounts.update", { id: accountId, name: "New", enabled: false });
    const walletId = await run("audit-wallet", "wallets.upsert", { name: "Wallet" });
    await run("audit-rename", "wallets.upsert", { id: walletId, name: "Renamed" });

    expect(await activitiesOf(who, "audit-create")).toEqual([
      {
        ...actor,
        type: "account_created",
        payload: {
          accountId,
          walletId: null,
          kind: "savings",
          classification: "asset",
          currency: "GBP",
          manual: false,
        },
        undo: null,
      },
    ]);
    expect(await activitiesOf(who, "audit-update")).toEqual([
      {
        ...actor,
        type: "account_updated",
        payload: { accountId, fields: ["name", "enabled"] },
        undo: {
          op: "account.update",
          accountId,
          before: { name: "Secret name", enabled: true },
          after: { name: "New", enabled: false },
        },
      },
    ]);
    expect(await activitiesOf(who, "audit-repeat")).toEqual([]);
    expect(await activitiesOf(who, "audit-wallet")).toEqual([
      { ...actor, type: "wallet_created", payload: { walletId }, undo: null },
    ]);
    expect(await activitiesOf(who, "audit-rename")).toEqual([
      {
        ...actor,
        type: "wallet_updated",
        payload: { walletId, fields: ["name"] },
        undo: {
          op: "wallet.update",
          walletId,
          before: { name: "Wallet" },
          after: { name: "Renamed" },
        },
      },
    ]);
  });

  test("an API key on REST and MCP is an agent on its own Door", async () => {
    const who = await person("audit-key");
    const key = await doors.mintKey(who, ["accounts.write"]);
    for (const door of ["rest", "mcp"] as const) {
      const requestId = `audit-key-${door}`;
      dataOf(
        await doors.call(door, {
          bearer: key,
          procedure: "wallets.upsert",
          input: { name: door },
          requestId,
        }),
      );
      expect(await activitiesOf(who, requestId)).toMatchObject([
        { type: "wallet_created", actorKind: "agent", actorId: who.user.id, door },
      ]);
    }
  });

  test("[control:B08-S1-ROLL-BACK] a mutation that fails after its write and its events leaves no Activity and no row", async () => {
    const who = await person("audit-rolled-back");
    const seenBeforeFailure: string[] = [];
    const doorsThatFail = createCallerFactory(
      router({
        createThenFail: spaceProcedure.input(ACCOUNT_CREATE).mutation(async ({ ctx, input }) => {
          const made = await createManualAccount(ctx.db, ctx.principal.spaceId, input);
          if (!made.ok) throw new Error("the fixture was refused");
          afterMutation(ctx, made.events);
          const { data } = await readAccounts(ctx.db, ctx.principal.spaceId);
          seenBeforeFailure.push(...data.map(({ name }) => name));
          await ctx.db.execute(sql`select pg_sleep(0.5)`);
          throw new Error("after the event");
        }),
      }),
    );
    const caller = doorsThatFail({
      ...contextFor(database, userPrincipal(who.user.id, who.spaceId, "aal2")),
      requestId: "audit-rolled-back",
    });
    await expect(
      caller.createThenFail({ name: "Never", kind: "checking", currency: "GBP" }),
    ).rejects.toThrow("Internal error");
    expect(seenBeforeFailure).toEqual(["Never"]);
    expect(await activitiesOf(who, "audit-rolled-back")).toEqual([]);
    expect(await accountRowsOf(database, who.spaceId)).toEqual([]);
  });

  test("a mutation that is refused leaves no Activity and no row", async () => {
    const who = await person("audit-refused");
    const answer = await doors.call("trpc", {
      bearer: who.jwt,
      procedure: "accounts.createManual",
      input: { name: "Never", kind: "checking", currency: "GBP", walletId: crypto.randomUUID() },
      requestId: "audit-refused",
    });
    expect(refusalOf(answer).code).toBe("BAD_REQUEST");
    expect(await activitiesOf(who, "audit-refused")).toEqual([]);
    expect(await accountRowsOf(database, who.spaceId)).toEqual([]);
  });
});

describe("a User who is not onboarded", () => {
  test("reads, and every mutation answers 409 onboarding_incomplete", async () => {
    const who = await person("not-onboarded", false);
    const [row] = await asServiceRole(
      database,
      sql`insert into public.accounts (space_id, name, kind, classification, currency)
        values (${who.spaceId}, 'Early', 'checking', 'asset', 'GBP') returning id`,
    );
    const id = z.string().parse(row?.id);
    expect((await listed(who)).map((account) => account.id)).toEqual([id]);
    for (const [procedure, input] of [
      ["accounts.createManual", { name: "Later", kind: "checking", currency: "GBP" }],
      ["accounts.update", { id, name: "Later" }],
      ["wallets.upsert", { name: "Later" }],
    ] as const) {
      expect(refusalOf(await onTrpc(who, procedure, input))).toEqual({
        code: "CONFLICT",
        reason: "onboarding_incomplete",
      });
    }
  });
});
