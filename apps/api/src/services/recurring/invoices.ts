import type { Db } from "@sumdoor/db/queries/db";
import { upsertInvoice } from "@sumdoor/db/queries/recurring";
import { billOccurrences as bills } from "@sumdoor/db/schema";
import { and, eq, inArray } from "drizzle-orm";

import { invoicesForBackfill, lockInboxItem } from "../inbox/read-contracts";
import { inboxLink } from "../ledger/read-contracts";
import { withRecurringWrite } from "./write";

export async function syncInvoice(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  unmatchedId?: string,
) {
  const item = await lockInboxItem(db, spaceId, inboxItemId);
  if (item?.type !== "invoice" || !item.dueDate || item.status === "processing") return;
  const link = await inboxLink(db, spaceId, inboxItemId);
  await upsertInvoice(
    db,
    {
      spaceId,
      inboxItemId,
      expectedDate: item.dueDate,
      expectedMinor: item.amountMinor,
      currency: item.currency,
      transactionId: link?.transactionId ?? null,
    },
    unmatchedId,
  );
}

export async function backfillInvoices(db: Db, spaceId: string) {
  await withRecurringWrite(db, spaceId, async (write) => {
    let after: string | undefined;
    for (;;) {
      const page = await invoicesForBackfill(write, spaceId, after);
      const last = page.at(-1);
      if (!last) return;
      for (const { inboxItemId } of page) await syncInvoice(write, spaceId, inboxItemId);
      after = last.inboxItemId;
    }
  });
}

export async function recheckInvoiceLinks(db: Db, spaceId: string, transactions: string[]) {
  const rows = await db
    .select({ id: bills.inboxItemId })
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, spaceId),
        eq(bills.source, "invoice"),
        inArray(bills.transactionId, transactions),
      ),
    )
    .orderBy(bills.inboxItemId);
  for (const { id } of rows) {
    if (id) await syncInvoice(db, spaceId, id);
  }
}
