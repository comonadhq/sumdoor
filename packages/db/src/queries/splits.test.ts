import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { eq, sql } from "drizzle-orm";

import * as dbRoot from "../index";
import { categories, transactions, transactionSplits } from "../schema";
import { openOwnerTestDb, type OwnerTestDb } from "../test/owner";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { MinorUnitsError } from "../types";
import { createAccount } from "./accounts";
import type { Db } from "./db";
import {
  listSplitsByTransaction,
  replaceTransactionSplits,
  validateTransactionSplitsSum,
} from "./splits";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const SPLITS_QUERY_FILE = join(import.meta.dir, "splits.ts");

let helper: RoleTestDb;
let ownerHelper: OwnerTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  ownerHelper = await openOwnerTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await ownerHelper?.close();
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

async function seedTransaction(
  tx: Db,
  spaceId: string,
  amountMinor: number,
  currency = "GBP",
  extra: Partial<typeof transactions.$inferInsert> = {},
): Promise<{ readonly accountId: string; readonly transactionId: string }> {
  const { account } = await createAccount(tx, spaceId, {
    name: `Split Acc ${currency}`,
    kind: "checking",
    classification: "asset",
    currency,
    manual: true,
  });
  const [txn] = await tx
    .insert(transactions)
    .values({
      spaceId,
      accountId: account.id,
      bookedDate: "2026-04-10",
      amountMinor,
      currency,
      status: "posted",
      rawDescription: "SPLIT PARENT",
      manual: true,
      ...extra,
    })
    .returning({ id: transactions.id });
  if (txn === undefined) {
    throw new Error("expected seeded transaction");
  }
  return { accountId: account.id, transactionId: txn.id };
}

