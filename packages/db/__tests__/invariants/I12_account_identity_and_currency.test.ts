import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";

import { createAccount, getAccountById, updateAccount } from "../../src/queries/accounts";
import type { Db } from "../../src/queries/db";
import { replaceTransactionSplits } from "../../src/queries/splits";
import {
  accountBalancesDaily,
  accounts,
  transactions,
  transactionSplits,
  valuations,
} from "../../src/schema";
import {
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
  type TestRole,
} from "../../src/test/roles";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

type RoleName = TestRole["role"];
const ROLES = ["authenticated", "sumdoor_service"] as const satisfies readonly RoleName[];

function runAs<T>(role: RoleName, work: (tx: Db) => Promise<T>): Promise<T> {
  const { userId } = personas.owner;
  return helper.withRolledBackRole(role === "authenticated" ? { role, userId } : { role }, work);
}

async function openAccount(tx: Db, currency: string): Promise<string> {
  const { account } = await createAccount(tx, personas.owner.spaceId, {
    name: `I12 ${currency}`,
    kind: "checking",
    classification: "asset",
    currency,
  });
  return account.id;
}

function setCurrency(db: Db, accountId: string, currency: string) {
  return db.transaction((savepoint) =>
    savepoint.update(accounts).set({ currency }).where(eq(accounts.id, accountId)),
  );
}

async function insertTransaction(db: Db, accountId: string, currency: string): Promise<string> {
  const [row] = await db
    .insert(transactions)
    .values({
      spaceId: personas.owner.spaceId,
      accountId,
      bookedDate: "2026-05-04",
      amountMinor: -900,
      currency,
      status: "posted",
    })
    .returning({ id: transactions.id });
  if (row === undefined) throw new Error("expected an inserted Transaction");
  return row.id;
}

describe("I12_account_identity_and_currency", () => {
  test.each(ROLES)("%s changes accounts.currency once, only from XXX", async (role) => {
    await runAs(role, async (tx) => {
      const { spaceId } = personas.owner;
      const id = await openAccount(tx, "XXX");
      await setCurrency(tx, id, "EUR");
      for (const currency of ["GBP", "XXX"]) {
        await expect(setCurrency(tx, id, currency)).rejects.toMatchObject({
          cause: { code: "23514" },
        });
      }
      expect((await getAccountById(tx, spaceId, id))?.currency).toBe("EUR");
    });
  });

  test("[control:B07-S8-I12] the Account update query takes no currency", async () => {
    await runAs("authenticated", async (tx) => {
      const id = await openAccount(tx, "XXX");
      const patch = { name: "I12 Renamed", currency: "GBP" };
      await expect(updateAccount(tx, personas.owner.spaceId, id, patch)).rejects.toMatchObject({
        name: "AccountsQueryError",
        code: "invalid_patch",
      });
      expect(await getAccountById(tx, personas.owner.spaceId, id)).toMatchObject({
        name: "I12 XXX",
        currency: "XXX",
      });
    });
  });

  test.each(ROLES)(
    "%s cannot store a money row in another currency than its Account's",
    async (role) => {
      await runAs(role, async (tx) => {
        const { spaceId } = personas.owner;
        const accountId = await openAccount(tx, "GBP");
        const dated = { spaceId, accountId, date: "2026-05-04" };
        const writers: Readonly<Record<string, (db: Db, currency: string) => Promise<unknown>>> = {
          transactions_account_currency_fkey: (db, currency) =>
            insertTransaction(db, accountId, currency),
          account_balances_daily_account_fkey: async (db, currency) =>
            await db
              .insert(accountBalancesDaily)
              .values({ ...dated, balanceMinor: 100, currency, source: "derived" }),
          valuations_account_fkey: async (db, currency) =>
            await db
              .insert(valuations)
              .values({ ...dated, valueMinor: 100, currency, kind: "opening_anchor" }),
        };
        for (const [constraint, write] of Object.entries(writers)) {
          await expect(
            tx.transaction((savepoint) => write(savepoint, "EUR")),
          ).rejects.toMatchObject({
            cause: { code: "23503", constraint_name: constraint },
          });
          await write(tx, "GBP");
        }
      });
    },
  );

  test.each(ROLES)(
    "%s cannot store a Split in another currency than its Transaction's",
    async (role) => {
      await runAs(role, async (tx) => {
        const { spaceId } = personas.owner;
        const transactionId = await insertTransaction(tx, await openAccount(tx, "GBP"), "GBP");
        await expect(
          replaceTransactionSplits(tx, spaceId, transactionId, [
            { amountMinor: -900, currency: "EUR" },
          ]),
        ).rejects.toMatchObject({ name: "SplitsQueryError", code: "currency_mismatch" });

        const writeSplit = (currency: string) =>
          tx.transaction(async (savepoint) => {
            await savepoint
              .insert(transactionSplits)
              .values({ spaceId, transactionId, amountMinor: -900, currency });
            await savepoint.execute(sql`set constraints all immediate`);
          });
        await expect(writeSplit("EUR")).rejects.toMatchObject({ cause: { code: "23514" } });
        await writeSplit("GBP");
      });
    },
  );
});
