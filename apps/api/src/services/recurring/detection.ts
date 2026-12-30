import { isDeepStrictEqual } from "node:util";

import type { Db } from "@sumdoor/db/queries/db";
import { recurringEvents, recurringSeries } from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { detect, type HistoryRow, type Identity, type Series, seriesKey } from "@sumdoor/recurring";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { recurringDetection } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import { categoriesByIds } from "../enrichment/read-contracts";
import { recurringHistory } from "../ledger/read-contracts";
import { outstandingEssential } from "./read-contracts";
import { saveSeries } from "./series";
import { withRecurringWrite } from "./write";

type Source = { transactionId: string } | { importBatchId: string } | "daily" | "history";

export async function detectSeries(
  db: Db,
  spaceId: string,
  asOf: string,
  source: Source = "history",
): Promise<DomainEvent[]> {
  const mode = await recurringDetection(db, spaceId);
  if (!mode || mode === "off") return [];
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${spaceId} || ':recurring',0))`,
  );
  const history: (HistoryRow & { transferId: string | null; fromSource: boolean })[] = [];
  const sourceTransfers = new Set<string>();
  const cadenceHints = new Map<string, NonNullable<HistoryRow["cadenceHint"]>>();
  let after: string | undefined;
  for (;;) {
    const page = await recurringHistory(db, spaceId, asOf, after);
    const last = page.at(-1);
    if (!last) break;
    after = last.id;
    const categories = await categoriesByIds(
      db,
      spaceId,
      page.flatMap((row) => (row.categoryId ? [row.categoryId] : [])),
    );
    const hints = new Map(categories.map((c) => [c.id, c]));
    for (const { destination, transferId, categoryId, amountMinor, ...row } of page) {
      if (amountMinor === null) continue;
      const fromSource =
        typeof source === "object" &&
        ("transactionId" in source
          ? row.id === source.transactionId && row.importBatchId === null
          : row.importBatchId === source.importBatchId);
      if (transferId && !destination) {
        if (fromSource) sourceTransfers.add(transferId);
        continue;
      }
      const category = categoryId ? hints.get(categoryId) : undefined;
      if (category?.cadenceHint) cadenceHints.set(row.id, category.cadenceHint);
      history.push({
        ...row,
        transferId,
        fromSource,
        amountMinor: BigInt(amountMinor),
        amountAgnostic: category?.amountAgnostic,
        cadenceHint: category?.cadenceHint,
        ...(destination
          ? { leg: "debit", targetAccountId: destination }
          : { leg: "unpaired", targetAccountId: null }),
      });
    }
  }
  const trigger =
    typeof source === "object"
      ? history.find(
          (row) => row.fromSource || (row.transferId && sourceTransfers.has(row.transferId)),
        )
      : undefined;
  if (typeof source === "object" && !trigger) return [];
  const schedules = await withRecurringWrite(db, spaceId, (write) =>
    write
      .select({
        status: recurringSeries.status,
        currency: recurringSeries.currency,
        direction: recurringSeries.direction,
        merchantId: recurringSeries.merchantId,
        targetAccountId: recurringSeries.targetAccountId,
        nameKey: recurringSeries.nameKey,
        memberIds: recurringSeries.memberTransactionIds,
        lastSeen: recurringSeries.lastSeen,
        nextExpected: recurringSeries.nextExpected,
        hint: sql<unknown>`${recurringSeries.dayRule}->'cadence_hint'`,
      })
      .from(recurringSeries)
      .where(eq(recurringSeries.spaceId, spaceId))
      .orderBy(recurringSeries.id)
      .for("update"),
  );
  const expectedByLastPayment = new Map<
    string,
    Pick<Series, "spaceId" | "lastSeen" | "memberIds" | "nextExpected">
  >();
  const decisions = new Map<string, "muted">();
  for (const schedule of schedules) {
    const { memberIds, lastSeen, nextExpected, hint } = schedule;
    const first = memberIds[0];
    if (first && schedule.status === "muted") {
      const { merchantId, targetAccountId, nameKey, currency, direction } = schedule;
      let identity: Identity;
      if (merchantId) identity = { kind: "merchant", merchantId };
      else if (targetAccountId) identity = { kind: "target", targetAccountId };
      else if (nameKey) identity = { kind: "name", nameKey };
      else throw new Error("Missing Recurring series identity");
      decisions.set(seriesKey({ spaceId, currency, direction, identity }, first), "muted");
    }
    const last = memberIds.at(-1);
    if (last && lastSeen && isDeepStrictEqual(hint, cadenceHints.get(last) ?? null))
      expectedByLastPayment.set(last, { spaceId, memberIds, lastSeen, nextExpected });
  }
  const events: DomainEvent[] = [];
  for (const proposal of detect({ history, asOf, expectedByLastPayment, decisions })) {
    const last = proposal.memberIds.at(-1);
    const result = await saveSeries(
      db,
      spaceId,
      proposal,
      last ? cadenceHints.get(last) : undefined,
    );
    if (!result?.change) continue;
    const { created, saved, transitions } = result.change;
    const seriesId = result.id;
    const { importance, status, userConfirmed } = saved;
    if (created) {
      const { kind: _kind, ...subject } = proposal.identity;
      events.push({
        event: "series.detected",
        keyParts: [seriesId],
        payload: {
          seriesId,
          ...subject,
          cadence: proposal.cadence,
          evidenceIds: proposal.memberIds,
          expected: {
            amountMinor: minorUnitsFromDriver(proposal.expectedMinor),
            currency: proposal.currency,
          },
        },
      });
    }
    for (const change of transitions) {
      if (change.kind === "matured")
        events.push({
          event: "series.matured",
          keyParts: [seriesId, "matured"],
          payload: { seriesId, importance, nextExpected: proposal.nextExpected },
        });
      if (change.kind === "tombstoned" && status !== "muted") {
        const data = z
          .object({ expectedDate: z.iso.date(), missedBy: z.int() })
          .parse(change.payload);
        events.push({
          event: "series.tombstoned",
          keyParts: [seriesId, data.expectedDate],
          payload: { seriesId, ...data },
        });
      }
    }
    if (
      status === "muted" ||
      status === "tombstoned" ||
      !(userConfirmed || (mode === "auto" && status === "mature"))
    )
      continue;
    for (const change of proposal.events) {
      const noticeSource = { origin: "live" } as const;
      if (
        change.kind === "missed" &&
        source === "daily" &&
        change.at === asOf &&
        (await outstandingEssential(db, spaceId, seriesId, change.payload.expectedDate))
      ) {
        events.push({
          event: "series.missed",
          keyParts: [seriesId, change.payload.expectedDate],
          noticeSource,
          payload: { seriesId, importance, ...change.payload },
        });
      }
      if (change.kind !== "amount_changed" && change.kind !== "account_changed") continue;
      if (
        typeof source !== "object" ||
        !("transactionId" in source) ||
        change.payload.transactionId !== trigger?.id
      )
        continue;
      const [stored] = await db
        .select({ id: recurringEvents.id })
        .from(recurringEvents)
        .where(
          and(
            eq(recurringEvents.spaceId, spaceId),
            eq(recurringEvents.seriesId, seriesId),
            eq(recurringEvents.kind, change.kind),
            eq(recurringEvents.at, change.at),
            sql`${recurringEvents.payload}->>'transactionId' = ${change.payload.transactionId}`,
          ),
        );
      if (!stored) continue;
      const amounts =
        change.kind === "amount_changed"
          ? {
              from: minorUnitsFromDriver(change.payload.from),
              to: minorUnitsFromDriver(change.payload.to),
            }
          : change.payload;
      events.push({
        event: `series.${change.kind}`,
        keyParts: [stored.id],
        noticeSource,
        payload: { seriesId, eventId: stored.id, from: amounts.from, to: amounts.to },
      });
    }
  }
  return events;
}