describe("I1_splits_sum_to_parent", () => {
  test("[control:B08-S5-HELD-SPLITS] a Transaction whose amount is not known takes no Split, and an empty set changes nothing", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const held = { amountMinor: null, status: "needs_review" } as const;
      const { transactionId } = await seedTransaction(tx, spaceId, 0, "GBP", held);
      await expect(
        replaceTransactionSplits(tx, spaceId, transactionId, [{ amountMinor: -1 }]),
      ).rejects.toMatchObject({ name: "SplitsQueryError", code: "amount_not_available" });
      expect(await replaceTransactionSplits(tx, spaceId, transactionId, [])).toEqual({
        splits: [],
        events: [],
      });
    });
  });

  test("[control:B07-S6-SPLITS-I1] refuses unbalanced splits before commit, enforces currency and safe-integer sum guard, and replaces/clears balanced splits cleanly", async () => {
    await ownerHelper.withRolledBackTransaction(async (rootTx) => {
      const [globalCat] = await rootTx
        .insert(categories)
        .values({
          spaceId: null,
          slug: "b07-s6-splits-global-cat",
          name: null,
          labels: { "en-GB": "Global Groceries" },
          flowTypeDefault: "essential_regular",
        })
        .returning({ id: categories.id });
      if (globalCat === undefined) {
        throw new Error("expected seeded global category");
      }

      await inRole(rootTx, { role: "authenticated", userId: personas.owner.userId }, async (tx) => {
        const { transactionId } = await seedTransaction(tx, personas.owner.spaceId, -10_000, "GBP");

        const [ownCat] = await tx
          .insert(categories)
          .values({
            spaceId: personas.owner.spaceId,
            slug: `groceries-${transactionId.slice(0, 8)}`,
            name: "Groceries",
            flowTypeDefault: "essential_regular",
          })
          .returning({ id: categories.id });
        if (ownCat === undefined) {
          throw new Error("expected category");
        }

        const splitIdHigh = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const splitIdLow = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

        const initialRes = await replaceTransactionSplits(
          tx,
          personas.owner.spaceId,
          transactionId,
          [
            {
              id: splitIdHigh,
              amountMinor: -6_000,
              currency: "gbp",
              categoryId: ownCat.id,
              flowType: "essential_regular",
              note: "Food",
            },
            {
              id: splitIdLow,
              amountMinor: -4_000,
              categoryId: globalCat.id,
              flowType: "discretionary_irregular",
              note: "Household",
            },
          ],
        );
        const initial = initialRes?.splits;
        expect(initialRes).not.toBeNull();
        expect(initial?.map((row) => row.id)).toEqual([splitIdLow, splitIdHigh]);
        expect(initialRes?.events).toHaveLength(1);
        const expectedSplitsSnapshots = [
          {
            id: splitIdLow,
            amountMinor: -4_000,
            currency: "GBP",
            categoryId: globalCat.id,
            flowType: "discretionary_irregular",
            note: "Household",
          },
          {
            id: splitIdHigh,
            amountMinor: -6_000,
            currency: "GBP",
            categoryId: ownCat.id,
            flowType: "essential_regular",
            note: "Food",
          },
        ] as const;
        expect(initialRes?.events).toEqual([
          {
            event: "transaction.updated",
            keyParts: [transactionId],
            payload: {
              transactionId,
              diff: [{ field: "splits", old: [], new: expectedSplitsSnapshots }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId,
              splits: {
                before: [],
                after: expectedSplitsSnapshots,
              },
            },
          },
        ]);
        assertNoBigInt(initialRes);
        for (const row of initial ?? []) {
          expect(row.currency).toBe("GBP");
          expect(Number.isSafeInteger(row.amountMinor)).toBe(true);
        }
        await tx.execute(sql`set constraints all immediate`);
        const persistedInitial = await listSplitsByTransaction(
          tx,
          personas.owner.spaceId,
          transactionId,
        );
        expect(persistedInitial.map((row) => row.id)).toEqual([splitIdLow, splitIdHigh]);
        expect(persistedInitial.some((row) => row.categoryId === globalCat.id)).toBe(true);

        const identicalSplitsRes = await replaceTransactionSplits(
          tx,
          personas.owner.spaceId,
          transactionId,
          [
            {
              id: splitIdHigh,
              amountMinor: -6_000,
              currency: "GBP",
              categoryId: ownCat.id,
              flowType: "essential_regular",
              note: "Food",
            },
            {
              id: splitIdLow,
              amountMinor: -4_000,
              currency: "GBP",
              categoryId: globalCat.id,
              flowType: "discretionary_irregular",
              note: "Household",
            },
          ],
        );
        expect(identicalSplitsRes?.events).toEqual([]);
        expect(identicalSplitsRes?.splits.map((row) => row.id)).toEqual([splitIdLow, splitIdHigh]);

        const sameIdFieldEdits = await replaceTransactionSplits(
          tx,
          personas.owner.spaceId,
          transactionId,
          [
            {
              id: splitIdLow,
              amountMinor: -4_500,
              currency: "GBP",
              categoryId: ownCat.id,
              flowType: "essential_regular",
              note: "Household updated",
            },
            {
              id: splitIdHigh,
              amountMinor: -5_500,
              currency: "GBP",
              categoryId: globalCat.id,
              flowType: "discretionary_irregular",
              note: "Food updated",
            },
          ],
        );
        expect(sameIdFieldEdits?.events).toHaveLength(1);
        expect(sameIdFieldEdits?.events[0]?.undo).toEqual({
          op: "transaction.revert",
          transactionId,
          splits: {
            before: expectedSplitsSnapshots,
            after: [
              {
                id: splitIdLow,
                amountMinor: -4_500,
                currency: "GBP",
                categoryId: ownCat.id,
                flowType: "essential_regular",
                note: "Household updated",
              },
              {
                id: splitIdHigh,
                amountMinor: -5_500,
                currency: "GBP",
                categoryId: globalCat.id,
                flowType: "discretionary_irregular",
                note: "Food updated",
              },
            ],
          },
        });
        await replaceTransactionSplits(
          tx,
          personas.owner.spaceId,
          transactionId,
          expectedSplitsSnapshots,
        );

        await expect(
          replaceTransactionSplits(tx, personas.owner.spaceId, transactionId, [
            { id: splitIdLow, amountMinor: -10_000, note: "bad\uD800note" },
          ]),
        ).rejects.toMatchObject({ name: "SplitsQueryError", code: "invalid_input" });

        await expect(
          replaceTransactionSplits(tx, personas.owner.spaceId, transactionId, [
            { id: splitIdLow, amountMinor: -5_000 },
            { id: splitIdLow, amountMinor: -5_000 },
          ]),
        ).rejects.toMatchObject({ name: "SplitsQueryError", code: "invalid_split_id" });

        expect(validateTransactionSplitsSum(-10_000, [-6_000, -4_000])).toBe(-10_000);
        expect(validateTransactionSplitsSum(-10_000, [])).toBe(0);
        expect(() => validateTransactionSplitsSum(-10_000, [-5_000, -4_000])).toThrow(
          expect.objectContaining({ name: "SplitsQueryError", code: "splits_sum_mismatch" }),
        );

        await expect(
          replaceTransactionSplits(tx, personas.owner.spaceId, transactionId, [
            { amountMinor: -5_000 },
            { amountMinor: -4_000 },
          ]),
        ).rejects.toMatchObject({ name: "SplitsQueryError", code: "splits_sum_mismatch" });

        const afterRefusal = await listSplitsByTransaction(
          tx,
          personas.owner.spaceId,
          transactionId,
        );
        expect(afterRefusal.map((row) => row.amountMinor).sort((a, b) => a - b)).toEqual([
          -6_000, -4_000,
        ]);

        const mixedRes = await replaceTransactionSplits(tx, personas.owner.spaceId, transactionId, [
          { amountMinor: -12_000, note: "Gross" },
          { amountMinor: 2_000, note: "Rebate" },
        ]);
        const mixed = mixedRes?.splits;
        expect(mixed?.map((row) => row.amountMinor).sort((a, b) => a - b)).toEqual([
          -12_000, 2_000,
        ]);
        expect(mixedRes?.events[0]?.undo).toEqual({
          op: "transaction.revert",
          transactionId,
          splits: {
            before: [
              {
                id: splitIdLow,
                amountMinor: -4_000,
                currency: "GBP",
                categoryId: globalCat.id,
                flowType: "discretionary_irregular",
                note: "Household",
              },
              {
                id: splitIdHigh,
                amountMinor: -6_000,
                currency: "GBP",
                categoryId: ownCat.id,
                flowType: "essential_regular",
                note: "Food",
              },
            ],
            after: (mixed ?? []).map((row) => ({
              id: row.id,
              amountMinor: row.amountMinor,
              currency: row.currency,
              categoryId: row.categoryId,
              flowType: row.flowType,
              note: row.note,
            })),
          },
        });
        await tx.execute(sql`set constraints all immediate`);
        const persistedMixed = await listSplitsByTransaction(
          tx,
          personas.owner.spaceId,
          transactionId,
        );
        expect(persistedMixed.map((row) => row.id)).toEqual((mixed ?? []).map((row) => row.id));
        expect(persistedMixed.map((row) => row.amountMinor).sort((a, b) => a - b)).toEqual([
          -12_000, 2_000,
        ]);

        await expect(
          replaceTransactionSplits(tx, personas.owner.spaceId, transactionId, [
            { amountMinor: -10_000, currency: "EUR" },
          ]),
        ).rejects.toMatchObject({ name: "SplitsQueryError", code: "currency_mismatch" });

        expect(() => validateTransactionSplitsSum(100, [9_007_199_254_740_991, 2])).toThrow(
          MinorUnitsError,
        );
        await expect(
          replaceTransactionSplits(tx, personas.owner.spaceId, transactionId, [
            { amountMinor: 9_007_199_254_740_991 },
            { amountMinor: 2 },
          ]),
        ).rejects.toThrow(MinorUnitsError);

        const cleared = await replaceTransactionSplits(
          tx,
          personas.owner.spaceId,
          transactionId,
          [],
        );
        expect(cleared?.splits).toEqual([]);
        expect(cleared?.events).toHaveLength(1);
        expect(cleared?.events[0]?.undo).toEqual({
          op: "transaction.revert",
          transactionId,
          splits: {
            before: (mixed ?? []).map((row) => ({
              id: row.id,
              amountMinor: row.amountMinor,
              currency: row.currency,
              categoryId: row.categoryId,
              flowType: row.flowType,
              note: row.note,
            })),
            after: [],
          },
        });
        const clearedAgain = await replaceTransactionSplits(
          tx,
          personas.owner.spaceId,
          transactionId,
          [],
        );
        expect(clearedAgain).toEqual({ splits: [], events: [] });
        await tx.execute(sql`set constraints all immediate`);
        expect(await listSplitsByTransaction(tx, personas.owner.spaceId, transactionId)).toEqual(
          [],
        );
      });
    });
  });

  test("[control:B07-S6-SPLITS-AGGREGATE-GUARD] SQL sum over transaction_splits.amount_minor inside minorUnits guard throws MinorUnitsError on 9007199254740991 + 2 and returns safe integer otherwise", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const safeTxn = await seedTransaction(tx, personas.owner.spaceId, 1_500);
      await replaceTransactionSplits(tx, personas.owner.spaceId, safeTxn.transactionId, [
        { amountMinor: 900 },
        { amountMinor: 600 },
      ]);
      const [safeRow] = await tx
        .select({
          total: sql<number>`sum(${transactionSplits.amountMinor})`.mapWith(
            transactionSplits.amountMinor,
          ),
        })
        .from(transactionSplits)
        .where(eq(transactionSplits.transactionId, safeTxn.transactionId));
      expect(safeRow?.total).toBe(1_500);
      expect(Number.isSafeInteger(safeRow?.total)).toBe(true);

      const bigTxnA = await seedTransaction(tx, personas.owner.spaceId, 9_007_199_254_740_991);
      const bigTxnB = await seedTransaction(tx, personas.owner.spaceId, 2);
      await replaceTransactionSplits(tx, personas.owner.spaceId, bigTxnA.transactionId, [
        { amountMinor: 9_007_199_254_740_991 },
      ]);
      await replaceTransactionSplits(tx, personas.owner.spaceId, bigTxnB.transactionId, [
        { amountMinor: 2 },
      ]);

      await expect(
        tx
          .select({
            total: sql<number>`sum(${transactionSplits.amountMinor})`.mapWith(
              transactionSplits.amountMinor,
            ),
          })
          .from(transactionSplits)
          .where(
            sql`${transactionSplits.transactionId} in (${bigTxnA.transactionId}, ${bigTxnB.transactionId})`,
          )
          .execute(),
      ).rejects.toThrow(MinorUnitsError);
    });
  });
});

