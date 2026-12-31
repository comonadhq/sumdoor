import { parseCadenceHint, type SeriesSignal } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  billOccurrences as bills,
  recurringRejections,
  recurringSeries as series,
} from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { calendarDay } from "@sumdoor/ledger/candidates";
import {
  amountMatches,
  type CalendarSeries,
  isOpenBill,
  isSlotOccupied,
  matchesGroup,
  openOccurrences,
  orderedBills,
  projectResolvedBills,
  reopensAsOf,
  reserveMargin,
  scheduleOrder,
  type ScheduleRow,
  slotMargin,
  targetBillOwner,
  targetBillOwners,
  targetKey,
  uniqueSchedules,
} from "@sumdoor/recurring";
import {
  and,
  arrayOverlaps,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";

import { today } from "../../api/today";
import { type DetectionMode, recurringDetection, timeZone } from "../access/read-contracts";
import { getInboxItem, invoiceGroup } from "../inbox/read-contracts";
import {
  canonicalRecurringMembers,
  postedPaymentIdsThrough,
  projectionAccounts,
  projectionPayments,
  projectionRates,
} from "../ledger/read-contracts";

export async function invoiceFiles(db: Db, spaceId: string, inboxItemId: string) {
  const item = await getInboxItem(db, spaceId, inboxItemId);
  if (item?.type !== "invoice") return [];
  const group = z.object({ invoiceNumber: z.string().trim().min(1) }).safeParse(item.extracted);
  if (!group.success) return [item.id];
  return (await invoiceGroup(db, spaceId, group.data.invoiceNumber)).map((row) => row.inboxItemId);
}

export async function recurringMerchantSpaces(db: Db, merchantId: string) {
  const spaces = new Set<string>();
  for (const table of [series, recurringRejections]) {
    const rows = await db
      .selectDistinct({ spaceId: table.spaceId })
      .from(table)
      .where(eq(table.merchantId, merchantId));
    for (const { spaceId } of rows) spaces.add(spaceId);
  }
  return [...spaces];
}

export async function confirmedMemberships(db: Db, spaceId: string, ids: readonly string[]) {
  const result = new Map<string, SeriesSignal>();
  if (!ids.length) return result;
  const wanted = new Set(ids);
  const rows = await db
    .select({
      members: series.memberTransactionIds,
      importance: series.importance,
      flowTypeOverride: series.flowTypeOverride,
    })
    .from(series)
    .where(
      and(
        eq(series.spaceId, spaceId),
        eq(series.userConfirmed, true),
        arrayOverlaps(series.memberTransactionIds, [...wanted]),
      ),
    )
    .orderBy(series.id);
  for (const { members, importance, flowTypeOverride } of rows) {
    for (const id of members) {
      if (wanted.has(id) && !result.has(id))
        result.set(id, { importance, flowTypeOverride, userConfirmed: true });
    }
  }
  return result;
}

export async function confirmedMembership(db: Db, spaceId: string, transactionId: string) {
  return (await confirmedMemberships(db, spaceId, [transactionId])).get(transactionId) ?? null;
}

export const activeSeriesStatus = inArray(series.status, ["early_detection", "mature"]);

export function nonRejectedSeries(db: Db, spaceId: string) {
  return and(
    eq(series.spaceId, spaceId),
    notExists(
      db
        .select({ id: recurringRejections.id })
        .from(recurringRejections)
        .where(
          and(
            eq(recurringRejections.spaceId, spaceId),
            eq(recurringRejections.direction, series.direction),
            eq(recurringRejections.currency, series.currency),
            sql`${recurringRejections.targetAccountId} is not distinct from ${series.targetAccountId}`,
            or(
              sql`${recurringRejections.memberTransactionIds} && ${series.memberTransactionIds}`,
              sql`${recurringRejections.evidenceIds} && ${series.evidenceIds}`,
            ),
          ),
        ),
    ),
  );
}

export function eligibleSeries(db: Db, spaceId: string, mode: DetectionMode) {
  return and(
    nonRejectedSeries(db, spaceId),
    activeSeriesStatus,
    or(
      eq(series.userConfirmed, true),
      mode === "auto"
        ? and(
            eq(series.status, "mature"),
            sql`coalesce(array_length(${series.memberTransactionIds}, 1), 0) >= case when ${series.cadence} = 'annual' then 2 else 3 end`,
          )
        : undefined,
    ),
  );
}

export function targetBillAmount(
  bill: Pick<typeof bills.$inferSelect, "expectedMinor" | "overrideAmountMinor">,
) {
  const amount = bill.expectedMinor ?? bill.overrideAmountMinor;
  return amount === null ? null : BigInt(amount);
}

type TargetBill = Pick<
  typeof bills.$inferSelect,
  | "source"
  | "seriesId"
  | "transactionId"
  | "expectedMinor"
  | "overrideAmountMinor"
  | "currency"
  | "expectedDate"
>;

type TargetSeries = CalendarSeries & Pick<typeof series.$inferSelect, "status">;

async function targetGroups(db: Db, spaceId: string, active: TargetSeries[], targets: string[]) {
  const groups = new Map<string, { eligible: TargetSeries[]; peers: TargetSeries[] }>();
  const ids = new Set(active.map((row) => row.id));
  function add(row: TargetSeries, kind: "eligible" | "peers") {
    if (!row.targetAccountId || row.direction !== "outflow") return;
    const key = targetKey(row.targetAccountId, row.cadence, row.currency);
    const group = groups.get(key) ?? { eligible: [], peers: [] };
    group[kind].push(row);
    groups.set(key, group);
  }
  for (const row of active) add(row, "eligible");
  if (!targets.length) return groups;
  const candidates = await db
    .select()
    .from(series)
    .where(
      and(
        nonRejectedSeries(db, spaceId),
        eq(series.direction, "outflow"),
        or(activeSeriesStatus, inArray(series.status, ["muted", "tombstoned"])),
        inArray(series.targetAccountId, targets),
      ),
    );
  for (const row of candidates) {
    if (!ids.has(row.id)) add(calendarSeries(row), "peers");
  }
  return groups;
}

export function matchesEligibleAmount(eligible: readonly CalendarSeries[], bill: TargetBill) {
  const amountMinor = targetBillAmount(bill);
  return (
    amountMinor !== null && matchesFixedAmount(eligible, { amountMinor, currency: bill.currency })
  );
}

function matchesFixedAmount(
  eligible: readonly CalendarSeries[],
  amount: { amountMinor: bigint; currency: string | null },
) {
  return eligible.some(
    (s) =>
      !s.amountAgnostic &&
      amountMatches(
        {
          expectedMinor: s.expectedMinor,
          currency: s.currency,
          tolerancePct: s.membershipTolerancePct ?? 0,
        },
        amount,
      ),
  );
}

function peerIds(owners: readonly CalendarSeries[]) {
  return owners.map((s) => s.id).sort();
}

function ownedByIneligiblePeer(
  eligible: CalendarSeries[],
  peers: TargetSeries[],
  bill: TargetBill,
): readonly string[] | undefined {
  if (
    bill.seriesId !== null ||
    (bill.source !== "loan_payment" && bill.source !== "card_due") ||
    !peers.length
  )
    return;
  const { transactionId, currency, expectedDate } = bill;
  if (transactionId !== null) {
    if (eligible.some((s) => s.memberTransactionIds?.includes(transactionId))) return;
    const members = peers.filter((s) => s.memberTransactionIds?.includes(transactionId));
    if (members.length) return peerIds(members);
  }
  const competing = matchesEligibleAmount(eligible, bill)
    ? peers.filter((s) => s.status !== "tombstoned" && !s.amountAgnostic)
    : peers;
  if (!competing.length) return;
  const competingIds = new Set(competing.map((s) => s.id));
  const group = [...eligible, ...competing];
  const identity = {
    transactionId,
    amountMinor: targetBillAmount(bill),
    currency,
    dueDate: expectedDate,
  };
  if (group.length >= 2 && !matchesGroup(group, identity)) return;
  const owners = targetBillOwners(group, identity);
  if (owners.length && owners.every((s) => competingIds.has(s.id))) return peerIds(owners);
}

export async function targetBillFilter(
  db: Db,
  spaceId: string,
  targetIds: string[],
  mode: DetectionMode,
) {
  const targets = [...new Set(targetIds)];
  const siblings = targets.length
    ? await db
        .select()
        .from(series)
        .where(
          and(
            eligibleSeries(db, spaceId, mode),
            eq(series.direction, "outflow"),
            inArray(series.targetAccountId, targets),
          ),
        )
    : [];
  const groups = await targetGroups(db, spaceId, siblings.map(calendarSeries), targets);
  return (
    row: Pick<typeof series.$inferSelect, "id" | "targetAccountId" | "cadence" | "currency">,
    bill: TargetBill,
    exactDate: () => boolean,
  ) => {
    if (bill.seriesId !== null) return bill.seriesId === row.id ? "own" : "other";
    if (!row.targetAccountId) return "own";
    const group = groups.get(targetKey(row.targetAccountId, row.cadence, row.currency));
    if (!group) return "own";
    if (ownedByIneligiblePeer(group.eligible, group.peers, bill)?.length) return "peer";
    if (group.eligible.length < 2) return "own";
    const identity = {
      transactionId: bill.transactionId,
      amountMinor: targetBillAmount(bill),
      currency: bill.currency,
      dueDate: bill.expectedDate,
    };
    if (!matchesGroup(group.eligible, identity)) return "other";
    const owner = targetBillOwner(group.eligible, identity);
    return (owner ? owner === row.id : exactDate()) ? "own" : "other";
  };
}

export function seriesBillTarget(
  { targetAccountId, cadence }: Pick<CalendarSeries, "targetAccountId" | "cadence">,
  targetOccupied: boolean,
) {
  return targetAccountId && !targetOccupied
    ? { targetAccountId, cadence }
    : { targetAccountId: null, cadence: null };
}

export function paymentIdentity({
  id,
  targetAccountId,
  cadence,
  currency,
}: Pick<
  typeof series.$inferSelect | typeof series,
  "id" | "targetAccountId" | "cadence" | "currency"
>) {
  return or(
    eq(bills.seriesId, id),
    targetAccountId
      ? and(
          inArray(bills.source, ["loan_payment", "card_due"]),
          eq(bills.targetAccountId, targetAccountId),
          eq(bills.cadence, cadence),
          eq(bills.currency, currency),
        )
      : undefined,
  );
}

const reminderFields = {
  id: series.id,
  targetAccountId: series.targetAccountId,
  cadence: series.cadence,
  matchRule: series.matchRule,
  nextExpected: series.nextExpected,
  importance: series.importance,
  expectedMinor: series.expectedMinor,
  currency: series.currency,
};

interface NextBill {
  targetOccupied: boolean;
  series: Pick<typeof series.$inferSelect, keyof typeof reminderFields>;
  dayWindow: number;
  stored: Map<string, Pick<typeof bills.$inferSelect, "status" | "transactionId">>;
}

export async function nextBills(
  db: Db,
  spaceId: string,
  mode: DetectionMode,
  filter: { dueDate: string } | { seriesIds: string[] },
) {
  const slots = new Map<string, NextBill>();
  if ("seriesIds" in filter && !filter.seriesIds.length) return slots;
  const rows = await db
    .select({
      series: reminderFields,
      occurrence: {
        source: bills.source,
        expectedDate: bills.expectedDate,
        seriesId: bills.seriesId,
        expectedMinor: bills.expectedMinor,
        overrideAmountMinor: bills.overrideAmountMinor,
        currency: bills.currency,
        status: bills.status,
        transactionId: bills.transactionId,
      },
    })
    .from(series)
    .leftJoin(bills, and(eq(bills.spaceId, series.spaceId), paymentIdentity(series)))
    .where(
      and(
        eligibleSeries(db, spaceId, mode),
        eq(series.direction, "outflow"),
        "dueDate" in filter
          ? eq(series.nextExpected, filter.dueDate)
          : inArray(series.id, filter.seriesIds),
      ),
    )
    .orderBy(series.id);
  const ownership = await targetBillFilter(
    db,
    spaceId,
    rows.flatMap(({ series: row, occurrence }) =>
      row.targetAccountId && occurrence?.seriesId === null ? [row.targetAccountId] : [],
    ),
    mode,
  );
  for (const { series: row, occurrence } of rows) {
    if (!row.nextExpected) continue;
    let slot = slots.get(row.id);
    if (!slot) {
      slot = {
        series: row,
        stored: new Map(),
        targetOccupied: false,
        dayWindow: matchRule.parse(row.matchRule).day_window,
      };
      slots.set(row.id, slot);
    }
    if (!occurrence) continue;
    const exact = occurrence.expectedDate === row.nextExpected;
    const owner = ownership(row, occurrence, () => exact);
    if (
      owner === "own" &&
      isSlotOccupied(
        [calendarDay(occurrence.expectedDate)],
        calendarDay(row.nextExpected),
        row.cadence,
        slot.dayWindow,
      )
    )
      slot.stored.set(occurrence.expectedDate, occurrence);
  }
  const targets = [...slots.values()].flatMap(({ series }) =>
    series.targetAccountId ? [series.id] : [],
  );
  if (targets.length) {
    const occupied = await db
      .select({ id: series.id })
      .from(series)
      .innerJoin(
        bills,
        and(
          eq(bills.spaceId, series.spaceId),
          eq(bills.targetAccountId, series.targetAccountId),
          eq(bills.cadence, series.cadence),
          eq(bills.expectedDate, series.nextExpected),
          or(isNull(bills.seriesId), ne(bills.seriesId, series.id)),
        ),
      )
      .where(and(eq(series.spaceId, spaceId), inArray(series.id, targets)));
    for (const { id } of occupied) {
      const slot = slots.get(id);
      if (slot) slot.targetOccupied = true;
    }
  }
  return slots;
}

function outstanding(slot: NextBill | undefined, date: string) {
  if (!slot) return false;
  const { series, stored } = slot;
  if (date === series.nextExpected && stored.size === 0) return true;
  const bill = stored.get(date);
  return bill !== undefined && isOpenBill(bill);
}

export async function expectedBills(
  db: Db,
  spaceId: string,
  filter: { dueDate: string } | { occurrenceId: string },
) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode) return [];
  const due = await db
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, spaceId),
        "dueDate" in filter
          ? eq(bills.expectedDate, filter.dueDate)
          : eq(bills.id, filter.occurrenceId),
        or(
          eq(bills.status, "expected"),
          "dueDate" in filter
            ? and(isNotNull(bills.seriesId), eq(bills.status, "overdue"))
            : undefined,
        ),
        isNull(bills.transactionId),
      ),
    )
    .orderBy(bills.id);
  const slots = await nextBills(db, spaceId, mode, {
    seriesIds: due.flatMap((bill) => (bill.seriesId ? [bill.seriesId] : [])),
  });
  return due
    .filter((bill) => !bill.seriesId || outstanding(slots.get(bill.seriesId), bill.expectedDate))
    .map((bill) => ({ ...bill, status: "expected" as const }));
}

