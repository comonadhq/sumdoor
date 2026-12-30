import { and, eq, sql } from "drizzle-orm";

import { billOccurrences as bills, recurringRejections, recurringSeries } from "../schema";
import type { Db } from "./db";

export async function rekeyMerchant(db: Db, spaceId: string, loserId: string, winnerId: string) {
  await db
    .update(recurringSeries)
    .set({ merchantId: winnerId })
    .where(and(eq(recurringSeries.spaceId, spaceId), eq(recurringSeries.merchantId, loserId)));
  await db.execute(sql`
    with moved as (
      delete from ${recurringRejections}
      where space_id = ${spaceId} and merchant_id = ${loserId}
      returning id, space_id, direction, currency, match_rule, evidence_ids, member_transaction_ids, at
    )
    insert into ${recurringRejections} as winner
      (id, space_id, merchant_id, direction, currency, match_rule, evidence_ids, member_transaction_ids, at)
    select id, space_id, ${winnerId}, direction, currency, match_rule, evidence_ids, member_transaction_ids, at
    from moved
    on conflict (space_id, direction, currency, merchant_id, rejection_key) do update set
      evidence_ids = array(
        select distinct id from unnest(winner.evidence_ids || excluded.evidence_ids) as evidence(id)
        order by id
      ),
      member_transaction_ids = array(
        select distinct id from unnest(winner.member_transaction_ids || excluded.member_transaction_ids) as members(id)
        order by id
      )
  `);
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
