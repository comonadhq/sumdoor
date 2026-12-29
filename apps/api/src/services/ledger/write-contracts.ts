import { createAttachment, deleteAttachment } from "@sumdoor/db/queries/attachments";
import type { Db } from "@sumdoor/db/queries/db";

import { inboxAttachmentSource } from "../inbox/read-contracts";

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
