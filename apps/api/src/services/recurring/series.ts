import type { CadenceHint } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  recurringEvents,
  recurringRejections as refusals,
  recurringSeries as series,
} from "@sumdoor/db/schema";
import { minorUnitsFromDriver as minor } from "@sumdoor/db/types";
import { calendarDay } from "@sumdoor/ledger/candidates";
import {
  type HistoryRow,
  isSlotOccupied,
  nextAfterMembers,
  nextDueDate,
  type Series,
  type SeriesEvent,
  stepSeriesDate,
} from "@sumdoor/recurring";
import { and, arrayOverlaps, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { today } from "../../api/today";
import { recurringDetection, timeZone } from "../access/read-contracts";
import {
  canonicalRecurringMembers,
  recurringEvidenceIds,
  type RecurringMember,
} from "../ledger/read-contracts";
import { followsDirection, reconcileSeriesPayments } from "./payments";
import {
  activeSeriesStatus,
  calendarSeries,
  eligibleSeries,
  nonRejectedSeries,
} from "./read-contracts";
import { withRecurringWrite } from "./write";

function evidence(spaceId: string, proposal: Series) {
  const { matchRule: rule, memberIds, direction, currency, identity } = proposal;
  if (spaceId !== proposal.spaceId || !memberIds.length) throw new Error("Invalid series evidence");
  const matchRule = {
    name_key: rule.nameKey,
    target_account_id: rule.targetAccountId,
    amount_min_minor: minor(rule.amountMinMinor),
    amount_max_minor: minor(rule.amountMaxMinor),
    day_window: rule.dayWindow,
    account_id: rule.accountId,
  };
  return {
    spaceId,
    direction,
    currency,
    matchRule,
    merchantId: identity.kind === "merchant" ? identity.merchantId : null,
    evidenceIds: [...new Set(memberIds)],
  };
}

export function members(
  ids: readonly string[],
  canonical: ReadonlyMap<string, RecurringMember & Pick<HistoryRow, "amountMinor">>,
  direction: Series["direction"],
) {
  const active = new Map<string, string>();
  for (const id of ids) {
    const member = canonical.get(id);
    if (member && member.amountMinor !== null && followsDirection(direction, member.amountMinor))
      active.set(member.id, member.effectiveDate);
  }
  const dates = [...active.values()].sort();
  return { memberTransactionIds: [...active.keys()], dates, lastSeen: dates.at(-1) ?? null };
}

export async function dismissSeries(db: Db, spaceId: string, proposal: Series) {
  const row = evidence(spaceId, proposal);
  await withRecurringWrite(db, spaceId, async (write) => {
    const current = await canonicalRecurringMembers(write, spaceId, row.evidenceIds);
    const { memberTransactionIds } = members(row.evidenceIds, current, row.direction);
    await write
      .insert(refusals)
      .values({ ...row, memberTransactionIds })
      .onConflictDoUpdate({
        target: [
          refusals.spaceId,
          refusals.direction,
          refusals.currency,
          refusals.merchantId,
          refusals.rejectionKey,
        ],
        set: {
          evidenceIds: sql`array(
            select distinct id from unnest(${refusals.evidenceIds} || excluded.evidence_ids) as evidence(id)
            order by id
          )`,
          memberTransactionIds: sql`array(
            select distinct id from unnest(${refusals.memberTransactionIds} || excluded.member_transaction_ids) as members(id)
            order by id
          )`,
        },
      });
  });
}

function sameRule({ merchantId, matchRule }: ReturnType<typeof evidence>) {
  const rule = sql`${JSON.stringify(matchRule)}::jsonb`;
  if (matchRule.target_account_id) return sql`${refusals.rejectionKey} = (${rule} - 'account_id')`;
  const fallback = merchantId && matchRule.name_key === "merchant:" + merchantId;
  const renamedProposal = fallback
    ? and(
        sql`${refusals.matchRule}->>'name_key' like 'merchant:%'`,
        sql`(${refusals.matchRule} - 'name_key') = (${rule} - 'name_key')`,
      )
    : undefined;
  return and(
    merchantId ? eq(refusals.merchantId, merchantId) : isNull(refusals.merchantId),
    or(eq(refusals.rejectionKey, matchRule), renamedProposal),
  );
}

async function isDismissed(
  db: Db,
  row: ReturnType<typeof evidence>,
  memberIds: string[],
  previous: Pick<typeof series.$inferSelect, "memberTransactionIds" | "evidenceIds"> | undefined,
) {
  const { spaceId, currency, direction, matchRule, evidenceIds } = row;
  const target = matchRule.target_account_id;
  const sameTarget = target
    ? eq(refusals.targetAccountId, target)
    : isNull(refusals.targetAccountId);
  const overlap = arrayOverlaps(
    refusals.memberTransactionIds,
    previous ? [...previous.memberTransactionIds, ...memberIds] : memberIds,
  );
  const evidenceOverlap = arrayOverlaps(
    refusals.evidenceIds,
    previous ? [...previous.evidenceIds, ...evidenceIds] : evidenceIds,
  );
  const [found] = await db
    .select({ id: refusals.id })
    .from(refusals)
    .where(
      and(
        eq(refusals.spaceId, spaceId),
        eq(refusals.currency, currency),
        eq(refusals.direction, direction),
        sameTarget,
        or(overlap, evidenceOverlap, previous ? undefined : sameRule(row)),
      ),
    )
    .limit(1);
  return !!found;
}

function eventPayload(event: SeriesEvent) {
  if (event.kind !== "amount_changed") return event.payload;
  return { ...event.payload, from: minor(event.payload.from), to: minor(event.payload.to) };
}

export async function recordSeries(db: Db, spaceId: string, proposal: Series) {
  return (await saveSeries(db, spaceId, proposal))?.id ?? null;
}

export async function saveSeries(db: Db, spaceId: string, proposal: Series, hint?: CadenceHint) {
  const row = evidence(spaceId, proposal);
  return withRecurringWrite(db, spaceId, async (write) => {
    const canonical = await canonicalRecurringMembers(write, spaceId, row.evidenceIds);
    for (const [original, member] of canonical) {
      if (member.id !== original) return null;
    }
    const { memberTransactionIds, lastSeen } = members(row.evidenceIds, canonical, row.direction);
    const [first] = row.evidenceIds;
    if (!first || lastSeen === null || memberTransactionIds.length < 2) return null;
    const [previous] = await write
      .select()
      .from(series)
      .where(
        and(
          eq(series.spaceId, spaceId),
          or(
            eq(series.amountClusterId, first),
            arrayOverlaps(series.memberTransactionIds, memberTransactionIds),
          ),
        ),
      )
      .orderBy(series.id)
      .limit(1)
      .for("update");
    if (await isDismissed(write, row, memberTransactionIds, previous)) return null;
    if (canonical.size !== row.evidenceIds.length)
      return previous ? { id: previous.id, change: null } : null;
    const dayRule = {
      day: proposal.anchor,
      days: proposal.days,
      ...(hint && { cadence_hint: hint }),
    };
    const evidenceIds = previous
      ? [
          ...new Set([
            ...previous.evidenceIds,
            ...row.evidenceIds.filter((id) => !previous.memberTransactionIds.includes(id)),
          ]),
        ]
      : row.evidenceIds;
    const timeline = {
      evidenceIds,
      memberTransactionIds,
      primaryAccountId: proposal.primaryAccountId,
      cadence: proposal.cadence,
      lastSeen,
      nextExpected: proposal.nextExpected,
      expectedMinor: minor(proposal.expectedMinor),
      expectedTolerancePct: proposal.expectedTolerancePct,
      amountAgnostic: proposal.amountAgnostic,
      status: proposal.status,
    };
    const amountClusterId = previous?.amountClusterId ?? first;
    const [saved] = await write
      .insert(series)
      .values({
        ...row,
        ...timeline,
        amountClusterId,
        nameKey: proposal.identity.kind === "name" ? proposal.identity.nameKey : null,
        dayRule,
        membershipTolerancePct: proposal.membershipTolerancePct,
      })
      .onConflictDoUpdate({
        target: [series.spaceId, series.amountClusterId],
        setWhere: sql`${series.lastSeen} is null or excluded.last_seen > ${series.lastSeen}
          or (excluded.last_seen = ${series.lastSeen}
            and cardinality(excluded.member_transaction_ids) >= cardinality(${series.memberTransactionIds})
            and (not (excluded.member_transaction_ids <@ ${series.memberTransactionIds})
              or case ${series.status}
                when 'tombstoned' then excluded.status in ('tombstoned', 'muted')
                when 'mature' then excluded.status <> 'early_detection'
                else true
              end))`,
        set: {
          ...timeline,
          matchRule: sql`${series.matchRule} || (excluded.match_rule - 'name_key' - 'target_account_id')`,
          dayRule: sql`(${series.dayRule} - 'cadence_hint' - 'days') || excluded.day_rule`,
          status: sql`case when ${series.status} = 'muted' then 'muted' else excluded.status end`,
        },
      })
      .returning({
        id: series.id,
        importance: series.importance,
        status: series.status,
        userConfirmed: series.userConfirmed,
      });
    if (!saved) {
      if (previous) return { id: previous.id, change: null };
      const [current] = await write
        .select({ id: series.id })
        .from(series)
        .where(and(eq(series.spaceId, spaceId), eq(series.amountClusterId, amountClusterId)));
      if (!current) throw new Error("Missing Recurring series");
      return { id: current.id, change: null };
    }
    const events =
      saved.status === "muted"
        ? proposal.events.filter(
            ({ kind }) => kind !== "missed" && kind !== "tombstoned" && kind !== "resumed",
          )
        : proposal.events;
    const transitions = events.length
      ? await write
          .insert(recurringEvents)
          .values(
            events.map((event) => ({
              spaceId,
              seriesId: saved.id,
              kind: event.kind,
              at: event.at,
              payload: eventPayload(event),
            })),
          )
          .onConflictDoNothing()
          .returning({ kind: recurringEvents.kind, payload: recurringEvents.payload })
      : [];
    return { id: saved.id, change: { created: !previous, previous, saved, transitions } };
  });
}

export async function recheckHistory(
  db: Db,
  spaceId: string,
  transactionId?: string,
  undo?: { loserId: string; canonicalId: string },
  amountChanged = false,
) {
  const affected = transactionId
    ? await recurringEvidenceIds(db, spaceId, transactionId)
    : undefined;
  if (affected?.length === 0) return;
  const rows = await db
    .select()
    .from(series)
    .where(
      and(eq(series.spaceId, spaceId), affected && arrayOverlaps(series.evidenceIds, affected)),
    )
    .orderBy(series.id)
    .for("update");
  const ids = rows.flatMap((row) => [...row.evidenceIds, ...row.memberTransactionIds]);
  if (undo) ids.push(undo.loserId);
  const canonical = await canonicalRecurringMembers(db, spaceId, ids);
  const mode = rows.length ? await recurringDetection(db, spaceId) : null;
  const eligible = new Set(
    mode
      ? (
          await db
            .select({ id: series.id })
            .from(series)
            .where(and(eligibleSeries(db, spaceId, mode), eq(series.direction, "outflow")))
        ).map((row) => row.id)
      : [],
  );
  const histories = rows.map((previous) => {
    const current = members(previous.evidenceIds, canonical, previous.direction);
    const changed =
      current.lastSeen !== previous.lastSeen ||
      !sameIds(previous.memberTransactionIds, current.memberTransactionIds);
    return { previous, ...current, changed, eligible: eligible.has(previous.id) };
  });
  const asOf = today(await timeZone(db, spaceId));
  const targets = rows.flatMap((row) => (row.targetAccountId ? [row.targetAccountId] : []));
  const peers = targets.length
    ? await db
        .select({ id: series.id, active: activeSeriesStatus })
        .from(series)
        .where(
          and(
            nonRejectedSeries(db, spaceId),
            eq(series.direction, "outflow"),
            inArray(series.targetAccountId, targets),
          ),
        )
    : [];
  const nonRejected = new Set(peers.map((row) => row.id));
  const active = new Set(peers.filter((row) => row.active === true).map((row) => row.id));
  const targetSeries =
    affected && targets.length
      ? await db
          .select()
          .from(series)
          .where(and(eq(series.spaceId, spaceId), inArray(series.targetAccountId, targets)))
      : rows;
  const { decisions, lastDue, lastDueChanged } = await reconcileSeriesPayments(
    db,
    spaceId,
    asOf,
    histories,
    targetSeries,
    { eligible, active, nonRejected },
    canonical,
    affected,
    undo,
    transactionId ? { transactionId, amountChanged } : undefined,
  );
  const memberDates = new Map(Array.from(canonical.values(), (row) => [row.id, row.effectiveDate]));
  for (const { previous, memberTransactionIds, dates, lastSeen, changed } of histories) {
    if (!changed) continue;
    let nextExpected = previous.nextExpected;
    const onLastDay = (ids: readonly string[]) =>
      ids
        .filter((id) => (canonical.get(id)?.effectiveDate ?? memberDates.get(id)) === lastSeen)
        .sort();
    if (
      lastSeen &&
      (lastSeen !== previous.lastSeen ||
        lastDueChanged.has(previous.id) ||
        !sameIds(onLastDay(previous.memberTransactionIds), onLastDay(memberTransactionIds)))
    ) {
      const due = lastDue.get(previous.id);
      const rule = calendarSeries(previous);
      nextExpected =
        due === undefined && dates.length > 0
          ? nextAfterMembers(rule, dates)
          : nextDueDate(rule, due ?? lastSeen);
      const stored = decisions.get(previous.id);
      const closedDates = [...(stored ?? [])].flatMap(([date, state]) =>
        state === "closed" ? [date] : [],
      );
      const closed = closedDates.map(calendarDay);
      while (
        nextExpected &&
        stored?.get(nextExpected) !== "open" &&
        isSlotOccupied(closed, calendarDay(nextExpected), rule.cadence, rule.dayWindow)
      )
        nextExpected = stepSeriesDate(rule, nextExpected, closedDates);
      for (const [date, state] of stored ?? []) {
        if (date > lastSeen && state === "open" && (!nextExpected || date < nextExpected))
          nextExpected = date;
      }
    }
    await db
      .update(series)
      .set({ memberTransactionIds, lastSeen, nextExpected })
      .where(and(eq(series.spaceId, spaceId), eq(series.id, previous.id)));
  }
  const rejected = await db
    .select()
    .from(refusals)
    .where(
      and(eq(refusals.spaceId, spaceId), affected && arrayOverlaps(refusals.evidenceIds, affected)),
    )
    .orderBy(refusals.id)
    .for("update");
  const survivors = await canonicalRecurringMembers(
    db,
    spaceId,
    rejected.flatMap((row) => row.evidenceIds),
  );
  for (const row of rejected) {
    const { memberTransactionIds } = members(row.evidenceIds, survivors, row.direction);
    if (sameIds(row.memberTransactionIds, memberTransactionIds)) continue;
    await db
      .update(refusals)
      .set({ memberTransactionIds })
      .where(and(eq(refusals.spaceId, spaceId), eq(refusals.id, row.id)));
  }
}

function sameIds(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, i) => right[i] === id);
}
