import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import * as dbRoot from "../index";
import { accountBalancesDaily, accounts, transactions, valuations } from "../schema";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import {
  accountHasRows,
  countAccounts,
  createAccount,
  getAccountById,
  listAccountFigures,
  listAccounts,
  searchAccounts,
  updateAccount,
} from "./accounts";
import { createWallet } from "./wallets";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const ACCOUNTS_QUERY_FILE = join(import.meta.dir, "accounts.ts");

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

function assertNoBigInt(value: unknown, path = "root"): void {
  if (typeof value === "bigint") {
    throw new Error(`unexpected bigint at ${path}`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoBigInt(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      assertNoBigInt(nested, `${path}.${key}`);
    }
  }
}

describe("I7_balance_roll_forward", () => {
  test("[control:B07-S6-ACCOUNTS-I7] preserves stored balance signs (including liabilities owed and in credit), keeps null amounts null never 0, and returns safe integers only", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const inserted = await tx
        .insert(accounts)
        .values([
          {
            spaceId: personas.owner.spaceId,
            name: "I7 Asset Checking",
            kind: "checking",
            classification: "asset",
            currency: "GBP",
            currentMinor: 125_050,
            availableMinor: 120_000,
            creditLimitMinor: null,
            manual: false,
          },
          {
            spaceId: personas.owner.spaceId,
            name: "I7 Card Owed",
            kind: "credit_card",
            classification: "liability",
            currency: "GBP",
            currentMinor: 42_500,
            availableMinor: 57_500,
            creditLimitMinor: 100_000,
            manual: false,
          },
          {
            spaceId: personas.owner.spaceId,
            name: "I7 Card In Credit",
            kind: "credit_card",
            classification: "liability",
            currency: "GBP",
            currentMinor: -1_500,
            availableMinor: null,
            creditLimitMinor: 50_000,
            manual: false,
          },
          {
            spaceId: personas.owner.spaceId,
            name: "I7 Unknown Balance",
            kind: "savings",
            classification: "asset",
            currency: "EUR",
            currentMinor: null,
            availableMinor: null,
            creditLimitMinor: null,
            manual: true,
          },
        ])
        .returning();

      const listed = await listAccounts(tx, personas.owner.spaceId);
      assertNoBigInt(listed);
      const byId = new Map(listed.map((row) => [row.id, row]));

      const assetId = inserted[0]?.id;
      const owedId = inserted[1]?.id;
      const creditId = inserted[2]?.id;
      const unknownId = inserted[3]?.id;
      if (!assetId || !owedId || !creditId || !unknownId) {
        throw new Error("expected 4 seeded accounts");
      }

      const asset = await getAccountById(tx, personas.owner.spaceId, assetId);
      const owed = await getAccountById(tx, personas.owner.spaceId, owedId);
      const inCredit = await getAccountById(tx, personas.owner.spaceId, creditId);
      const unknown = await getAccountById(tx, personas.owner.spaceId, unknownId);

      assertNoBigInt([asset, owed, inCredit, unknown]);

      expect(asset?.currentMinor).toBe(125_050);
      expect(Number.isSafeInteger(asset?.currentMinor)).toBe(true);
      expect(asset?.creditLimitMinor).toBeNull();

      expect(owed?.classification).toBe("liability");
      expect(owed?.currentMinor).toBe(42_500);
      expect(owed?.availableMinor).toBe(57_500);
      expect(owed?.creditLimitMinor).toBe(100_000);
      expect(Number.isSafeInteger(owed?.currentMinor)).toBe(true);

      expect(inCredit?.classification).toBe("liability");
      expect(inCredit?.currentMinor).toBe(-1_500);
      expect(inCredit?.availableMinor).toBeNull();
      expect(Number.isSafeInteger(inCredit?.currentMinor)).toBe(true);

      expect(unknown?.currentMinor).toBeNull();
      expect(unknown?.availableMinor).toBeNull();
      expect(unknown?.creditLimitMinor).toBeNull();

      expect(byId.get(assetId)?.currentMinor).toBe(125_050);
      expect(byId.get(assetId)?.availableMinor).toBe(120_000);
      expect(byId.get(assetId)?.creditLimitMinor).toBeNull();
      expect(byId.get(owedId)?.currentMinor).toBe(42_500);
      expect(byId.get(owedId)?.availableMinor).toBe(57_500);
      expect(byId.get(owedId)?.creditLimitMinor).toBe(100_000);
      expect(byId.get(creditId)?.currentMinor).toBe(-1_500);
      expect(byId.get(creditId)?.availableMinor).toBeNull();
      expect(byId.get(unknownId)?.currentMinor).toBeNull();
    });
  });
});

