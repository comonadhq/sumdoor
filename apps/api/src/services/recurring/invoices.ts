import type { Db } from "@sumdoor/db/queries/db";
import { upsertInvoice } from "@sumdoor/db/queries/recurring";
import { billOccurrences as bills } from "@sumdoor/db/schema";
import { and, eq, inArray, or, sql } from "drizzle-orm";

import { today } from "../../api/today";
import { timeZone } from "../access/read-contracts";
import { emit, type EnvelopedEvents } from "../emission";
import { invoicesForBackfill, lockInboxItem } from "../inbox/read-contracts";
import { attachedInboxIds, inboxLink, postedPayment } from "../ledger/read-contracts";
import { reopenBill, settlePayment } from "./payments";
import { withRecurringWrite } from "./write";

export async function syncInvoice(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  unmatchedId?: string,
): Promise<EnvelopedEvents[]> {
  const item = await lockInboxItem(db, spaceId, inboxItemId);
  if (item?.type !== "invoice") return [];
  if (item.dueDate && item.status !== "processing") {
    await upsertInvoice(db, {
      spaceId,
      inboxItemId,
      expectedDate: item.dueDate,
      expectedMinor: item.amountMinor,
      currency: item.currency,
      transactionId: null,
    });
  }
  const [bill] = await db
    .select()
    .from(bills)
    .where(and(eq(bills.spaceId, spaceId), eq(bills.inboxItemId, inboxItemId)))
    .for("update");
  if (!bill) return [];
  const link = await inboxLink(db, spaceId, inboxItemId);
  async function debit(transactionId: string) {
    const posted = await postedPayment(db, spaceId, transactionId);
    return posted && posted.amountMinor < 0n ? posted : null;
  }
  const payment = link ? await debit(link.transactionId) : null;
  if (!payment && !bill.transactionId) return [];
  if (
    !link &&
    unmatchedId &&
    bill.transactionId &&
    unmatchedId !== bill.transactionId &&
    (await debit(bill.transactionId))
  )
    return [];
  const asOf = today(await timeZone(db, spaceId));
  const event = payment ? await settlePayment(db, bill, payment, 0, asOf) : null;
  if (!event) {
    if (bill.transactionId && bill.transactionId !== payment?.id)
      await reopenBill(db, spaceId, bill, bill.transactionId, asOf);
    return [];
  }
  if (bill.transactionId) return [];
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
  if (!transactions.length) return [];
  const rows = await db
    .select({ id: bills.inboxItemId })
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, spaceId),
        eq(bills.source, "invoice"),
        or(
          sql`${bills.transactionId} = any(${sql.param(transactions)}::uuid[])`,
          inArray(bills.inboxItemId, attachedInboxIds(db, spaceId, transactions)),
        ),
      ),
    )
    .orderBy(bills.inboxItemId);
  const linked: EnvelopedEvents[] = [];
  for (const { id } of rows) {
    if (id) linked.push(...(await syncInvoice(db, spaceId, id)));
  }
  return linked;
}
