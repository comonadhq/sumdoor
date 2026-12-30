import type { SeriesSignal } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { recurringRejections, recurringSeries as series } from "@sumdoor/db/schema";
import { and, arrayOverlaps, eq } from "drizzle-orm";
import { z } from "zod";

import { getInboxItem, invoiceGroup } from "../inbox/read-contracts";

export async function invoiceFiles(db: Db, spaceId: string, inboxItemId: string) {
  const item = await getInboxItem(db, spaceId, inboxItemId);
  if (item?.type !== "invoice") return [];
  const group = z.object({ invoiceNumber: z.string().trim().min(1) }).safeParse(item.extracted);
  if (!group.success) return [item.id];
  return (await invoiceGroup(db, spaceId, group.data.invoiceNumber)).map((row) => row.inboxItemId);
}

export async function recurringMerchantSpaces(db: Db, merchantId: string) {
  const spaces = new Set<string>();
  for (const table of [series, recurringRejections]) {
    const rows = await db
      .selectDistinct({ spaceId: table.spaceId })
      .from(table)
      .where(eq(table.merchantId, merchantId));
    for (const { spaceId } of rows) spaces.add(spaceId);
  }
  return [...spaces];
}

export async function confirmedMemberships(db: Db, spaceId: string, ids: readonly string[]) {
  const result = new Map<string, SeriesSignal>();
  if (!ids.length) return result;
  const wanted = new Set(ids);
  const rows = await db
    .select({
      members: series.memberTransactionIds,
      importance: series.importance,
      flowTypeOverride: series.flowTypeOverride,
    })
    .from(series)
    .where(
      and(
        eq(series.spaceId, spaceId),
        eq(series.userConfirmed, true),
        arrayOverlaps(series.memberTransactionIds, [...wanted]),
      ),
    )
    .orderBy(series.id);
  for (const { members, importance, flowTypeOverride } of rows) {
    for (const id of members) {
      if (wanted.has(id) && !result.has(id))
        result.set(id, { importance, flowTypeOverride, userConfirmed: true });
    }
  }
  return result;
}

export async function confirmedMembership(db: Db, spaceId: string, transactionId: string) {
  return (await confirmedMemberships(db, spaceId, [transactionId])).get(transactionId) ?? null;
}
