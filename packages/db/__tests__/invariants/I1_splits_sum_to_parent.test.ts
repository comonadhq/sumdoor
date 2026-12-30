import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq, sql } from "drizzle-orm";

import { createAccount } from "../../src/queries/accounts";
import type { Db } from "../../src/queries/db";
import { listSplitsByTransaction, replaceTransactionSplits } from "../../src/queries/splits";
import { getTransactionById, updateTransactions } from "../../src/queries/transactions";
import { transactions, transactionSplits } from "../../src/schema";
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

const FINGERPRINT = "a".repeat(64);

function asOwner<T>(work: (tx: Db, spaceId: string, transactionId: string) => Promise<T>) {
  const { userId, spaceId } = personas.owner;
  return helper.withRolledBackRole({ role: "authenticated", userId }, async (tx) => {
    const { account } = await createAccount(tx, spaceId, {
      name: "I1 Account",
      kind: "checking",
      classification: "asset",
      currency: "GBP",
      manual: true,
    });
    const [parent] = await tx
      .insert(transactions)
      .values({
        spaceId,
        accountId: account.id,
        bookedDate: "2026-04-10",
        amountMinor: -10_000,
        currency: "GBP",
        status: "posted",
        rawDescription: "I1 PARENT",
        manual: true,
      })
      .returning({ id: transactions.id });
    if (parent === undefined) throw new Error("expected an inserted Transaction");
    return work(tx, spaceId, parent.id);
  });
}

const checkAtCommit = sql`set constraints all immediate`;
const deferToCommit = sql`set constraints all deferred`;

describe("I1_splits_sum_to_parent", () => {
  test("a Transaction with no Split passes the commit check and reads back with none", async () => {
    await asOwner(async (tx, spaceId, transactionId) => {
      await tx.execute(checkAtCommit);
      const detail = await getTransactionById(tx, spaceId, transactionId);
      expect(detail?.amountMinor).toBe(-10_000);
      expect(detail?.splits).toEqual([]);
    });
  });

  test("[control:B07-S8-I1] the Split query refuses a wrong sum before commit and leaves the stored Splits", async () => {
    await asOwner(async (tx, spaceId, transactionId) => {
      const written = await replaceTransactionSplits(tx, spaceId, transactionId, [
        { amountMinor: -6_000 },
        { amountMinor: -4_000 },
      ]);
      await expect(
        replaceTransactionSplits(tx, spaceId, transactionId, [
          { amountMinor: -6_000 },
          { amountMinor: -3_999 },
        ]),
      ).rejects.toMatchObject({ name: "SplitsQueryError", code: "splits_sum_mismatch" });
      expect(written?.splits).toHaveLength(2);
      expect(await listSplitsByTransaction(tx, spaceId, transactionId)).toEqual(
        written?.splits ?? [],
      );
    });
  });

  test("the schema refuses at commit a wrong sum that a writer other than the Split query leaves", async () => {
    await asOwner(async (tx, spaceId, transactionId) => {
      const writeSplit = (amountMinor: number) =>
        tx.transaction(async (savepoint) => {
          await savepoint
            .insert(transactionSplits)
            .values({ spaceId, transactionId, amountMinor, currency: "GBP" });
          await savepoint.execute(checkAtCommit);
        });
      await expect(writeSplit(-9_999)).rejects.toMatchObject({ cause: { code: "23514" } });
      await writeSplit(-10_000);
      const splits = await listSplitsByTransaction(tx, spaceId, transactionId);
      expect(splits.map((split) => split.amountMinor)).toEqual([-10_000]);
    });
  });

  test("a changed Transaction amount passes only when its Splits change with it", async () => {
    await asOwner(async (tx, spaceId, transactionId) => {
      await replaceTransactionSplits(tx, spaceId, transactionId, [
        { amountMinor: -6_000 },
        { amountMinor: -4_000 },
      ]);
      const changeAmount = (db: Db) =>
        updateTransactions(db, spaceId, {
          ids: [transactionId],
          actor: "user",
          patch: { amountMinor: -12_000 },
          fingerprint: FINGERPRINT,
        });
      await tx.execute(checkAtCommit);
      await tx.execute(deferToCommit);

      await expect(
        tx.transaction(async (savepoint) => {
          await changeAmount(savepoint);
          await savepoint.execute(checkAtCommit);
        }),
      ).rejects.toMatchObject({ cause: { code: "23514" } });

      await changeAmount(tx);
      await replaceTransactionSplits(tx, spaceId, transactionId, [
        { amountMinor: -6_000 },
        { amountMinor: -6_000 },
      ]);
      await tx.execute(checkAtCommit);
      const detail = await getTransactionById(tx, spaceId, transactionId);
      expect(detail?.amountMinor).toBe(-12_000);
      expect(detail?.splits.map((split) => split.amountMinor)).toEqual([-6_000, -6_000]);
    });
  });

  test("transaction_splits names its Transaction and has no Transfer column", async () => {
    await asOwner(async (tx) => {
      const rows = await tx.execute(sql`select attname::text as name from pg_catalog.pg_attribute
        where attrelid = 'public.transaction_splits'::regclass and attnum > 0
          and not attisdropped and attname ~ '(transaction|transfer)'`);
      expect(rows.map((row) => row.name)).toEqual(["transaction_id"]);
    });
  });

  test("[control:B21-I1] supersession and splits_stale cannot waive the exact sum", async () => {
    await asOwner(async (tx, spaceId, transactionId) => {
      const source = and(eq(transactions.spaceId, spaceId), eq(transactions.id, transactionId));
      const [pending] = await tx
        .update(transactions)
        .set({
          status: "pending",
          manual: false,
          bookedDate: null,
          authorizedDate: "2026-04-10",
        })
        .where(source)
        .returning();
      if (!pending) throw new Error("Missing pending row");
      const parts = await replaceTransactionSplits(tx, spaceId, transactionId, [
        { amountMinor: -6000 },
        { amountMinor: -4000 },
      ]);
      const [posted] = await tx
        .insert(transactions)
        .values({
          spaceId,
          accountId: pending.accountId,
          bookedDate: "2026-04-12",
          amountMinor: -12500,
          currency: "GBP",
          status: "posted",
          splitsStale: true,
        })
        .returning();
      if (!posted) throw new Error("Missing posted row");
      await tx.update(transactions).set({ supersededById: posted.id }).where(source);
      await tx.execute(checkAtCommit);
      await tx.execute(deferToCommit);
      await expect(
        tx.transaction(async (write) => {
          await write
            .update(transactionSplits)
            .set({ transactionId: posted.id })
            .where(
              and(
                eq(transactionSplits.spaceId, spaceId),
                eq(transactionSplits.transactionId, transactionId),
              ),
            );
          await write.execute(checkAtCommit);
        }),
      ).rejects.toMatchObject({ cause: { code: "23514" } });
      await tx.execute(checkAtCommit);
      expect(await getTransactionById(tx, spaceId, transactionId)).toBeNull();
      expect(await listSplitsByTransaction(tx, spaceId, transactionId)).toEqual([]);
      if (!parts) throw new Error("Missing original Splits");
      const stored = await tx
        .select()
        .from(transactionSplits)
        .where(
          and(
            eq(transactionSplits.spaceId, spaceId),
            eq(transactionSplits.transactionId, transactionId),
          ),
        )
        .orderBy(transactionSplits.id);
      expect(stored).toEqual([...parts.splits].sort((a, b) => a.id.localeCompare(b.id)));
      expect(await getTransactionById(tx, spaceId, posted.id)).toMatchObject({
        amountMinor: -12500,
        splitsStale: true,
        splits: [],
      });
    });
  });
});
