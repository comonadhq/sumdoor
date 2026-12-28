import type { Db } from "@sumdoor/db/queries/db";
import { merchantAliases } from "@sumdoor/db/schema";
import { normaliseDescriptor } from "@sumdoor/merchants";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { EnrichmentRow } from "../ledger/read-contracts";
export const ALIAS_CHANGE = z.object({
  id: z.guid(),
  before: z.guid().nullable(),
  after: z.guid(),
  pattern: z.string(),
});
type AliasChange = z.output<typeof ALIAS_CHANGE>;

export function lockMerchantChanges(db: Db, spaceId: string) {
  return db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${spaceId}, 0))`);
}

export function descriptor(row: EnrichmentRow) {
  return normaliseDescriptor(row.rawDescription ?? row.counterpartyName ?? "").normalized;
}
export async function checkAlias(db: Db, spaceId: string, alias: AliasChange) {
  await lockMerchantChanges(db, spaceId);
  const [current] = await db
    .select()
    .from(merchantAliases)
    .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)))
    .for("update");
  return current?.merchantId === alias.after && current.pattern === alias.pattern;
}
export async function restoreAlias(db: Db, spaceId: string, alias: AliasChange) {
  if (alias.before)
    await db
      .update(merchantAliases)
      .set({ merchantId: alias.before })
      .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)));
  else
    await db
      .delete(merchantAliases)
      .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)));
}