describe("packages/db/src/queries/accounts.ts", () => {
  test("[control:B07-S6-ACCOUNTS-CRUD] creates, lists, counts, inspects rows, and updates Accounts while refusing currency edits and invalid wallets", async () => {
    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const startCount = await countAccounts(tx, personas.owner.spaceId);
        const { wallet } = await createWallet(tx, personas.owner.spaceId, { name: "Revolut" });

        const callerId = "11111111-1111-4111-8111-111111111111";
        const createdZRes = await createAccount(tx, personas.owner.spaceId, {
          id: callerId,
          walletId: wallet.id,
          name: "zeta Checking",
          kind: "checking",
          classification: "asset",
          currency: "gbp",
          manual: true,
          openedAt: "2025-11-01",
          historyCompleteFrom: "2025-11-01",
        });
        const createdZ = createdZRes.account;
        expect(createdZRes.events).toEqual([
          {
            event: "account.created",
            keyParts: [callerId],
            payload: {
              accountId: callerId,
              walletId: wallet.id,
              kind: "checking",
              classification: "asset",
              currency: "GBP",
              manual: true,
            },
            undo: null,
          },
        ]);
        const { account: createdA } = await createAccount(tx, personas.owner.spaceId, {
          name: "Alpha Cash",
          kind: "cash",
          classification: "asset",
          currency: "EUR",
          manual: true,
        });

        expect(createdZ.id).toBe(callerId);
        expect(createdZ.currency).toBe("GBP");
        expect(createdZ.walletId).toBe(wallet.id);
        expect(createdZ.currentMinor).toBeNull();
        expect(createdZ.availableMinor).toBeNull();
        expect(createdZ.creditLimitMinor).toBeNull();
        expect(createdZ.providerAccountId).toBeNull();
        expect(createdZ.persistentAccountId).toBeNull();
        expect(createdZ.mask).toBeNull();
        expect(createdZ.connectionId).toBeNull();
        expect(createdZ.enabled).toBe(true);

        const disabledRes = await updateAccount(tx, personas.owner.spaceId, createdZ.id, {
          name: "Zeta Updated",
          walletId: null,
          kind: "savings",
          classification: "liability",
          enabled: false,
        });
        const disabled = disabledRes?.account;
        expect(disabled?.name).toBe("Zeta Updated");
        expect(disabled?.walletId).toBeNull();
        expect(disabled?.kind).toBe("savings");
        expect(disabled?.classification).toBe("liability");
        expect(disabled?.enabled).toBe(false);
        expect(disabled?.currency).toBe("GBP");
        expect(disabledRes?.events).toEqual([
          {
            event: "account.updated",
            keyParts: [createdZ.id],
            payload: {
              accountId: createdZ.id,
              fields: ["name", "wallet_id", "kind", "classification", "enabled"],
            },
            undo: {
              op: "account.update",
              accountId: createdZ.id,
              before: {
                name: "zeta Checking",
                wallet_id: wallet.id,
                kind: "checking",
                classification: "asset",
                enabled: true,
              },
              after: {
                name: "Zeta Updated",
                wallet_id: null,
                kind: "savings",
                classification: "liability",
                enabled: false,
              },
            },
          },
        ]);

        const noopAccountRes = await updateAccount(tx, personas.owner.spaceId, createdZ.id, {
          name: "Zeta Updated",
          enabled: false,
        });
        expect(noopAccountRes?.events).toEqual([]);

        const partialAccountRes = await updateAccount(tx, personas.owner.spaceId, createdZ.id, {
          name: "Zeta Updated",
          enabled: true,
        });
        expect(partialAccountRes?.events).toEqual([
          {
            event: "account.updated",
            keyParts: [createdZ.id],
            payload: { accountId: createdZ.id, fields: ["enabled"] },
            undo: {
              op: "account.update",
              accountId: createdZ.id,
              before: { enabled: false },
              after: { enabled: true },
            },
          },
        ]);
        await updateAccount(tx, personas.owner.spaceId, createdZ.id, { enabled: false });

        await expect(
          updateAccount(tx, personas.owner.spaceId, createdZ.id, { name: "bad\uD800account" }),
        ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_patch" });
        await expect(
          createAccount(tx, personas.owner.spaceId, {
            name: "bad\u0000account",
            kind: "checking",
            classification: "asset",
            currency: "GBP",
          }),
        ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_input" });

        const { account: createdB } = await createAccount(tx, personas.owner.spaceId, {
          name: "beta Checking",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        });

        expect(await countAccounts(tx, personas.owner.spaceId)).toBe(startCount + 3);

        const listed = await listAccounts(tx, personas.owner.spaceId);
        const ownThree = listed.filter(
          (row) => row.id === createdA.id || row.id === createdB.id || row.id === createdZ.id,
        );
        expect(ownThree.map((row) => row.id)).toEqual([createdA.id, createdB.id, createdZ.id]);

        const assignedWallet = await updateAccount(tx, personas.owner.spaceId, createdA.id, {
          walletId: wallet.id,
        });
        expect(assignedWallet?.account.walletId).toBe(wallet.id);
        expect(assignedWallet?.events[0]?.undo).toEqual({
          op: "account.update",
          accountId: createdA.id,
          before: { wallet_id: null },
          after: { wallet_id: wallet.id },
        });

        const currencyAttempt = Object.assign({ name: "Try USD" }, { currency: "USD" });
        await expect(
          updateAccount(tx, personas.owner.spaceId, createdA.id, currencyAttempt),
        ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_patch" });
        expect((await getAccountById(tx, personas.owner.spaceId, createdA.id))?.currency).toBe(
          "EUR",
        );

        await expect(
          updateAccount(tx, personas.owner.spaceId, createdA.id, {}),
        ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_patch" });
        await expect(
          createAccount(tx, personas.owner.spaceId, {
            name: "   ",
            kind: "cash",
            classification: "asset",
            currency: "GBP",
          }),
        ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_input" });
        await expect(
          createAccount(tx, personas.owner.spaceId, {
            walletId: "22222222-2222-4222-8222-222222222222",
            name: "Bad Wallet",
            kind: "cash",
            classification: "asset",
            currency: "GBP",
          }),
        ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_wallet_id" });

        expect(await accountHasRows(tx, personas.owner.spaceId, createdA.id)).toBe(false);
        await tx.insert(transactions).values({
          spaceId: personas.owner.spaceId,
          accountId: createdA.id,
          bookedDate: "2026-04-01",
          amountMinor: -500,
          currency: "EUR",
          status: "posted",
          removedAt: "2026-04-02T00:00:00Z",
        });
        expect(await accountHasRows(tx, personas.owner.spaceId, createdA.id)).toBe(true);

        const { account: valAcc } = await createAccount(tx, personas.owner.spaceId, {
          name: "Valuated Account",
          kind: "savings",
          classification: "asset",
          currency: "USD",
          manual: true,
        });
        expect(await accountHasRows(tx, personas.owner.spaceId, valAcc.id)).toBe(false);
        await tx.insert(valuations).values({
          spaceId: personas.owner.spaceId,
          accountId: valAcc.id,
          date: "2026-04-01",
          valueMinor: 10_000,
          currency: "USD",
          kind: "opening_anchor",
        });
        expect(await accountHasRows(tx, personas.owner.spaceId, valAcc.id)).toBe(true);

        const { account: dailyAcc } = await createAccount(tx, personas.owner.spaceId, {
          name: "Daily Balance Account",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
        });
        expect(await accountHasRows(tx, personas.owner.spaceId, dailyAcc.id)).toBe(false);
        await tx.insert(accountBalancesDaily).values({
          spaceId: personas.owner.spaceId,
          accountId: dailyAcc.id,
          date: "2026-04-01",
          balanceMinor: 20_000,
          currency: "GBP",
          source: "derived",
        });
        expect(await accountHasRows(tx, personas.owner.spaceId, dailyAcc.id)).toBe(true);
      },
    );
  });

  test("[control:B07-S6-ACCOUNTS-ISOLATION] enforces Space isolation on every read and write under BYPASSRLS beside positive controls", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { wallet: ownerWallet } = await createWallet(tx, personas.owner.spaceId, {
        name: "Owner Iso Wallet",
      });
      const { account: ownerAccount } = await createAccount(tx, personas.owner.spaceId, {
        walletId: ownerWallet.id,
        name: "Owner Iso Account",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
        manual: true,
      });
      await tx.insert(valuations).values({
        spaceId: personas.owner.spaceId,
        accountId: ownerAccount.id,
        date: "2026-04-05",
        valueMinor: 1000,
        currency: "GBP",
        kind: "current_anchor",
      });
      const { account: otherAccount } = await createAccount(tx, personas.other.spaceId, {
        name: "Other Iso Account",
        kind: "savings",
        classification: "asset",
        currency: "EUR",
        manual: true,
      });

      const ownerList = await listAccounts(tx, personas.owner.spaceId);
      const otherList = await listAccounts(tx, personas.other.spaceId);
      expect(ownerList.some((row) => row.id === ownerAccount.id)).toBe(true);
      expect(ownerList.some((row) => row.id === otherAccount.id)).toBe(false);
      expect(otherList.some((row) => row.id === otherAccount.id)).toBe(true);
      expect(otherList.some((row) => row.id === ownerAccount.id)).toBe(false);

      expect((await getAccountById(tx, personas.owner.spaceId, ownerAccount.id))?.id).toBe(
        ownerAccount.id,
      );
      expect(await getAccountById(tx, personas.other.spaceId, ownerAccount.id)).toBeNull();

      expect(await countAccounts(tx, personas.owner.spaceId)).toBe(ownerList.length);
      expect(await countAccounts(tx, personas.other.spaceId)).toBe(otherList.length);

      const { account: ownerTxnAcc } = await createAccount(tx, personas.owner.spaceId, {
        name: "Owner Iso Txn Account",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
        manual: true,
      });
      await tx.insert(transactions).values({
        spaceId: personas.owner.spaceId,
        accountId: ownerTxnAcc.id,
        bookedDate: "2026-04-05",
        amountMinor: -500,
        currency: "GBP",
        status: "posted",
      });

      const { account: ownerDailyAcc } = await createAccount(tx, personas.owner.spaceId, {
        name: "Owner Iso Daily Account",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
        manual: true,
      });
      await tx.insert(accountBalancesDaily).values({
        spaceId: personas.owner.spaceId,
        accountId: ownerDailyAcc.id,
        date: "2026-04-05",
        balanceMinor: 5000,
        currency: "GBP",
        source: "derived",
      });

      expect(await accountHasRows(tx, personas.owner.spaceId, ownerAccount.id)).toBe(true);
      expect(await accountHasRows(tx, personas.other.spaceId, ownerAccount.id)).toBe(false);
      expect(await accountHasRows(tx, personas.owner.spaceId, ownerTxnAcc.id)).toBe(true);
      expect(await accountHasRows(tx, personas.other.spaceId, ownerTxnAcc.id)).toBe(false);
      expect(await accountHasRows(tx, personas.owner.spaceId, ownerDailyAcc.id)).toBe(true);
      expect(await accountHasRows(tx, personas.other.spaceId, ownerDailyAcc.id)).toBe(false);

      await expect(
        createAccount(tx, personas.other.spaceId, {
          walletId: ownerWallet.id,
          name: "Cross Space Wallet Ref",
          kind: "cash",
          classification: "asset",
          currency: "GBP",
        }),
      ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_wallet_id" });

      await expect(
        updateAccount(tx, personas.other.spaceId, otherAccount.id, {
          walletId: ownerWallet.id,
        }),
      ).rejects.toMatchObject({ name: "AccountsQueryError", code: "invalid_wallet_id" });

      const hijacked = await updateAccount(tx, personas.other.spaceId, ownerAccount.id, {
        name: "Hijacked",
        enabled: false,
      });
      expect(hijacked).toBeNull();

      const ownerAfter = await getAccountById(tx, personas.owner.spaceId, ownerAccount.id);
      expect(ownerAfter?.name).toBe("Owner Iso Account");
      expect(ownerAfter?.enabled).toBe(true);
    });
  });

  test("listAccountFigures gives each Account of one Space with the exponent of its currency, a null balance as null, and no Account of another Space", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const add = async (values: Partial<typeof accounts.$inferInsert>) => {
        const id = crypto.randomUUID();
        await tx.insert(accounts).values({
          id,
          spaceId,
          name: "Figure",
          kind: "other",
          classification: "asset",
          currency: "GBP",
          ...values,
        });
        return id;
      };
      const yen = await add({
        kind: "savings",
        wrapperCode: "gb.isa.cash",
        currency: "JPY",
        currentMinor: 5_000,
        historyCompleteFrom: "2026-05-01",
      });
      const owed = await add({ classification: "liability", currentMinor: 0, enabled: false });
      const dinar = await add({ currency: "KWD" });
      const foreign = await add({ spaceId: personas.other.spaceId, currentMinor: 1 });

      const figures = await listAccountFigures(tx, spaceId);
      assertNoBigInt(figures);
      const added = new Set<string>([yen, owed, dinar, foreign]);
      const byId = new Map(figures.map((figure) => [figure.accountId, figure]));
      expect(figures).toHaveLength(await countAccounts(tx, spaceId));
      expect(figures.filter(({ accountId }) => added.has(accountId))).toHaveLength(3);
      expect([yen, owed, dinar].map((id) => byId.get(id))).toEqual([
        {
          accountId: yen,
          name: "Figure",
          kind: "savings",
          wrapperCode: "gb.isa.cash",
          currency: "JPY",
          exponent: 0,
          classification: "asset",
          enabled: true,
          currentMinor: 5_000,
          historyCompleteFrom: "2026-05-01",
        },
        {
          accountId: owed,
          name: "Figure",
          kind: "other",
          wrapperCode: null,
          currency: "GBP",
          exponent: 2,
          classification: "liability",
          enabled: false,
          currentMinor: 0,
          historyCompleteFrom: null,
        },
        {
          accountId: dinar,
          name: "Figure",
          kind: "other",
          wrapperCode: null,
          currency: "KWD",
          exponent: 3,
          classification: "asset",
          enabled: true,
          currentMinor: null,
          historyCompleteFrom: null,
        },
      ]);
    });
  });

  test("resolves via @sumdoor/db/queries/accounts from apps/api with no root export, client import, or relations()", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/accounts", API_SRC_DIR);
    expect(resolved).toBe(ACCOUNTS_QUERY_FILE);
    expect("listAccounts" in dbRoot).toBe(false);
    expect("countAccounts" in dbRoot).toBe(false);

    const source = readFileSync(ACCOUNTS_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("relations(");
    expect(source).not.toContain("with:");
    const updateBody = source.slice(source.indexOf("export async function updateAccount"));
    const walletCheckIdx = updateBody.indexOf("assertWalletInSpace");
    const lockIdx = updateBody.indexOf('.for("no key update")');
    expect(walletCheckIdx).toBeGreaterThan(-1);
    expect(lockIdx).toBeGreaterThan(-1);
    expect(walletCheckIdx).toBeLessThan(lockIdx);
  });
});

