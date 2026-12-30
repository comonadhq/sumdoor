import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { eq } from "drizzle-orm";

import { replayPending } from "../../../../apps/api/src/services/ledger/pending";
import { createAccount } from "../../src/queries/accounts";
import {
  createAttachment,
  deleteAttachment,
  getAttachmentById,
  listAttachmentsByTransaction,
} from "../../src/queries/attachments";
import type { Db } from "../../src/queries/db";
import { listSplitsByTransaction, replaceTransactionSplits } from "../../src/queries/splits";
import {
  addTransactionTags,
  findOrCreateTagByName,
  listTagsForTransaction,
  removeTransactionTags,
  setTransactionTags,
} from "../../src/queries/tags";
import {
  getTransactionById,
  listTransactions,
  searchTransactions,
  updateTransactions,
} from "../../src/queries/transactions";
import { attachments, transactions, transactionSplits, transactionTags } from "../../src/schema";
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

async function storedDetails(tx: Db, id: string) {
  return {
    transaction: await storedRow(tx, id),
    tags: await tx.select().from(transactionTags).where(eq(transactionTags.transactionId, id)),
    splits: await tx
      .select()
      .from(transactionSplits)
      .where(eq(transactionSplits.transactionId, id))
      .orderBy(transactionSplits.id),
    attachments: await tx.select().from(attachments).where(eq(attachments.transactionId, id)),
  };
}

async function readDetails(tx: Db, spaceId: string, id: string, attachmentId: string) {
  return {
    tags: (await listTagsForTransaction(tx, spaceId, id)).length,
    splits: (await listSplitsByTransaction(tx, spaceId, id)).length,
    attachments: (await listAttachmentsByTransaction(tx, spaceId, id)).length,
    attachmentById: (await getAttachmentById(tx, spaceId, attachmentId))?.id ?? null,
  };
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

  test("[control:B07-S8-I14] no mutation query writes to a merged row or brings it back, and its Tag, Splits and Attachment are hidden and stay in their tables", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { winner, loser } = await insertDuplicates(tx);
      const { tag } = await findOrCreateTagByName(tx, spaceId, "I14 Tag");
      const { tag: otherTag } = await findOrCreateTagByName(tx, spaceId, "I14 Other Tag");
      await setTransactionTags(tx, spaceId, loser, [tag.id]);
      await replaceTransactionSplits(tx, spaceId, loser, [
        { amountMinor: -1_000 },
        { amountMinor: -250 },
      ]);
      const created = await createAttachment(tx, spaceId, {
        transactionId: loser,
        path: `${spaceId}/i14-stored.pdf`,
        kind: "receipt",
      });
      if (created === null) throw new Error("expected an Attachment on a visible Transaction");
      const attachmentId = created.attachment.id;
      expect(await readDetails(tx, spaceId, loser, attachmentId)).toEqual({
        tags: 1,
        splits: 2,
        attachments: 1,
        attachmentById: attachmentId,
      });

      await tx.update(transactions).set({ mergedIntoId: winner }).where(eq(transactions.id, loser));
      const before = await storedDetails(tx, loser);
      expect(before).toMatchObject({
        transaction: [{ id: loser, mergedIntoId: winner }],
        tags: [{ tagId: tag.id }],
        splits: [{ transactionId: loser }, { transactionId: loser }],
        attachments: [{ id: attachmentId }],
      });
      expect(await readDetails(tx, spaceId, loser, attachmentId)).toEqual({
        tags: 0,
        splits: 0,
        attachments: 0,
        attachmentById: null,
      });

      const update = await updateTransactions(tx, spaceId, {
        ids: [loser],
        actor: "user",
        patch: { notes: "again", status: "posted", removedAt: null },
      });
      expect(update).toEqual({ ok: false, items: [], missingIds: [loser], events: [] });
      expect(
        await replaceTransactionSplits(tx, spaceId, loser, [{ amountMinor: -1_250 }]),
      ).toBeNull();
      expect(await setTransactionTags(tx, spaceId, loser, [otherTag.id])).toBeNull();
      expect((await addTransactionTags(tx, spaceId, [loser], [otherTag.id])).events).toEqual([]);
      expect((await removeTransactionTags(tx, spaceId, [loser], [tag.id])).events).toEqual([]);
      expect(
        await createAttachment(tx, spaceId, {
          transactionId: loser,
          path: `${spaceId}/i14.pdf`,
          kind: "receipt",
        }),
      ).toBeNull();
      expect(await deleteAttachment(tx, spaceId, attachmentId)).toBeNull();
      expect(
        await deleteAttachment(tx, spaceId, attachmentId, { transactionId: loser }),
      ).toBeNull();

      expect(await storedDetails(tx, loser)).toEqual(before);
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
      "balances.ts: accountBalancesDaily",
      "recurring.ts: recurringRejections",
      "rollups.ts: monthly",
      "splits.ts: transactionSplits",
      "tags.ts: transactionTags",
      "transfers.ts: rejectedTransfers",
      "valuations.ts: valuations",
    ]);
  });
});

test("I14_no_resurrection [control:S10-STORED] a resync through a merged ID keeps both stored predecessors intact", async () => {
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
    const { spaceId } = personas.owner;
    const { accountId, winner, loser } = await insertDuplicates(tx);
    const pending = crypto.randomUUID();
    await tx.insert(transactions).values({
      id: pending,
      spaceId,
      accountId,
      providerTxnId: "held",
      currency: "GBP",
      amountMinor: -1250,
      bookedDate: "2026-05-03",
      status: "pending",
      supersededById: loser,
    });
    await tx.update(transactions).set({ mergedIntoId: winner }).where(eq(transactions.id, loser));
    await tx
      .update(transactions)
      .set({ notes: "Ticket", lockedFields: ["notes"] })
      .where(eq(transactions.id, winner));
    const predecessors = () => Promise.all([storedRow(tx, pending), storedRow(tx, loser)]);
    const original = await predecessors();
    const change = {
      spaceId,
      accountId,
      provider: "plaid",
      source: { origin: "relink" },
      kind: "modify",
      amountMinor: -1251,
    } as const;
    await replayPending(tx, { ...change, providerTxnId: "prov-loser" });
    expect((await replayPending(tx, { ...change, providerTxnId: "held" })).events).toEqual([]);
    expect(await predecessors()).toEqual(original);
    expect(await getTransactionById(tx, spaceId, pending)).toBeNull();
    expect(await getTransactionById(tx, spaceId, loser)).toBeNull();
    expect((await listTransactions(tx, spaceId, { filters: { accountId } })).items).toMatchObject([
      { id: winner, amountMinor: -1251, notes: "Ticket" },
    ]);
    expect(await storedRow(tx, winner)).toMatchObject([
      { providerTxnId: "prov-winner", lockedFields: ["notes"] },
    ]);
  });
});
