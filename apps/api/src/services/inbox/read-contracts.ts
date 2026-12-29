import type { Db } from "@sumdoor/db/queries/db";
import { lockInboxItem } from "@sumdoor/db/queries/inbox";

export async function inboxAttachmentSource(db: Db, spaceId: string, inboxItemId: string) {
  const item = await lockInboxItem(db, spaceId, inboxItemId);
  if (!item || !item.type || item.type === "other") return null;
  const [path] = item.filePaths;
  if (!path) throw new Error("Inbox original is missing");
  return {
    inboxItemId: item.id,
    path,
    kind: item.type,
    extracted: item.extracted,
    lineItems: item.lineItems,
  };
}

export {
  getInboxItem,
  invoiceGroup,
  invoicesForBackfill,
  listInbox,
} from "@sumdoor/db/queries/inbox";
