import type { SeriesSignal } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  billOccurrences as bills,
  recurringRejections,
  recurringSeries as series,
} from "@sumdoor/db/schema";
import { and, arrayOverlaps, eq, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import { z } from "zod";

import { type DetectionMode, recurringDetection } from "../access/read-contracts";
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

export function eligibleSeries(db: Db, spaceId: string, mode: DetectionMode) {
  return and(
    eq(series.spaceId, spaceId),
    inArray(series.status, ["early_detection", "mature"]),
    or(
      eq(series.userConfirmed, true),
      mode === "auto"
        ? and(
            eq(series.status, "mature"),
            sql`coalesce(array_length(${series.memberTransactionIds}, 1), 0) >= case when ${series.cadence} = 'annual' then 2 else 3 end`,
          )
        : undefined,
    ),
    notExists(
      db
        .select({ id: recurringRejections.id })
        .from(recurringRejections)
        .where(
          and(
            eq(recurringRejections.spaceId, spaceId),
            eq(recurringRejections.direction, series.direction),
            eq(recurringRejections.currency, series.currency),
            sql`${recurringRejections.targetAccountId} is not distinct from ${series.targetAccountId}`,
            or(
              sql`${recurringRejections.memberTransactionIds} && ${series.memberTransactionIds}`,
              sql`${recurringRejections.evidenceIds} && ${series.evidenceIds}`,
            ),
          ),
        ),
    ),
  );
}

export async function expectedBills(
  db: Db,
  spaceId: string,
  filter: { dueDate: string } | { occurrenceId: string },
) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode) return [];
  return db
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, spaceId),
        "dueDate" in filter
          ? eq(bills.expectedDate, filter.dueDate)
          : eq(bills.id, filter.occurrenceId),
        eq(bills.status, "expected"),
        isNull(bills.transactionId),
        or(
          isNull(bills.seriesId),
          inArray(
            bills.seriesId,
            db
              .select({ id: series.id })
              .from(series)
              .where(
                and(
                  eligibleSeries(db, spaceId, mode),
                  eq(series.direction, "outflow"),
                  eq(series.nextExpected, bills.expectedDate),
                ),
              ),
          ),
        ),
      ),
    )
    .orderBy(bills.id);
}

export async function currentOccurrence(db: Db, spaceId: string, occurrenceId: string) {
  const [bill] = await expectedBills(db, spaceId, { occurrenceId });
  return bill ?? null;
}

export async function outstandingEssential(
  db: Db,
  spaceId: string,
  seriesId: string,
  expectedDate: string,
) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode) return false;
  const [row] = await db
    .select({ id: series.id })
    .from(series)
    .where(
      and(
        eligibleSeries(db, spaceId, mode),
        eq(series.id, seriesId),
        eq(series.direction, "outflow"),
        eq(series.importance, "essential"),
        eq(series.nextExpected, expectedDate),
        notExists(
          db
            .select({ id: bills.id })
            .from(bills)
            .where(
              and(
                eq(bills.spaceId, spaceId),
                eq(bills.seriesId, seriesId),
                eq(bills.expectedDate, expectedDate),
                inArray(bills.status, ["paid", "paid_different", "late", "skipped"]),
              ),
            ),
        ),
      ),
    );
  return row !== undefined;
}

export async function reminderSpaces(db: Db, after?: string) {
  const rows = await db.execute(sql`
    select space_id from (
      select space_id from public.recurring_series
      union select space_id from public.bill_occurrences where status='expected'
    ) as candidates
    ${after ? sql`where space_id > ${after}` : sql``}
    order by space_id limit 500
  `);
  return rows.map((row) => z.guid().parse(row.space_id));
}
