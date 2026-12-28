import type { Db } from "@sumdoor/db/queries/db";
import { merchantAliases } from "@sumdoor/db/schema";
import { normaliseDescriptor } from "@sumdoor/merchants";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { homeCountry } from "../access/read-contracts";
import {
  correctionCandidates,
  ENRICHMENT_BATCH_SIZE,
  type EnrichmentRow,
} from "../ledger/read-contracts";

export const ALIAS_CHANGE = z
  .object({
    id: z.guid(),
    before: z.guid().nullable(),
    after: z.guid(),
    pattern: z.string(),
  })
  .transform((change) => (change.before === change.after ? null : change));
type AliasChange = z.input<typeof ALIAS_CHANGE>;

export function lockMerchantChanges(db: Db, spaceId: string) {
  return db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${spaceId}, 0))`);
}

export function descriptor(row: EnrichmentRow) {
  return normaliseDescriptor(row.rawDescription ?? row.counterpartyName ?? "").normalized;
}

function market(row: EnrichmentRow, home: string | null) {
  return row.countrySource === "provider_location" ? (row.countryCode ?? home) : home;
}

export function aliasKey(row: EnrichmentRow, home: string | null) {
  return {
    pattern: descriptor(row),
    provider: row.importBatchId ? "csv" : "manual",
    country: market(row, home),
  } as const;
}

export async function* aliasMatches(
  db: Db,
  spaceId: string,
  key: ReturnType<typeof aliasKey>,
  home: string | null,
  assignedMerchantId?: string,
) {
  let cursor: string | undefined;
  do {
    const page = await correctionCandidates(
      db,
      spaceId,
      key.provider === "csv",
      cursor,
      assignedMerchantId,
    );
    for (const row of page) {
      if (market(row, home) === key.country && descriptor(row) === key.pattern) yield row;
    }
    cursor = page.length === ENRICHMENT_BATCH_SIZE ? page.at(-1)?.id : undefined;
  } while (cursor);
}

export async function checkAlias(
  db: Db,
  spaceId: string,
  alias: AliasChange | null,
  rows: readonly { id: string }[],
) {
  await lockMerchantChanges(db, spaceId);
  if (!alias) return true;
  const [current] = await db
    .select()
    .from(merchantAliases)
    .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)))
    .for("update");
  if (current?.merchantId !== alias.after || current.pattern !== alias.pattern) return false;
  const { provider, country, pattern } = current;
  if (provider !== "manual" && provider !== "csv") return false;
  const home = await homeCountry(db, spaceId);
  const restoring = new Set(rows.map((row) => row.id));
  for await (const row of aliasMatches(
    db,
    spaceId,
    { provider, country, pattern },
    home,
    alias.after,
  )) {
    if (!restoring.has(row.id) && row.lockedFields.includes("merchant_id")) return false;
  }
  return true;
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
