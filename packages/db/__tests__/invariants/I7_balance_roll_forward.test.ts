import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import {
  createAccount,
  getAccountById,
  listAccounts,
  updateAccount,
} from "../../src/queries/accounts";
import { listDailyFlows } from "../../src/queries/balances";
import type { Db } from "../../src/queries/db";
import {
  getTransactionById,
  listTransactions,
  searchTransactions,
} from "../../src/queries/transactions";
import { accounts, transactions } from "../../src/schema";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../../src/test/roles";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

type StoredBalances = {
  readonly currentMinor: number | null;
  readonly availableMinor: number | null;
  readonly creditLimitMinor: number | null;
};

async function accountHolding(
  tx: Db,
  classification: "asset" | "liability",
  balances: StoredBalances,
): Promise<string> {
  const { account } = await createAccount(tx, personas.owner.spaceId, {
    name: `I7 ${classification}`,
    kind: classification === "liability" ? "credit_card" : "checking",
    classification,
    currency: "GBP",
  });
  await tx.update(accounts).set(balances).where(eq(accounts.id, account.id));
  return account.id;
}

describe("I7_balance_roll_forward", () => {
  test.each([
    ["a liability that is owed", "liability", 42_500],
    ["a liability in credit", "liability", -1_500],
    ["an asset", "asset", 125_050],
    ["an overdrawn asset", "asset", -300],
    ["a balance of zero", "asset", 0],
  ] as const)(
    "%s comes back with its stored sign from the list, the read by id and a rename",
    async (_label, classification, currentMinor) => {
      await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
        const { spaceId } = personas.owner;
        const stored = { currentMinor, availableMinor: null, creditLimitMinor: 100_000 };
        const id = await accountHolding(tx, classification, stored);

        const listed = (await listAccounts(tx, spaceId)).find((account) => account.id === id);
        expect(listed).toMatchObject(stored);
        expect(await getAccountById(tx, spaceId, id)).toMatchObject(stored);
        const renamed = await updateAccount(tx, spaceId, id, { name: "I7 Renamed" });
        expect(renamed?.account).toMatchObject({ ...stored, name: "I7 Renamed" });
      });
    },
  );

  test("[control:B07-S8-I7] an Account with no balance known comes back with null amounts, never 0", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { account } = await createAccount(tx, spaceId, {
        name: "I7 Unknown",
        kind: "savings",
        classification: "asset",
        currency: "EUR",
      });
      const unknown = { currentMinor: null, availableMinor: null, creditLimitMinor: null };
      expect(account).toMatchObject(unknown);
      expect(await getAccountById(tx, spaceId, account.id)).toMatchObject(unknown);
    });
  });

  test("a Transaction with no snapshot and no foreign amount comes back with both null, never 0", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const accountId = await accountHolding(tx, "asset", {
        currentMinor: null,
        availableMinor: null,
        creditLimitMinor: null,
      });
      const [row] = await tx
        .insert(transactions)
        .values({
          spaceId,
          accountId,
          bookedDate: "2026-05-04",
          amountMinor: -700,
          currency: "GBP",
          status: "posted",
          rawDescription: "I7 QUILLFEATHER",
        })
        .returning({ id: transactions.id });
      if (row === undefined) throw new Error("expected an inserted Transaction");

      const filters = { accountId };
      const read = [
        await getTransactionById(tx, spaceId, row.id),
        ...(await listTransactions(tx, spaceId, { filters })).items,
        ...(await searchTransactions(tx, spaceId, { filters, query: "quillfeather" })).items,
      ];
      expect(
        read.map((item) => [item?.amountMinor, item?.baseAmountMinor, item?.originalAmountMinor]),
      ).toEqual([
        [-700, null, null],
        [-700, null, null],
        [-700, null, null],
      ]);
    });
  });

  test("a day's flows are the posted Transactions on their Effective date, synthetic ones among them [control:B08-S3-FLOWS]", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const unknown = { currentMinor: null, availableMinor: null, creditLimitMinor: null };
      const accountId = await accountHolding(tx, "asset", unknown);
      const row = {
        spaceId,
        accountId,
        currency: "GBP",
        bookedDate: "2026-05-04",
        status: "posted" as const,
      };
      const winner = { ...row, id: crypto.randomUUID(), amountMinor: -1 };
      await tx
        .insert(transactions)
        .values([
          winner,
          { ...row, amountMinor: -20, synthetic: true },
          { ...row, amountMinor: -300, bookedDate: "2026-05-06", authorizedDate: "2026-05-04" },
          { ...row, amountMinor: 4_000, bookedDate: "2026-05-05" },
          { ...row, amountMinor: 50_000, bookedDate: "2026-05-08" },
          { ...row, amountMinor: 600_000, status: "pending" },
          { ...row, amountMinor: 600_000, status: "excluded" },
          { ...row, amountMinor: 600_000, status: "needs_review" },
          { ...row, amountMinor: 600_000, mergedIntoId: winner.id },
          { ...row, amountMinor: 600_000, supersededById: winner.id },
          { ...row, amountMinor: 600_000, removedAt: "2026-05-05T00:00:00Z" },
        ]);
      const flows = (await listDailyFlows(tx, spaceId, "2026-05-07"))
        .filter((flow) => flow.accountId === accountId)
        .map(({ date, amountMinor }) => [date, amountMinor])
        .sort();
      expect(flows).toEqual([
        ["2026-05-04", -321],
        ["2026-05-05", 4_000],
      ]);
    });
  });
});
