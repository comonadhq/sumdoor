import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { eq } from "drizzle-orm";

import { createAccount } from "../../src/queries/accounts";
import { createAttachment } from "../../src/queries/attachments";
import type { Db } from "../../src/queries/db";
import { listSplitsByTransaction, replaceTransactionSplits } from "../../src/queries/splits";
import {
  addTransactionTags,
  findOrCreateTagByName,
  removeTransactionTags,
  setTransactionTags,
} from "../../src/queries/tags";
import {
  getTransactionById,
  listTransactions,
  searchTransactions,
  updateTransactions,
} from "../../src/queries/transactions";
import { transactions } from "../../src/schema";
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

const QUERIES_DIR = join(import.meta.dir, "../../src/queries");

async function insertDuplicates(tx: Db) {
  const { spaceId } = personas.owner;
  const { account } = await createAccount(tx, spaceId, {
    name: "I14 Account",
    kind: "checking",
    classification: "asset",
    currency: "GBP",
  });
  const row = {
    spaceId,
    accountId: account.id,
    bookedDate: "2026-05-04",
    amountMinor: -1_250,
    currency: "GBP",
    status: "posted" as const,
    rawDescription: "QUILLFEATHER BOOKSHOP",
  };
  const [winner, loser] = await tx
    .insert(transactions)
    .values([
      { ...row, providerTxnId: "prov-winner" },
      { ...row, providerTxnId: "prov-loser" },
    ])
    .returning({ id: transactions.id });
  if (winner === undefined || loser === undefined) throw new Error("expected two Transactions");
  return { accountId: account.id, winner: winner.id, loser: loser.id };
}

function storedRow(tx: Db, id: string) {
  return tx.select().from(transactions).where(eq(transactions.id, id));
}

describe("I14_no_resurrection", () => {
  test("a merged row is absent from the list, both searches and the read by id, and stays in the table", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { accountId, winner, loser } = await insertDuplicates(tx);
      const read = async () => {
        const filters = { accountId };
        const list = await listTransactions(tx, spaceId, { filters });
        const words = await searchTransactions(tx, spaceId, { filters, query: "quillfeather" });
        const fuzzy = await searchTransactions(tx, spaceId, { filters, query: "quillfether" });
        expect([words.matchMode, fuzzy.matchMode]).toEqual(["fts", "trgm"]);
        return [list, words, fuzzy].map((page) => page.items.map((row) => row.id).sort());
      };

      const both = [winner, loser].sort();
      expect(await read()).toEqual([both, both, both]);
      await tx.update(transactions).set({ mergedIntoId: winner }).where(eq(transactions.id, loser));

      expect(await read()).toEqual([[winner], [winner], [winner]]);
      expect(await getTransactionById(tx, spaceId, loser)).toBeNull();
      expect(await storedRow(tx, loser)).toMatchObject([
        { id: loser, mergedIntoId: winner, providerTxnId: "prov-loser" },
      ]);
    });
  });

  test("[control:B07-S8-I14] no mutation query writes to a merged row or brings it back", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { winner, loser } = await insertDuplicates(tx);
      const { tag } = await findOrCreateTagByName(tx, spaceId, "I14 Tag");
      await tx.update(transactions).set({ mergedIntoId: winner }).where(eq(transactions.id, loser));
      const before = await storedRow(tx, loser);

      const update = await updateTransactions(tx, spaceId, {
        ids: [loser],
        actor: "user",
        patch: { notes: "again", status: "posted", removedAt: null },
      });
      expect(update).toEqual({ ok: false, items: [], missingIds: [loser], events: [] });
      expect(
        await replaceTransactionSplits(tx, spaceId, loser, [{ amountMinor: -1_250 }]),
      ).toBeNull();
      expect(await setTransactionTags(tx, spaceId, loser, [tag.id])).toBeNull();
      expect((await addTransactionTags(tx, spaceId, [loser], [tag.id])).events).toEqual([]);
      expect((await removeTransactionTags(tx, spaceId, [loser], [tag.id])).events).toEqual([]);
      expect(
        await createAttachment(tx, spaceId, {
          transactionId: loser,
          path: `${spaceId}/i14.pdf`,
          kind: "receipt",
        }),
      ).toBeNull();

      expect(await storedRow(tx, loser)).toEqual(before);
      expect(await listSplitsByTransaction(tx, spaceId, loser)).toEqual([]);
    });
  });

  test("no query of the query layer removes a Transaction", async () => {
    const removed: string[] = [];
    for await (const file of new Bun.Glob("*.ts").scan({ cwd: QUERIES_DIR })) {
      if (file.endsWith(".test.ts")) continue;
      const source = await Bun.file(join(QUERIES_DIR, file)).text();
      for (const [, table] of source.matchAll(/\b(?:db|tx)\s*\.delete\(\s*(\w+)\s*\)/g)) {
        removed.push(`${file}: ${table}`);
      }
      expect(source).not.toMatch(/\.delete\(\s*(?:\w+\.)?transactions\s*\)/);
      expect(source).not.toMatch(/\b(?:delete\s+from|truncate)\b/i);
    }
    expect([...new Set(removed)].sort()).toEqual([
      "attachments.ts: attachments",
      "splits.ts: transactionSplits",
      "tags.ts: transactionTags",
    ]);
  });
});