test("[control:B09-S6-ACCOUNT] literal unaccented Account and Wallet search stays in the named Space", async () => {
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const spaceId = personas.owner.spaceId;
    const wallet = await createWallet(db, spaceId, { name: "Réservé_84" });
    const account = {
      spaceId,
      kind: "checking",
      classification: "asset",
      currency: "EUR",
      manual: true,
    } as const;
    await db.insert(accounts).values([
      { ...account, name: "Café 84%", walletId: wallet.wallet.id },
      { ...account, name: "Bistro 84%", walletId: wallet.wallet.id },
      { ...account, spaceId: personas.other.spaceId, name: "Café 84%" },
    ]);
    const names = async (query: string, limit = 5) =>
      (await searchAccounts(db, spaceId, query, limit)).map(({ name }) => name);
    expect(await names("CAFE 84%")).toEqual(["Café 84%"]);
    expect(await names("RESERVE_84")).toEqual(["Bistro 84%", "Café 84%"]);
    expect(await names("réservé_84", 1)).toEqual(["Bistro 84%"]);
    expect(await names("84_")).toEqual([]);
    expect(await names("84%")).toEqual(["Bistro 84%", "Café 84%"]);
    expect([await names("\u0301 \u0301"), await names("\u0301\u0000\u0301")]).toEqual([[], []]);
  });
});