export async function currentOccurrence(db: Db, spaceId: string, occurrenceId: string) {
  const [bill] = await expectedBills(db, spaceId, { occurrenceId });
  return bill ?? null;
}

export async function outstandingEssential(
  db: Db,
  spaceId: string,
  seriesId: string,
  expectedDate: string,
) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode) return false;
  const slots = await nextBills(db, spaceId, mode, { seriesIds: [seriesId] });
  const slot = slots.get(seriesId);
  return slot?.series.importance === "essential" && outstanding(slot, expectedDate);
}

export async function reminderSpaces(db: Db, after?: string) {
  const rows = await db.execute(sql`
    select space_id from (
      select space_id from public.recurring_series
      union select space_id from public.bill_occurrences where status='expected'
    ) as candidates
    ${after ? sql`where space_id > ${after}` : sql``}
    order by space_id limit 500
  `);
  return rows.map((row) => z.guid().parse(row.space_id));
}

const projectionRange = z
  .object({ from: z.iso.date(), to: z.iso.date(), asOf: z.iso.date().optional() })
  .refine(({ from, to }) => from <= to);
const dayOfMonth = z.int().min(1).max(31);
const matchRule = z.object({ day_window: z.int().nonnegative() });
const rule = z.object({
  day: dayOfMonth.optional(),
  days: z
    .tuple([dayOfMonth, dayOfMonth])
    .refine(([first, second]) => first < second)
    .optional(),
  cadence_hint: z.unknown().optional(),
});

