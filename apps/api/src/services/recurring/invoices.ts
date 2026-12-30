import type { Db } from "@sumdoor/db/queries/db";
import { upsertInvoice } from "@sumdoor/db/queries/recurring";
import { billOccurrences as bills } from "@sumdoor/db/schema";
import { and, eq, inArray } from "drizzle-orm";

import { today } from "../../api/today";
import { timeZone } from "../access/read-contracts";
import { emit, type EnvelopedEvents } from "../emission";
import { invoicesForBackfill, lockInboxItem } from "../inbox/read-contracts";
import { inboxLink, postedPayment } from "../ledger/read-contracts";
import { settlePayment } from "./payments";
import { withRecurringWrite } from "./write";

export async function syncInvoice(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  unmatchedId?: string,
): Promise<EnvelopedEvents[]> {
  const item = await lockInboxItem(db, spaceId, inboxItemId);
  if (item?.type !== "invoice" || !item.dueDate || item.status === "processing") return [];
  const link = await inboxLink(db, spaceId, inboxItemId);
  await upsertInvoice(
    db,
    {
      spaceId,
      inboxItemId,
      expectedDate: item.dueDate,
      expectedMinor: item.amountMinor,
      currency: item.currency,
      transactionId: null,
    },
    link ? undefined : unmatchedId,
  );
  if (!link) return [];
  const payment = await postedPayment(db, spaceId, link.transactionId);
  if (!payment) return [];
  const [bill] = await db
    .select()
    .from(bills)
    .where(and(eq(bills.spaceId, spaceId), eq(bills.inboxItemId, inboxItemId)))
    .for("update");
  if (!bill) return [];
  const event = await settlePayment(db, bill, payment, 0, today(await timeZone(db, spaceId)));
  if (!event) return [];
  const envelope = { spaceId, actorKind: "system" as const, door: null, correlationId: bill.id };
  const [audit] = await emit(db, envelope, [event]);
  return audit?.written ? [{ envelope, events: [event] }] : [];
}

export async function backfillInvoices(db: Db, spaceId: string) {
  return withRecurringWrite(db, spaceId, async (write) => {
    const committed: EnvelopedEvents[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await invoicesForBackfill(write, spaceId, after);
      const last = page.at(-1);
      if (!last) return committed;
      for (const { inboxItemId } of page)
        committed.push(...(await syncInvoice(write, spaceId, inboxItemId)));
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
  const linked: EnvelopedEvents[] = [];
  for (const { id } of rows) {
    if (id) linked.push(...(await syncInvoice(db, spaceId, id)));
  }
  return linked;
}
