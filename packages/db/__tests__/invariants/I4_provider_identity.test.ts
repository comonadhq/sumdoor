import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { replayPending } from "../../../../apps/api/src/services/ledger/pending";
import { canonicalRow } from "../../../../apps/api/src/services/ledger/upsert";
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
  readonly bookedDate?: string;
  readonly mergedIntoId?: string;
  readonly notes?: string;
  readonly lockedFields?: string[];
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

describe("I4_provider_identity replay under sumdoor_service", () => {
  test("[control:B21-I4-RESET] a two-day gap keeps the pending edit and day eight retires only the unlinked row", async () => {
    await helper.withRolledBackRole(SERVICE, async (tx) => {
      const { spaceId } = personas.owner;
      const accountId = await openAccount(tx, "I4 Reset");
      const row = { accountId, providerTxnId: null, status: "pending" } as const;
      const first = await insertRow(tx, {
        ...row,
        lockedFields: ["notes"],
        rawDescription: "PENDING - BOOKS",
        notes: "Keep",
      });
      const second = await insertRow(tx, {
        ...row,
        lockedFields: ["notes"],
        rawDescription: "TRAIN",
        notes: "Recover",
      });
      const reset = (asOf: string) =>
        replayPending(tx, {
          spaceId,
          accountId,
          kind: "reset",
          provider: "saltedge",
          source: { origin: "live" },
          asOf,
          currentPendingIds: [],
        });
      const list = async () =>
        (await listTransactions(tx, spaceId, { filters: { accountId } })).items
          .map(({ id }) => id)
          .sort();
      expect((await reset("2026-05-05")).events).toEqual([]);
      expect(await list()).toEqual([first, second].sort());
      const posted = await insertRow(tx, {
        accountId,
        providerTxnId: "book",
        rawDescription: "BOOKS",
        bookedDate: "2026-05-06",
      });
      expect((await reset("2026-05-06")).result.moved).toEqual([posted]);
      expect(await getTransactionById(tx, spaceId, posted)).toMatchObject({ notes: "Keep" });
      await reset("2026-05-11");
      expect(await list()).toEqual([second, posted].sort());
      expect((await reset("2026-05-12")).result.review).toEqual([
        { transactionId: second, reason: "pending_expired" },
      ]);
      expect((await reset("2026-05-12")).events).toEqual([]);
      expect(await list()).toEqual([posted]);
      expect(await tx.select().from(transactions).where(eq(transactions.id, second))).toMatchObject(
        [
          {
            notes: "Recover",
            status: "excluded",
            supersededById: null,
            lockedFields: ["notes"],
            removedAt: expect.any(String),
          },
        ],
      );
    });
  });

  test("[control:B21-I4-PATH] changes through either predecessor affect one visible identity, then none", async () => {
    await helper.withRolledBackRole(SERVICE, async (tx) => {
      const { spaceId } = personas.owner;
      const accountId = await openAccount(tx, "I4 Path");
      const survivor = await insertRow(tx, { accountId, providerTxnId: "kept" });
      const loser = await insertRow(tx, {
        accountId,
        providerTxnId: "old",
        mergedIntoId: survivor,
      });
      const first = await insertRow(tx, {
        accountId,
        providerTxnId: "first",
        status: "pending",
        supersededById: loser,
      });
      const key = { spaceId, accountId, provider: "plaid", source: { origin: "live" } } as const;
      const modify = {
        ...key,
        kind: "modify",
        providerTxnId: "first",
        amountMinor: -1500,
      } as const;
      const remove = {
        ...key,
        kind: "remove",
        providerTxnId: "old",
        removedAt: "2026-05-08T00:00:00Z",
      } as const;
      await replayPending(tx, modify);
      expect((await listTransactions(tx, spaceId, { filters: { accountId } })).items).toMatchObject(
        [{ id: survivor, amountMinor: -1500 }],
      );
      expect((await replayPending(tx, modify)).events).toEqual([]);
      await replayPending(tx, remove);
      expect((await replayPending(tx, { ...remove, providerTxnId: "first" })).events).toEqual([]);
      expect((await replayPending(tx, { ...modify, amountMinor: -1550 })).events).toEqual([]);
      expect((await listTransactions(tx, spaceId, { filters: { accountId } })).items).toEqual([]);
      const rows = await tx
        .select()
        .from(transactions)
        .where(eq(transactions.accountId, accountId));
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row.id === first)).toMatchObject({
        supersededById: loser,
        removedAt: null,
      });
      expect(rows.find((row) => row.id === loser)).toMatchObject({
        mergedIntoId: survivor,
        amountMinor: -1250,
      });
      expect(rows.find((row) => row.id === survivor)).toMatchObject({
        amountMinor: -1500,
        removedAt: expect.any(String),
      });
    });
  });

  test("[control:B21-I4-REFUSE] cyclic paths and foreign targets fail before either write", async () => {
    await helper.withRolledBackRole(SERVICE, async (tx) => {
      const { spaceId } = personas.owner;
      const accountId = await openAccount(tx, "I4 Cycle");
      const first = await insertRow(tx, { accountId, providerTxnId: "first" });
      const next = await insertRow(tx, { accountId, providerTxnId: "next", mergedIntoId: first });
      await tx.update(transactions).set({ supersededById: next }).where(eq(transactions.id, first));
      const key = {
        spaceId,
        accountId,
        providerTxnId: "first",
        provider: "plaid",
        source: { origin: "live" },
      } as const;
      const rows = () =>
        tx
          .select()
          .from(transactions)
          .where(eq(transactions.accountId, accountId))
          .orderBy(transactions.id);
      const before = await rows();
      await expect(
        replayPending(tx, { ...key, kind: "modify", amountMinor: -999 }),
      ).rejects.toThrow("Canonical cycle");
      await expect(
        replayPending(tx, { ...key, kind: "remove", removedAt: "2026-05-09T00:00:00Z" }),
      ).rejects.toThrow("Canonical cycle");
      const foreign = before.map((row) =>
        row.id === next ? { ...row, spaceId: personas.other.spaceId, mergedIntoId: null } : row,
      );
      expect(() => canonicalRow(foreign, key)).toThrow("Canonical target unavailable");
      const { account } = await createAccount(tx, personas.other.spaceId, {
        name: "I4 Other",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
      });
      const [other] = await tx
        .insert(transactions)
        .values({
          spaceId: personas.other.spaceId,
          accountId: account.id,
          providerTxnId: "next",
          amountMinor: -250,
          currency: "GBP",
          bookedDate: "2026-05-04",
          status: "posted",
        })
        .returning();
      if (!other) throw new Error("Missing foreign fixture");
      await expect(
        tx.transaction((write) =>
          write
            .update(transactions)
            .set({ supersededById: other.id })
            .where(eq(transactions.id, first)),
        ),
      ).rejects.toMatchObject({
        cause: { code: "23503", constraint_name: "transactions_superseded_by_fkey" },
      });
      expect(await rows()).toEqual(before);
      expect(await tx.select().from(transactions).where(eq(transactions.id, other.id))).toEqual([
        other,
      ]);
    });
  });
});
