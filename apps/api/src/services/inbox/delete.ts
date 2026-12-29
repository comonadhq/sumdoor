import type { Db } from "@sumdoor/db/queries/db";
import { getInboxItem, lockInboxItem, lockOriginal } from "@sumdoor/db/queries/inbox";
import { inboxItems } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { and, eq } from "drizzle-orm";

import { inboxLink } from "../ledger/read-contracts";
import { removeDocumentFiles } from "./documents";
import { withInboxWrite } from "./match";
import { documentFilesOwned, ownsDocumentPath } from "./read-contracts";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "inbox" });
const missing = { ok: false, refusal: { code: "FORBIDDEN" } } as const;

export async function deleteInboxItem(
  db: Db,
  spaceId: string,
  id: string,
  confirm: (effect: string) => void,
) {
  const original = (await getInboxItem(db, spaceId, id))?.filePaths[0];
  if (!original || !ownsDocumentPath(spaceId, original)) return missing;
  await lockOriginal(db, original);
  return withInboxWrite(db, spaceId, async (write) => {
    const item = await lockInboxItem(write, spaceId, id);
    if (!item || !(await documentFilesOwned(write, spaceId, item))) return missing;
    if (item.status === "matched" || (await inboxLink(write, spaceId, id, "any")))
      return { ok: false, refusal: { code: "CONFLICT", reason: "unmatch_required" } } as const;

    confirm(t("deleteEffect"));
    try {
      await removeDocumentFiles([...item.filePaths].reverse());
    } catch {
      return { ok: false, refusal: { code: "SERVICE_UNAVAILABLE" } } as const;
    }
    await write
      .delete(inboxItems)
      .where(and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.id, id)));
    const payload = { inboxItemId: id };
    return {
      ok: true,
      result: payload,
      events: [{ event: "inbox.deleted", keyParts: [id], payload, undo: null }],
    } as const;
  });
}
