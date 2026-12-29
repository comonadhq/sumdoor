import { createAttachment, deleteAttachment } from "@sumdoor/db/queries/attachments";
import type { Db } from "@sumdoor/db/queries/db";
import { attachments, transactions } from "@sumdoor/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { serviceContextStatement } from "../../api/roles";
import { spaceOwnerId } from "../access/read-contracts";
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

export async function withLedgerWrite<T>(db: Db, spaceId: string, work: (write: Db) => Promise<T>) {
  const [role] = await db.execute(sql`select current_user as role`);
  if (role?.role === "sumdoor_service" || role?.role === "sumdoor_jobs") return work(db);
  if (role?.role !== "authenticated" || !(await spaceOwnerId(db, spaceId)))
    throw new Error("Space unavailable");
  try {
    return await db.transaction(async (write) => {
      await write.execute(serviceContextStatement(null));
      return work(write);
    });
  } finally {
    await db.execute(sql`set local role authenticated`);
  }
}

export async function moveLedgerAttachments(
  db: Db,
  spaceId: string,
  from: string,
  to: string,
  ids: readonly string[],
) {
  const pair = await db
    .select({
      id: transactions.id,
      mergedIntoId: transactions.mergedIntoId,
      supersededById: transactions.supersededById,
    })
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), inArray(transactions.id, [from, to])))
    .orderBy(transactions.id)
    .for("update");
  if (
    pair.length !== 2 ||
    !pair.some((row) => {
      const target = row.id === from ? to : from;
      return row.mergedIntoId === target || row.supersededById === target;
    })
  )
    throw new Error("Invalid canonical pair");
  return withLedgerWrite(db, spaceId, async (write) => {
    const moved = await write
      .update(attachments)
      .set({ transactionId: to })
      .where(
        and(
          eq(attachments.spaceId, spaceId),
          eq(attachments.transactionId, from),
          inArray(attachments.id, [...ids]),
        ),
      )
      .returning({ id: attachments.id });
    if (moved.length !== ids.length) throw new Error("Incomplete canonical Attachment move");
    return moved;
  });
}
