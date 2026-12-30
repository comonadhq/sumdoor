import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq, sql } from "drizzle-orm";

import { createAccount } from "../../src/queries/accounts";
import type { Db } from "../../src/queries/db";
import { replaceTransactionSplits } from "../../src/queries/splits";
import { findOrCreateTagByName, setTransactionTags } from "../../src/queries/tags";
import { getTransactionById, updateTransactions } from "../../src/queries/transactions";
import { transactions } from "../../src/schema";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../../src/test/roles";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

const SNAPSHOT = {
  baseAmountMinor: -2_100,
  baseCurrency: "GBP",
  fxRate: "0.8400000000",
  fxRateDate: "2026-04-01",
} as const;
const LATER_SNAPSHOT = {
  baseAmountMinor: -2_750,
  baseCurrency: "USD",
  fxRate: "1.1000000000",
  fxRateDate: "2026-04-10",
} as const;

async function insertPair(tx: Db): Promise<{ readonly edited: string; readonly plain: string }> {
  const { spaceId } = personas.owner;
  const { account } = await createAccount(tx, spaceId, {
    name: "I5 Account",
    kind: "checking",
    classification: "asset",
    currency: "EUR",
  });
  const row = {
    spaceId,
    accountId: account.id,
    bookedDate: "2026-04-01",
    amountMinor: -2_500,
    currency: "EUR",
    status: "posted" as const,
    rawDescription: "I5 ROW",
    ...SNAPSHOT,
  };
  const [edited, plain] = await tx
    .insert(transactions)
    .values([row, row])
    .returning({ id: transactions.id });
  if (edited === undefined || plain === undefined) throw new Error("expected two Transactions");
  return { edited: edited.id, plain: plain.id };
}

function userEdit<T>(tx: Db, work: (db: Db) => Promise<T>): Promise<T> {
  return inRole(tx, { role: "authenticated", userId: personas.owner.userId }, work);
}

describe("I5_locked_fields_survive", () => {
  test("[control:B07-S8-I5] a User's edit locks its columns, and a later system update keeps them beside a column it changes", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { edited, plain } = await insertPair(tx);

      await userEdit(tx, (db) =>
        updateTransactions(db, spaceId, {
          ids: [edited],
          actor: "user",
          patch: { displayName: "My bookshop", flowType: "essential_regular" },
        }),
      );
      const update = await updateTransactions(tx, spaceId, {
        ids: [edited, plain],
        actor: "system",
        patch: {
          displayName: "Bookshop Ltd",
          flowType: "discretionary_irregular",
          counterpartyName: "BOOKSHOP LTD",
        },
      });

      expect(update.items.map((item) => item.skippedLockedFields)).toEqual([
        ["flow_type", "display_name"],
        [],
      ]);
      expect(await getTransactionById(tx, spaceId, edited)).toMatchObject({
        displayName: "My bookshop",
        flowType: "essential_regular",
        counterpartyName: "BOOKSHOP LTD",
        lockedFields: ["flow_type", "display_name"],
      });
      expect(await getTransactionById(tx, spaceId, plain)).toMatchObject({
        displayName: "Bookshop Ltd",
        flowType: "discretionary_irregular",
        counterpartyName: "BOOKSHOP LTD",
        lockedFields: [],
      });
    });
  });

  test("base_amount_minor alone in locked_fields keeps all four snapshot columns", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { edited, plain } = await insertPair(tx);
      await tx
        .update(transactions)
        .set({ lockedFields: ["base_amount_minor"] })
        .where(eq(transactions.id, edited));

      await updateTransactions(tx, spaceId, {
        ids: [edited, plain],
        actor: "system",
        patch: LATER_SNAPSHOT,
      });

      expect(await getTransactionById(tx, spaceId, edited)).toMatchObject(SNAPSHOT);
      expect(await getTransactionById(tx, spaceId, plain)).toMatchObject(LATER_SNAPSHOT);
    });
  });

  test("a change of Tags or Splits leaves locked_fields and the locked value, and a later User's edit writes the locked column", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { edited } = await insertPair(tx);
      const editNotes = (notes: string) =>
        userEdit(tx, (db) =>
          updateTransactions(db, spaceId, { ids: [edited], actor: "user", patch: { notes } }),
        );

      await editNotes("first note");
      await userEdit(tx, async (db) => {
        const { tag } = await findOrCreateTagByName(db, spaceId, "I5 Tag");
        await setTransactionTags(db, spaceId, edited, [tag.id]);
        await replaceTransactionSplits(db, spaceId, edited, [
          { amountMinor: -1_500 },
          { amountMinor: -1_000 },
        ]);
      });
      const between = await getTransactionById(tx, spaceId, edited);
      expect(between).toMatchObject({ notes: "first note", lockedFields: ["notes"] });
      expect([between?.tags.length, between?.splits.length]).toEqual([1, 2]);

      await editNotes("second note");
      expect(await getTransactionById(tx, spaceId, edited)).toMatchObject({
        notes: "second note",
        lockedFields: ["notes"],
      });
    });
  });

  test("[control:B21-I5] a same-ID amount and FX update applies only unlocked fields before I1", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { edited } = await insertPair(tx);
      await tx
        .update(transactions)
        .set({
          providerTxnId: "stable",
          lockedFields: ["amount_minor", "base_amount_minor", "notes"],
          notes: "Keep",
        })
        .where(and(eq(transactions.id, edited), eq(transactions.spaceId, spaceId)));
      await replaceTransactionSplits(tx, spaceId, edited, [{ amountMinor: -2500 }]);
      const result = await updateTransactions(tx, spaceId, {
        ids: [edited],
        actor: "system",
        fingerprint: "a".repeat(64),
        patch: { amountMinor: -3000, ...LATER_SNAPSHOT, notes: null, bookedDate: "2026-04-04" },
      });
      await tx.execute(sql`set constraints all immediate`);
      expect(result.items.map((row) => row.updatedFields)).toEqual([["booked_date"]]);
      expect(await getTransactionById(tx, spaceId, edited)).toMatchObject({
        providerTxnId: "stable",
        bookedDate: "2026-04-04",
        amountMinor: -2500,
        notes: "Keep",
        ...SNAPSHOT,
        splits: [{ amountMinor: -2500 }],
        splitsStale: false,
      });
    });
  });
});
