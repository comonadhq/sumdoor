import type { Db } from "@sumdoor/db/queries/db";
import { billOccurrences, recurringSeries as series } from "@sumdoor/db/schema";
import { and, eq } from "drizzle-orm";

import { recurringDetection } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import { eligibleSeries, expectedBills } from "./read-contracts";

export function reminderDate(asOf: string) {
  return Temporal.PlainDate.from(asOf).add({ days: 3 }).toString();
}

export async function reminderEvents(
  db: Db,
  spaceId: string,
  asOf: string,
): Promise<DomainEvent[]> {
  const mode = await recurringDetection(db, spaceId);
  if (!mode || mode === "off") return [];
  const dueDate = reminderDate(asOf);
  const due = await db
    .select()
    .from(series)
    .where(
      and(
        eligibleSeries(db, spaceId, mode),
        eq(series.direction, "outflow"),
        eq(series.nextExpected, dueDate),
      ),
    )
    .orderBy(series.id);
  if (due.length)
    await db
      .insert(billOccurrences)
      .values(
        due.map((row) => ({
          spaceId,
          source: "series" as const,
          seriesId: row.id,
          expectedDate: dueDate,
          expectedMinor: row.expectedMinor,
          currency: row.currency,
          targetAccountId: row.targetAccountId,
          cadence: row.targetAccountId ? row.cadence : null,
        })),
      )
      .onConflictDoNothing();
  const bills = await expectedBills(db, spaceId, { dueDate });
  return bills.map((bill) => ({
    event: "bill.due_soon",
    keyParts: [bill.id, dueDate],
    groupId: `bills:${dueDate}`,
    noticeSource: { origin: "live" },
    payload: {
      occurrenceId: bill.id,
      source: bill.source,
      dueDate,
      expected: {
        amountMinor: bill.overrideAmountMinor ?? bill.expectedMinor,
        currency: bill.currency,
      },
      ...(bill.inboxItemId ? { inboxItemId: bill.inboxItemId } : {}),
    },
  }));
}