export function calendarSeries(row: typeof series.$inferSelect) {
  const { day, days, cadence_hint } = rule.parse(row.dayRule);
  const hint = cadence_hint == null ? null : parseCadenceHint(cadence_hint);
  if (hint && !hint.ok) throw new Error(hint.problem);
  return {
    ...row,
    expectedMinor: BigInt(row.expectedMinor),
    day: day ?? Number(row.nextExpected?.slice(-2) ?? 1),
    dayWindow: matchRule.parse(row.matchRule).day_window,
    days,
    cadenceHint: hint?.value,
  };
}

type Projection = ReturnType<typeof projectResolvedBills>;
const minor = (value: bigint | null) => (value === null ? null : minorUnitsFromDriver(value));
function projectedRow(row: Projection["rows"][number]) {
  return {
    ...row,
    amountMinor: minor(row.amountMinor),
    cashMinor: minor(row.cashMinor),
    committedMinor: minor(row.committedMinor),
    projectedBalanceMinor: minor(row.projectedBalanceMinor),
  };
}
function currencyTotal({ currency, amountMinor }: Projection["income"][number]) {
  return { currency, amountMinor: minorUnitsFromDriver(amountMinor) };
}

function visibleTargetBills(
  groups: Awaited<ReturnType<typeof targetGroups>>,
  peerById: ReadonlyMap<string, CalendarSeries>,
  activeIds: ReadonlySet<string>,
  saved: (typeof bills.$inferSelect)[],
  schedules: readonly ScheduleRow[],
  asOf: string,
  payments: ReadonlyMap<string, { effectiveDate: string | null }>,
) {
  function isOpenAsOf(bill: typeof bills.$inferSelect) {
    const date = bill.transactionId ? payments.get(bill.transactionId)?.effectiveDate : null;
    return isOpenBill(bill) || reopensAsOf(bill, date ?? null, asOf);
  }
  const peerSchedules = schedules.flatMap((schedule, index) => {
    const { targetAccountId, cadence, currency } = schedule;
    const key = targetKey(targetAccountId, cadence, currency);
    const group = groups.get(key);
    if (!group?.peers.length) return [];
    const solo = group.eligible.length === 0;
    const ids =
      solo && group.peers.length === 1
        ? peerIds(group.peers)
        : ownedByIneligiblePeer(group.eligible, group.peers, {
            source: schedule.source,
            seriesId: null,
            transactionId: null,
            expectedDate: schedule.dueDate,
            expectedMinor: minorUnitsFromDriver(schedule.amountMinor),
            overrideAmountMinor: null,
            currency,
          });
    return ids ? [{ index, schedule, key, ids, solo, order: scheduleOrder(schedule) }] : [];
  });
  const peerBills = saved.flatMap((bill) => {
    if (bill.seriesId && activeIds.has(bill.seriesId)) return [];
    const detached =
      bill.seriesId && bill.targetAccountId === null ? peerById.get(bill.seriesId) : undefined;
    const { targetAccountId, cadence, currency } = detached ?? bill;
    if (!targetAccountId || !cadence || !currency) return [];
    const key = targetKey(targetAccountId, cadence, currency);
    const group = groups.get(key);
    if (!group) return [];
    const hasEligible = group.eligible.length > 0;
    const ids = bill.seriesId
      ? [bill.seriesId]
      : !hasEligible && group.peers.length === 1
        ? peerIds(group.peers)
        : ownedByIneligiblePeer(group.eligible, group.peers, bill);
    return ids ? [{ bill, key, ids, peers: group.peers, hasEligible }] : [];
  });
  const pairs = peerBills
    .flatMap(({ bill, key, ids, peers }) =>
      peerSchedules.flatMap(({ index, schedule, key: target, ids: candidates, order }) => {
        if (target !== key) return [];
        const shared = peers.filter(
          (peer) => ids.includes(peer.id) && candidates.includes(peer.id),
        );
        if (!shared.length) return [];
        const dayWindow = Math.max(0, ...shared.map((peer) => peer.dayWindow ?? 0));
        const distance = Math.abs(calendarDay(bill.expectedDate) - calendarDay(schedule.dueDate));
        if (distance > slotMargin(schedule.cadence, dayWindow)) return [];
        return [
          {
            bill,
            index,
            schedule,
            order,
            dayWindow,
            distance,
            amountRank:
              targetBillAmount(bill) === schedule.amountMinor
                ? 0
                : matchesFixedAmount(shared, schedule)
                  ? 1
                  : 2,
            peerRank: ids.length === 1 && candidates.length === 1 ? 0 : 1,
          },
        ];
      }),
    )
    .sort(
      (a, b) =>
        a.amountRank - b.amountRank ||
        a.distance - b.distance ||
        a.peerRank - b.peerRank ||
        a.bill.expectedDate.localeCompare(b.bill.expectedDate) ||
        a.bill.id.localeCompare(b.bill.id) ||
        a.schedule.dueDate.localeCompare(b.schedule.dueDate) ||
        a.order.localeCompare(b.order),
    );
  const peerOwners = new Map<string, string>();
  const peerScheduleOwners = new Map<number, string>();
  const peerDayWindows = new Map<string, number>();
  for (const { bill, index, dayWindow } of pairs) {
    if (peerOwners.has(bill.id) || peerScheduleOwners.has(index)) continue;
    const token = "pair:" + bill.id;
    peerOwners.set(bill.id, token);
    peerScheduleOwners.set(index, token);
    peerDayWindows.set(token, dayWindow);
  }
  const detachedDates = new Set(
    saved.flatMap((bill) =>
      bill.seriesId && !bill.targetAccountId && activeIds.has(bill.seriesId)
        ? [JSON.stringify([bill.seriesId, bill.currency, bill.expectedDate])]
        : [],
    ),
  );
  const hidden = new Set<string>();
  for (const { bill, hasEligible, key, peers, ids } of peerBills) {
    if (peerOwners.has(bill.id)) continue;
    const storedTogether =
      peers.some((peer) => peer.status === "tombstoned" && ids.includes(peer.id)) &&
      groups
        .get(key)
        ?.eligible.some((active) =>
          detachedDates.has(JSON.stringify([active.id, bill.currency, bill.expectedDate])),
        );
    if (bill.seriesId || (hasEligible && !storedTogether && !isOpenAsOf(bill))) hidden.add(bill.id);
    else if (hasEligible) peerOwners.set(bill.id, "bill:" + bill.id);
  }
  for (const { index, ids, order, solo } of peerSchedules) {
    if (!solo && !peerScheduleOwners.has(index))
      peerScheduleOwners.set(index, "peer:" + ids.join(",") + ":" + order);
  }
  const stored = saved.filter((bill) => !hidden.has(bill.id));
  return { stored, peerOwners, peerScheduleOwners, peerDayWindows };
}

