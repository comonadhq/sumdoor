import { afterAll, beforeAll, expect, test } from "bun:test";

import {
  createAttachment,
  deleteAttachment,
  getAttachmentById,
  listAttachmentsByTransaction,
} from "@sumdoor/db/queries/attachments";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "@sumdoor/db/test/roles";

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
