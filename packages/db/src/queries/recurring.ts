import { and, eq, sql } from "drizzle-orm";

import { billOccurrences as bills, recurringRejections, recurringSeries } from "../schema";
import type { Db } from "./db";

export async function rekeyMerchant(db: Db, spaceId: string, loserId: string, winnerId: string) {
  for (const table of [recurringSeries, recurringRejections]) {
    await db
      .update(table)
      .set({ merchantId: winnerId })
      .where(and(eq(table.spaceId, spaceId), eq(table.merchantId, loserId)));
  }
}

export async function upsertInvoice(
  db: Db,
  invoice: {
    spaceId: string;
    inboxItemId: string;
    expectedDate: string;
    expectedMinor: number | null;
    currency: string | null;
    transactionId: string | null;
  },
  unmatchedId?: string,
) {
  const linked = invoice.transactionId !== null;
  const detach = sql`${bills.transactionId} = ${unmatchedId ?? null}::uuid`;
  const settled = sql`${bills.status} in ('paid','paid_different','late','skipped')`;
  await db
    .insert(bills)
    .values({ ...invoice, source: "invoice", status: linked ? "paid" : "expected" })
    .onConflictDoUpdate({
      target: [bills.spaceId, bills.inboxItemId],
      set: {
        status: sql`case
          when excluded.transaction_id is not null and ${bills.status} not in ('late','paid_different') then 'paid'
          when excluded.transaction_id is null and ${detach} then 'expected'
          else ${bills.status} end`,
        transactionId: sql`case when excluded.transaction_id is not null then excluded.transaction_id
          when ${detach} then null else ${bills.transactionId} end`,
        expectedDate: sql`case when ${settled} then ${bills.expectedDate} else excluded.expected_date end`,
        expectedMinor: sql`case when ${settled} or ${bills.overrideAmountMinor} is not null
          then ${bills.expectedMinor} else excluded.expected_minor end`,
        currency: sql`case when ${settled} or ${bills.overrideAmountMinor} is not null
          then ${bills.currency} else excluded.currency end`,
      },
    });
}
