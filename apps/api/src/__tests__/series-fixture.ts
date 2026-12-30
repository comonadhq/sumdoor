import type { Db } from "@sumdoor/db/queries/db";
import { recurringSeries } from "@sumdoor/db/schema";

export async function confirmedSeries(db: Db, spaceId: string, accountId: string, payment: string) {
  const [series] = await db
    .insert(recurringSeries)
    .values({
      spaceId,
      nameKey: "rail",
      direction: "outflow",
      amountClusterId: payment,
      matchRule: {
        name_key: "rail",
        amount_min_minor: 1000,
        amount_max_minor: 1000,
        day_window: 4,
      },
      evidenceIds: [payment],
      memberTransactionIds: [payment],
      primaryAccountId: accountId,
      cadence: "monthly",
      dayRule: { day: 30 },
      expectedMinor: 1000,
      currency: "EUR",
      expectedTolerancePct: 2,
      lastSeen: "2026-10-30",
      status: "mature",
      userConfirmed: true,
    })
    .returning({ id: recurringSeries.id });
  if (!series) throw new Error("Missing Recurring series");
  return series.id;
}
