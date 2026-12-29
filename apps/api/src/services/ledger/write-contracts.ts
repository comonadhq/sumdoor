import { createAttachment, deleteAttachment } from "@sumdoor/db/queries/attachments";
import type { Db } from "@sumdoor/db/queries/db";
import { z } from "zod";

import { inboxAttachmentSource } from "../inbox/read-contracts";
import type { WriteHooks } from "./snapshot-trigger";
import { createTransaction, getTransaction, TRANSACTIONS_CREATE } from "./transactions";

type InboxPair = { readonly transactionId: string; readonly inboxItemId: string };

export async function linkInboxAttachment(db: Db, spaceId: string, pair: InboxPair) {
  const source = await inboxAttachmentSource(db, spaceId, pair.inboxItemId);
  if (!source) return null;
  const linked = await createAttachment(db, spaceId, {
    transactionId: pair.transactionId,
    ...source,
  });
  if (!linked) return null;
  return {
    attachmentId: linked.attachment.id,
    transactionId: linked.attachment.transactionId,
    inboxItemId: source.inboxItemId,
    events: linked.events,
  };
}

export async function unlinkInboxAttachment(
  db: Db,
  spaceId: string,
  link: InboxPair & { readonly attachmentId: string },
) {
  const removed = await deleteAttachment(db, spaceId, link.attachmentId, {
    transactionId: link.transactionId,
    inboxItemId: link.inboxItemId,
  });
  if (!removed) return null;
  if (removed.attachment.inboxItemId === null)
    throw new Error("missing Inbox ID on the removed link");
  return {
    attachmentId: removed.attachment.id,
    transactionId: removed.attachment.transactionId,
    inboxItemId: removed.attachment.inboxItemId,
    events: removed.events,
  };
}

export const CREATE_FROM_INBOX = TRANSACTIONS_CREATE.extend({ id: z.guid() });

export async function createTransactionFromInbox(
  db: Db,
  spaceId: string,
  input: z.output<typeof CREATE_FROM_INBOX>,
  hooks: WriteHooks,
) {
  const { id: inboxItemId, ...transaction } = CREATE_FROM_INBOX.parse(input);
  const created = await createTransaction(db, spaceId, transaction, hooks);
  if (!created.ok) return created;
  const transactionId = created.result.id;
  const link = await linkInboxAttachment(db, spaceId, { transactionId, inboxItemId });
  if (!link || link.transactionId !== transactionId) throw new Error("Cannot link Inbox original");
  const result = await getTransaction(db, spaceId, transactionId);
  if (
    !result?.attachments.some(
      (file) => file.id === link.attachmentId && file.inboxItemId === link.inboxItemId,
    )
  )
    throw new Error("Cannot read linked Transaction");
  return { ok: true as const, result, events: [...created.events, ...link.events] };
}