export async function recurringProjection(
  db: Db,
  spaceId: string,
  range: z.input<typeof projectionRange>,
  schedule: readonly ScheduleRow[] = [],
) {
  const { from, to, asOf = today(await timeZone(db, spaceId)) } = projectionRange.parse(range);
  const mode = await recurringDetection(db, spaceId);
  const ownedSchedules = mode
    ? uniqueSchedules({ spaceId, schedules: schedule }).map((row) => row.schedule)
    : [];
  const inRangeSchedules = ownedSchedules.filter((s) => s.dueDate <= to);
  const eligible = mode
    ? await db
        .select()
        .from(series)
        .where(eligibleSeries(db, spaceId, mode))
        .orderBy(series.id)
    : [];
  const active = eligible.map(calendarSeries);
  const earliest = [
    from,
    asOf,
    ...active.flatMap((s) => (s.nextExpected ? [s.nextExpected] : [])),
    ...inRangeSchedules.map((s) => s.dueDate),
  ].reduce((a, b) => (a < b ? a : b));
  const targetsFor = (rows: readonly ScheduleRow[]) => [
    ...new Set([...active, ...rows].flatMap((s) => (s.targetAccountId ? [s.targetAccountId] : []))),
  ];
  const allTargetIds = targetsFor(ownedSchedules);
  const groups = await targetGroups(db, spaceId, active, allTargetIds);
  const peerById = new Map<string, CalendarSeries>();
  for (const { peers } of groups.values()) {
    for (const peer of peers) peerById.set(peer.id, peer);
  }
  let scheduleLookahead = 0;
  let slotLookahead = 0;
  for (const row of [...active, ...peerById.values(), ...ownedSchedules]) {
    const dayWindow = "dayWindow" in row ? (row.dayWindow ?? 0) : 0;
    const slot = slotMargin(row.cadence, dayWindow);
    const through = reserveMargin(row.cadence, dayWindow) + slot;
    scheduleLookahead = Math.max(scheduleLookahead, through);
    slotLookahead = Math.max(slotLookahead, through + slot);
  }
  const end = Temporal.PlainDate.from(to);
  const scheduleLookaheadTo = end.add({ days: scheduleLookahead }).toString();
  const slotLookaheadTo = end.add({ days: slotLookahead }).toString();
  const schedules = ownedSchedules.filter((s) => s.dueDate <= scheduleLookaheadTo);
  const targetIds = targetsFor(schedules);
  const activeIds = new Set(active.map((s) => s.id));
  const seriesIds = schedules.length ? [...activeIds, ...peerById.keys()] : [...activeIds];
  const saved = mode
    ? await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.spaceId, spaceId),
            or(
              lte(bills.expectedDate, to),
              and(
                lte(bills.expectedDate, slotLookaheadTo),
                or(isNotNull(bills.seriesId), isNotNull(bills.targetAccountId)),
              ),
            ),
            or(
              inArray(bills.seriesId, seriesIds),
              inArray(bills.targetAccountId, targetIds),
              and(
                isNull(bills.seriesId),
                or(
                  sql`${bills.expectedDate} >= ${earliest}`,
                  inArray(bills.status, ["expected", "overdue", "missed"]),
                  and(
                    isNotNull(bills.transactionId),
                    inArray(bills.status, ["paid", "paid_different", "late"]),
                    notInArray(bills.transactionId, postedPaymentIdsThrough(db, spaceId, asOf)),
                  ),
                ),
              ),
            ),
          ),
        )
        .orderBy(bills.expectedDate, bills.id)
    : [];
  const linked = await projectionPayments(
    db,
    spaceId,
    saved.flatMap((b) => (b.transactionId ? [b.transactionId] : [])),
  );
  const byId = new Map(linked.map((payment) => [payment.id, payment]));
  const { stored, peerOwners, peerScheduleOwners, peerDayWindows } = visibleTargetBills(
    groups,
    peerById,
    activeIds,
    saved,
    schedules,
    asOf,
    byId,
  );
  const inRange = stored.filter((b) => b.expectedDate <= to);
  const occurrences = stored.map((b) => {
    const payment = b.expectedDate <= to && b.transactionId ? byId.get(b.transactionId) : undefined;
    return {
      ...b,
      paymentDate: payment?.effectiveDate ?? null,
      ...(payment?.effectiveDate &&
        payment.effectiveDate > asOf && { paymentAccountId: payment.accountId }),
      expectedMinor: b.expectedMinor === null ? null : BigInt(b.expectedMinor),
      overrideAmountMinor: b.overrideAmountMinor === null ? null : BigInt(b.overrideAmountMinor),
    };
  });
  const targets = new Set(
    schedules.map((s) => targetKey(s.targetAccountId, s.cadence, s.currency)),
  );
  const open = openOccurrences(inRange.filter((bill) => !peerOwners.has(bill.id)));
  const matching = active.filter(
    (s) =>
      s.direction === "outflow" &&
      ((s.targetAccountId && targets.has(targetKey(s.targetAccountId, s.cadence, s.currency))) ||
        open(s).length > 0),
  );
  const memberIds = [...new Set(matching.flatMap((s) => s.memberTransactionIds))];
  const members = await canonicalRecurringMembers(db, spaceId, memberIds);
  const canonicalIds = [...new Set(Array.from(members.values(), (member) => member.id))];
  const links = canonicalIds.length
    ? await db
        .select({ transactionId: bills.transactionId })
        .from(bills)
        .where(and(eq(bills.spaceId, spaceId), inArray(bills.transactionId, canonicalIds)))
    : [];
  const alreadyLinked = new Set(links.map((row) => row.transactionId));
  function paymentsFor(ids: readonly string[]) {
    const seen = new Set<string>();
    return ids.flatMap((id) => {
      const member = members.get(id);
      if (
        !member ||
        seen.has(member.id) ||
        alreadyLinked.has(member.id) ||
        member.effectiveDate > asOf ||
        member.amountMinor === null ||
        member.amountMinor >= 0n
      )
        return [];
      seen.add(member.id);
      return [{ ...member, amountMinor: member.amountMinor }];
    });
  }
  const memberPayments = matching.map((s) => ({
    seriesId: s.id,
    targetAccountId: s.targetAccountId,
    cadence: s.cadence,
    dayWindow: s.dayWindow,
    tolerancePct: s.expectedTolerancePct,
    payments: paymentsFor(s.memberTransactionIds),
  }));
  const resolved = mode
    ? orderedBills({
        memberPayments,
        spaceId,
        asOf,
        to,
        series: active,
        occurrences,
        schedules,
        peerOwners,
        peerScheduleOwners,
        peerDayWindows,
      })
    : [];
  const activeBills = resolved.filter(
    (b) => b.dueDate >= from || (isOpenBill(b) && (b.direction === "outflow" || b.dueDate >= asOf)),
  );
  const payers = new Set([
    ...active.map((s) => s.primaryAccountId),
    ...activeBills.flatMap((b) => (b.payingAccountId ? [b.payingAccountId] : [])),
  ]);
  const accounts = mode ? await projectionAccounts(db, spaceId, asOf, payers) : [];
  const currencies = new Set(
    [...active, ...activeBills].flatMap((row) => (row.currency ? [row.currency] : [])),
  );
  const rates = mode ? await projectionRates(db, spaceId, asOf, currencies) : [];
  const missingRates = new Set(rates.filter((r) => !r.rate).map((r) => r.currency));
  const projection = projectResolvedBills(
    { asOf, from, accounts, missingRates, unavailable: !mode },
    resolved,
  );
  return {
    asOf,
    from,
    to,
    rates,
    accounts: accounts
      .filter((a) => payers.has(a.accountId))
      .map((a) => ({ ...a, balanceMinor: minor(a.balanceMinor) })),
    coverage: projection.coverage,
    rows: projection.rows.map(projectedRow),
    overdue: projection.overdue.map(projectedRow),
    committed: projection.committed.map(currencyTotal),
    income: projection.income.map(currencyTotal),
  };
}
