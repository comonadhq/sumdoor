import type { Db } from "@sumdoor/db/queries/db";
import { merchantAliases } from "@sumdoor/db/schema";
import { normaliseDescriptor } from "@sumdoor/merchants";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  correctionCandidates,
  ENRICHMENT_BATCH_SIZE,
  type EnrichmentRow,
} from "../ledger/read-contracts";
import { hasLaterAliasAssignment } from "../notifications/read-contracts";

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
) {
  let cursor: string | undefined;
  do {
    const page = await correctionCandidates(db, spaceId, key.provider === "csv", cursor);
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
  activityId: string,
  revision: string | undefined,
) {
  await lockMerchantChanges(db, spaceId);
  if (!alias) return true;
  const [current] = await db
    .select()
    .from(merchantAliases)
    .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)))
    .for("update");
  if (current?.merchantId !== alias.after || current.pattern !== alias.pattern) return false;
  if (current.provider !== "manual" && current.provider !== "csv") return false;
  return !(await hasLaterAliasAssignment(db, spaceId, activityId, alias.id, revision));
}

export async function restoreAlias(
  db: Db,
  spaceId: string,
  alias: AliasChange,
  winners: ReadonlyMap<string, string>,
) {
  const winner = alias.before && winners.get(alias.before);
  if (winner) {
    const removed = await db.execute(sql`delete from public.merchant_aliases a
      using public.merchant_aliases w
      where a.space_id = ${spaceId} and a.id = ${alias.id}
        and w.space_id = a.space_id and w.id <> a.id and w.merchant_id = ${winner}
        and w.kind = a.kind and w.pattern = a.pattern and w.provider = a.provider
        and w.country is not distinct from a.country`);
    if (removed.count) return;
  }
  if (alias.before)
    await db
      .update(merchantAliases)
      .set({ merchantId: winner ?? alias.before })
      .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)));
  else
    await db
      .delete(merchantAliases)
      .where(and(eq(merchantAliases.spaceId, spaceId), eq(merchantAliases.id, alias.id)));
}
