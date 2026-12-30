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
import { initialSchedule, settleConfirmed, settleSeries } from "./payments";
import { calendarSeries, eligibleSeries, outstandingEssential } from "./read-contracts";
import { saveSeries } from "./series";
import { withRecurringWrite } from "./write";

type Source = { transactionId: string } | { importBatchId: string } | "daily" | "history";

async function lockedSchedules(db: Db, spaceId: string) {
  return withRecurringWrite(db, spaceId, (write) =>
    write
      .select({
        id: recurringSeries.id,
        amountClusterId: recurringSeries.amountClusterId,
        primaryAccountId: recurringSeries.primaryAccountId,
        cadence: recurringSeries.cadence,
        expectedMinor: recurringSeries.expectedMinor,
        expectedTolerancePct: recurringSeries.expectedTolerancePct,
        amountAgnostic: recurringSeries.amountAgnostic,
        day: sql<unknown>`${recurringSeries.dayRule}->'day'`,
        days: sql<unknown>`${recurringSeries.dayRule}->'days'`,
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
}

type Schedule = Awaited<ReturnType<typeof lockedSchedules>>[number];

async function replayedSeries(
  db: Db,
  spaceId: string,
  proposals: readonly Series[],
  schedules: readonly Schedule[],
  cadenceHints: ReadonlyMap<string, NonNullable<HistoryRow["cadenceHint"]>>,
  triggerId: string,
) {
  const byMember = new Map<string, Schedule>();
  for (const schedule of schedules) {
    for (const id of [schedule.amountClusterId, ...schedule.memberIds]) {
      if (!byMember.has(id)) byMember.set(id, schedule);
    }
  }
  const replayed = new Set<Series>();
  const matching = new Map<string, Series>();
  for (const proposal of proposals) {
    const last = proposal.memberIds.at(-1);
    if (!last) continue;
    const stored = byMember.get(last);
    if (
      !stored ||
      stored.amountClusterId !== proposal.memberIds[0] ||
      !proposal.memberIds.every(
        (id, i) => stored.memberIds[i] === id && byMember.get(id) === stored,
      )
    )
      continue;
    if (stored.lastSeen && stored.lastSeen > proposal.lastSeen) {
      replayed.add(proposal);
      continue;
    }
    if (
      stored.memberIds.length === proposal.memberIds.length &&
      stored.status === proposal.status &&
      stored.lastSeen === proposal.lastSeen &&
      stored.nextExpected === proposal.nextExpected &&
      stored.day === proposal.anchor &&
      isDeepStrictEqual(stored.days, proposal.days ?? null) &&
      isDeepStrictEqual(stored.hint, cadenceHints.get(last) ?? null) &&
      stored.primaryAccountId === proposal.primaryAccountId &&
      stored.cadence === proposal.cadence &&
      stored.expectedMinor === minorUnitsFromDriver(proposal.expectedMinor) &&
      stored.expectedTolerancePct === proposal.expectedTolerancePct &&
      stored.amountAgnostic === proposal.amountAgnostic &&
      !proposal.events.some(
        ({ kind, payload }) =>
          (kind === "amount_changed" || kind === "account_changed") &&
          payload.transactionId === triggerId,
      )
    )
      matching.set(stored.id, proposal);
  }
  const transitions = [...matching].flatMap(([id, proposal]) =>
    proposal.events.map(({ kind, at, payload }) => ({
      id,
      kind,
      at,
      subject: "transactionId" in payload ? payload.transactionId : payload.expectedDate,
    })),
  );
  if (transitions.length) {
    const missing = await db.execute(sql`
      select distinct t.id from jsonb_to_recordset(${JSON.stringify(transitions)}::jsonb)
        t(id uuid, kind text, at timestamptz, subject text)
      where not exists (
        select 1 from public.recurring_events e
        where e.space_id = ${spaceId} and e.series_id = t.id and e.kind = t.kind and e.at = t.at
          and coalesce(e.payload->>'transactionId', e.payload->>'expectedDate', '') = t.subject
      )`);
    for (const row of missing) matching.delete(z.guid().parse(row.id));
  }
  for (const proposal of matching.values()) replayed.add(proposal);
  return replayed;
}

export async function detectSeries(
  db: Db,
  spaceId: string,
  asOf: string,
  source: Source = "history",
): Promise<DomainEvent[]> {
  const mode = await recurringDetection(db, spaceId);
  if (!mode || (mode === "off" && source === "history")) return [];
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${spaceId} || ':recurring',0))`,
  );
  const confirmed =
    mode === "off"
      ? await withRecurringWrite(db, spaceId, (write) =>
          write
            .select()
            .from(recurringSeries)
            .where(
              and(eligibleSeries(write, spaceId, "off"), eq(recurringSeries.direction, "outflow")),
            )
            .orderBy(recurringSeries.id)
            .for("update"),
        )
      : undefined;
  if (confirmed?.length === 0) return [];
  const history: (HistoryRow & { transferId: string | null; fromSource: boolean })[] = [];
  const sourceTransfers = new Set<string>();
  const cadenceHints = new Map<string, NonNullable<HistoryRow["cadenceHint"]>>();
  let after: string | undefined;
  for (;;) {
    const page = await recurringHistory(db, spaceId, asOf, after);
    const last = page.at(-1);
    if (!last) break;
    after = last.id;
    const categoryIds = page.flatMap((row) => (row.categoryId ? [row.categoryId] : []));
    const categories =
      mode !== "off" && categoryIds.length ? await categoriesByIds(db, spaceId, categoryIds) : [];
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
  const triggered = history.filter(
    (row) => row.fromSource || (row.transferId && sourceTransfers.has(row.transferId)),
  );
  const [trigger] = triggered;
  if (typeof source === "object" && !trigger) return [];
  if (confirmed)
    return settleConfirmed(db, spaceId, confirmed, source === "daily" ? history : triggered);
  const schedules = await lockedSchedules(db, spaceId);
  const eligible = new Set(
    (
      await db
        .select({ id: recurringSeries.id })
        .from(recurringSeries)
        .where(eligibleSeries(db, spaceId, mode))
    ).map((row) => row.id),
  );
  const byId = new Map(history.map((row) => [row.id, row]));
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
  const proposals = detect({ history, asOf, expectedByLastPayment, decisions });
  const replayed =
    trigger && schedules.length
      ? await replayedSeries(db, spaceId, proposals, schedules, cadenceHints, trigger.id)
      : new Set<Series>();
  const events: DomainEvent[] = [];
  for (const proposal of proposals) {
    if (replayed.has(proposal)) continue;
    const last = proposal.memberIds.at(-1);
    const hint = last ? cadenceHints.get(last) : undefined;
    const result = await saveSeries(db, spaceId, proposal, hint);
    if (!result?.change) continue;
    const { created, previous, saved, transitions } = result.change;
    if (
      source !== "history" &&
      proposal.direction === "outflow" &&
      (previous?.nextExpected || created)
    ) {
      const wasEligible = previous && eligible.has(previous.id);
      const [admitted] =
        !wasEligible && saved.status === "mature" && (mode === "auto" || saved.userConfirmed)
          ? await db
              .select()
              .from(recurringSeries)
              .where(and(eq(recurringSeries.id, saved.id), eligibleSeries(db, spaceId, mode)))
          : [];
      const schedule =
        previous && (wasEligible || admitted)
          ? calendarSeries(previous)
          : admitted && initialSchedule(admitted, byId);
      if (schedule) {
        const settled = await settleSeries(
          db,
          schedule,
          proposal.memberIds,
          byId,
          proposal.matchRule.dayWindow,
        );
        events.push(...settled.events);
      }
    }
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