describe("packages/db/src/queries/splits.ts", () => {
  test("[control:B07-S6-SPLITS-ISOLATION] enforces Space isolation, foreign Category refusal, and hiding rule under BYPASSRLS beside positive controls", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const ownerTxn = await seedTransaction(tx, personas.owner.spaceId, -5_000);
      const otherTxn = await seedTransaction(tx, personas.other.spaceId, -3_000);
      const hiddenTxn = await seedTransaction(tx, personas.owner.spaceId, -2_000, "GBP", {
        removedAt: "2026-04-11T00:00:00Z",
      });

      const otherCat = await inRole(
        tx,
        { role: "authenticated", userId: personas.other.userId },
        async (otherTx) => {
          const [cat] = await otherTx
            .insert(categories)
            .values({
              spaceId: personas.other.spaceId,
              slug: `other-cat-${otherTxn.transactionId.slice(0, 8)}`,
              name: "Other Space Cat",
              flowTypeDefault: "discretionary_irregular",
            })
            .returning({ id: categories.id });
          if (cat === undefined) {
            throw new Error("expected other Space category");
          }
          return cat;
        },
      );

      await replaceTransactionSplits(tx, personas.owner.spaceId, ownerTxn.transactionId, [
        { amountMinor: -2_000 },
        { amountMinor: -3_000 },
      ]);
      await replaceTransactionSplits(tx, personas.other.spaceId, otherTxn.transactionId, [
        { amountMinor: -3_000 },
      ]);

      expect(
        (await listSplitsByTransaction(tx, personas.owner.spaceId, ownerTxn.transactionId)).length,
      ).toBe(2);
      expect(
        await listSplitsByTransaction(tx, personas.other.spaceId, ownerTxn.transactionId),
      ).toEqual([]);

      expect(
        await replaceTransactionSplits(tx, personas.other.spaceId, ownerTxn.transactionId, []),
      ).toBeNull();
      expect(
        (await listSplitsByTransaction(tx, personas.owner.spaceId, ownerTxn.transactionId)).length,
      ).toBe(2);

      await expect(
        replaceTransactionSplits(tx, personas.owner.spaceId, ownerTxn.transactionId, [
          { amountMinor: -5_000, categoryId: otherCat.id },
        ]),
      ).rejects.toMatchObject({ name: "SplitsQueryError", code: "invalid_category_id" });
      expect(
        (await listSplitsByTransaction(tx, personas.owner.spaceId, ownerTxn.transactionId)).length,
      ).toBe(2);

      expect(
        await replaceTransactionSplits(tx, personas.owner.spaceId, hiddenTxn.transactionId, [
          { amountMinor: -2_000 },
        ]),
      ).toBeNull();

      await tx
        .update(transactions)
        .set({ removedAt: "2026-04-12T00:00:00Z" })
        .where(eq(transactions.id, ownerTxn.transactionId));
      expect(
        await listSplitsByTransaction(tx, personas.owner.spaceId, ownerTxn.transactionId),
      ).toEqual([]);
    });
  });

  test("resolves via @sumdoor/db/queries/splits from apps/api with no root export, client import, or relations()", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/splits", API_SRC_DIR);
    expect(resolved).toBe(SPLITS_QUERY_FILE);
    expect("replaceTransactionSplits" in dbRoot).toBe(false);

    const source = readFileSync(SPLITS_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("relations(");
    expect(source).not.toContain("with:");
    expect(source).not.toContain("localeCompare");
  });
});
