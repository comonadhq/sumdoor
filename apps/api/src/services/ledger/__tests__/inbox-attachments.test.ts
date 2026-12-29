import { afterAll, beforeAll, expect, test } from "bun:test";

import {
  createAttachment,
  deleteAttachment,
  getAttachmentById,
  listAttachmentsByTransaction,
} from "@sumdoor/db/queries/attachments";
import { inboxItems, transactions } from "@sumdoor/db/schema";
import {
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "@sumdoor/db/test/roles";
import { eq } from "drizzle-orm";

import { databaseRefusalOf } from "../../../api/sqlstate";
import { inboxAttachmentSource } from "../../inbox/read-contracts";
import { prepareAttachmentRemoval } from "../transaction-attachments";
import { linkInboxAttachment, unlinkInboxAttachment } from "../write-contracts";

let helper: RoleTestDb;
let personas: SeededPersonas;
const transactionId = "00000000-0000-4000-8003-000000000901";
const inboxItemId = "b1900000-0000-4000-8000-000000000001";
const pair = { transactionId, inboxItemId };

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});
afterAll(async () => {
  await helper?.close();
});

test("[control:INBOX-LINK] Ledger reads the trusted original and only an exact unmatch can remove the link", async () => {
  const {
    owner: { spaceId },
    other,
  } = personas;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    expect(await linkInboxAttachment(db, other.spaceId, pair)).toBeNull();
    const linked = await linkInboxAttachment(db, spaceId, pair);
    if (!linked) throw new Error("expected an Inbox link");
    expect(linked).toMatchObject({
      ...pair,
      events: [{ event: "transaction.updated", undo: null }],
    });
    const { attachmentId } = linked;
    const file = await getAttachmentById(db, spaceId, attachmentId);
    if (!file) throw new Error("missing linked Attachment");
    expect(file).toMatchObject({
      ...pair,
      path: `${spaceId}/inbox/coffee.pdf`,
      kind: "receipt",
      lineItems: [{ name: "Coffee beans" }],
    });
    expect(await listAttachmentsByTransaction(db, spaceId, transactionId)).toContainEqual(file);
    expect(await getAttachmentById(db, other.spaceId, attachmentId)).toBeNull();
    expect(await deleteAttachment(db, spaceId, attachmentId)).toBeNull();
    expect(await unlinkInboxAttachment(db, other.spaceId, linked)).toBeNull();
    expect(
      await unlinkInboxAttachment(db, spaceId, { ...linked, inboxItemId: crypto.randomUUID() }),
    ).toBeNull();
    expect(
      await unlinkInboxAttachment(db, spaceId, { ...linked, transactionId: crypto.randomUUID() }),
    ).toBeNull();
    const removed = await unlinkInboxAttachment(db, spaceId, linked);
    expect(removed).toMatchObject({
      ...pair,
      attachmentId,
      events: [{ event: "transaction.updated", undo: null }],
    });
    expect(await getAttachmentById(db, spaceId, attachmentId)).toBeNull();
    expect(await unlinkInboxAttachment(db, spaceId, linked)).toBeNull();
    expect((await inboxAttachmentSource(db, spaceId, inboxItemId))?.path).toBe(file.path);
    expect(await linkInboxAttachment(db, spaceId, pair)).not.toBeNull();
  });
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    expect(
      (await listAttachmentsByTransaction(db, spaceId, transactionId)).some(
        (file) => file.inboxItemId === inboxItemId,
      ),
    ).toBe(false);
  });
});

