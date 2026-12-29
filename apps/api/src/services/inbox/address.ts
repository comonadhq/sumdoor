import type { Db } from "@sumdoor/db/queries/db";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";

import { currentInboxAddress } from "../access/read-contracts";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "inbox" });
export const rotationEffect = () => t("rotateEffect");

export function addressOf({ inboxSlug }: { inboxSlug: string }) {
  return { address: inboxSlug + "@inbox.sumdoor.com" };
}

export async function readAddress(db: Db, spaceId: string) {
  const current = await currentInboxAddress(db, spaceId);
  return current && addressOf(current);
}
