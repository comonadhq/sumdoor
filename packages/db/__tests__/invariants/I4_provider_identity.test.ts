import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { createAccount } from "../../src/queries/accounts";
import type { Db } from "../../src/queries/db";
import {
  getTransactionById,
  listTransactions,
  searchTransactions,
  updateTransactions,
} from "../../src/queries/transactions";
import { transactions } from "../../src/schema";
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

type ProviderRow = {
  readonly accountId: string;
  readonly providerTxnId: string | null;
  readonly rawDescription?: string;
  readonly status?: "pending" | "posted";
  readonly supersededById?: string;
};

async function openAccount(tx: Db, name: string): Promise<string> {
  const { account } = await createAccount(tx, personas.owner.spaceId, {
    name,
    kind: "checking",
    classification: "asset",
    currency: "GBP",
  });
  return account.id;
}

function insertRow(db: Db, row: ProviderRow): Promise<string> {
  return db.transaction(async (savepoint) => {
    const [inserted] = await savepoint
      .insert(transactions)
      .values({
        spaceId: personas.owner.spaceId,
        bookedDate: "2026-05-04",
        amountMinor: -1_250,
        currency: "GBP",
        status: "posted",
        ...row,
      })
      .returning({ id: transactions.id });
    if (inserted === undefined) throw new Error("expected an inserted Transaction");
    return inserted.id;
  });
}

const SERVICE: TestRole = { role: "sumdoor_service" };

describe("I4_provider_identity", () => {
  test("one Account holds a Provider id once, and another Account may hold the same id", async () => {
    await helper.withRolledBackRole(SERVICE, async (tx) => {
      const first = await openAccount(tx, "I4 First");
      const second = await openAccount(tx, "I4 Second");
      const kept = await insertRow(tx, { accountId: first, providerTxnId: "prov-1" });
      await expect(
        insertRow(tx, { accountId: first, providerTxnId: "prov-1" }),
      ).rejects.toMatchObject({
        cause: { code: "23505", constraint_name: "transactions_account_id_provider_txn_id_key" },
      });
      await insertRow(tx, { accountId: second, providerTxnId: "prov-1" });

      const listed = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId: first },
      });
      expect(listed.items.map((row) => row.id)).toEqual([kept]);
    });
  });

  test("rows without a Provider id are not bound by the identity", async () => {
    await helper.withRolledBackRole(SERVICE, async (tx) => {
      const accountId = await openAccount(tx, "I4 No Provider");
      const ids = [
        await insertRow(tx, { accountId, providerTxnId: null }),
        await insertRow(tx, { accountId, providerTxnId: null }),
      ];
      const listed = await listTransactions(tx, personas.owner.spaceId, { filters: { accountId } });
      expect(listed.items.map((row) => row.id).sort()).toEqual(ids.sort());
    });
  });

  test("a User cannot delete a Transaction of their own Space", async () => {
    const { userId } = personas.owner;
    await helper.withRolledBackRole({ role: "authenticated", userId }, async (tx) => {
      const accountId = await openAccount(tx, "I4 No Delete");
      const id = await insertRow(tx, { accountId, providerTxnId: "prov-delete" });
      await expect(
        tx.transaction((savepoint) =>
          savepoint.delete(transactions).where(eq(transactions.id, id)),
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      expect((await getTransactionById(tx, personas.owner.spaceId, id))?.id).toBe(id);
    });
  });

  test("[control:B07-S8-I4] a superseded row is absent from the list, both searches, the read by id and the update path, and stays in the table", async () => {
    await helper.withRolledBackRole(SERVICE, async (tx) => {
      const { spaceId } = personas.owner;
      const accountId = await openAccount(tx, "I4 Superseded");
      const posted = await insertRow(tx, {
        accountId,
        providerTxnId: "prov-posted",
        rawDescription: "QUILLFEATHER BOOKSHOP",
      });
      const pending = await insertRow(tx, {
        accountId,
        providerTxnId: "prov-pending",
        rawDescription: "PENDING QUILLFEATHER BOOKSHOP",
        status: "pending",
      });
      const read = async () => {
        const filters = { accountId };
        const list = await listTransactions(tx, spaceId, { filters });
        const words = await searchTransactions(tx, spaceId, { filters, query: "quillfeather" });
        const fuzzy = await searchTransactions(tx, spaceId, { filters, query: "quillfether" });
        expect([words.matchMode, fuzzy.matchMode]).toEqual(["fts", "trgm"]);
        return [list, words, fuzzy].map((page) => page.items.map((row) => row.id).sort());
      };

      const both = [posted, pending].sort();
      expect(await read()).toEqual([both, both, both]);

      await tx
        .update(transactions)
        .set({ supersededById: posted })
        .where(eq(transactions.id, pending));

      expect(await read()).toEqual([[posted], [posted], [posted]]);
      expect(await getTransactionById(tx, spaceId, pending)).toBeNull();
      const update = await updateTransactions(tx, spaceId, {
        ids: [pending],
        actor: "system",
        patch: { notes: "late" },
      });
      expect(update).toEqual({ ok: false, items: [], missingIds: [pending], events: [] });
      const stored = await tx
        .select({ status: transactions.status, notes: transactions.notes })
        .from(transactions)
        .where(eq(transactions.id, pending));
      expect(stored).toEqual([{ status: "pending", notes: null }]);
    });
  });
});