test("[control:INBOX-DETACH] toAttachmentSnapshot supplies removal Undo only for manual files, even at the same path", async () => {
  const { spaceId } = personas.owner;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const input = {
      transactionId,
      path: `${spaceId}/attachments/file.pdf`,
      kind: "receipt" as const,
    };
    const linked = await createAttachment(db, spaceId, { ...input, inboxItemId });
    if (!linked) throw new Error("expected an Inbox link");
    const id = linked.attachment.id;
    expect(linked.events[0].payload.diff).toEqual([
      { field: "attachments", old: null, new: { id, path: input.path, kind: input.kind } },
    ]);
    expect(linked.events[0].undo).toBeNull();
    expect(await prepareAttachmentRemoval(db, spaceId, transactionId, id)).toEqual({
      ok: false,
      refusal: { code: "FORBIDDEN" },
    });
    expect((await getAttachmentById(db, spaceId, id))?.inboxItemId).toBe(inboxItemId);
    const manual = await createAttachment(db, spaceId, { ...input, inboxItemId: null });
    if (!manual) throw new Error("expected a manual Attachment");
    expect(manual.attachment.inboxItemId).toBeNull();
    expect(manual.events[0].undo).toEqual({
      op: "transaction.revert",
      transactionId,
      attachments: {
        door: "transactions_detach",
        remove: [{ id: manual.attachment.id, path: input.path, kind: input.kind }],
      },
    });
    expect(
      await unlinkInboxAttachment(db, spaceId, { ...pair, attachmentId: manual.attachment.id }),
    ).toBeNull();
  });
});

test("unlink returns the canonical Inbox ID when the caller uses uppercase", async () => {
  const { spaceId } = personas.owner;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const linked = await linkInboxAttachment(db, spaceId, pair);
    if (!linked) throw new Error("expected an Inbox link");
    const removed = await unlinkInboxAttachment(db, spaceId, {
      ...linked,
      inboxItemId: linked.inboxItemId.toUpperCase(),
    });
    expect(removed?.inboxItemId).toBe(linked.inboxItemId);
  });
});

test("a duplicate Inbox link violates the unique index for the document", async () => {
  const { spaceId } = personas.owner;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    expect(await linkInboxAttachment(db, spaceId, pair)).not.toBeNull();
    const refusal = await linkInboxAttachment(db, spaceId, pair).catch(databaseRefusalOf);
    expect(refusal).toEqual({ sqlstate: "23505", constraint: "attachments_one_inbox_link" });
  });
});

test("hidden Transactions cannot receive an Inbox link", async () => {
  const { spaceId } = personas.owner;
  const kept = "00000000-0000-4000-8003-000000000101";
  for (const hidden of [
    { removedAt: "2026-12-29T00:00:00Z" },
    { mergedIntoId: kept },
    { supersededById: kept },
  ]) {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      await db.update(transactions).set(hidden).where(eq(transactions.id, transactionId));
      expect(await linkInboxAttachment(db, spaceId, pair)).toBeNull();
    });
  }
});

test("unclassified and other documents cannot supply an Attachment", async () => {
  const { spaceId } = personas.owner;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    for (const state of [
      { type: null, status: "processing" },
      { type: "other", status: "archived" },
    ] as const) {
      await db.update(inboxItems).set(state).where(eq(inboxItems.id, inboxItemId));
      expect(await linkInboxAttachment(db, spaceId, pair)).toBeNull();
    }
  });
});

test("the owner cannot lock a linked Attachment for manual removal", async () => {
  const { spaceId, userId } = personas.owner;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const linked = await linkInboxAttachment(db, spaceId, pair);
    if (!linked) throw new Error("expected an Inbox link");
    const { attachmentId } = linked;
    await inRole(db, { role: "authenticated", userId }, async (owner) => {
      expect((await getAttachmentById(owner, spaceId, attachmentId))?.inboxItemId).toBe(
        inboxItemId,
      );
      expect(await getAttachmentById(owner, spaceId, attachmentId, { lock: true })).toBeNull();
      expect(await prepareAttachmentRemoval(owner, spaceId, transactionId, attachmentId)).toEqual({
        ok: false,
        refusal: { code: "FORBIDDEN" },
      });
    });
    expect((await getAttachmentById(db, spaceId, attachmentId))?.inboxItemId).toBe(inboxItemId);
  });
});
