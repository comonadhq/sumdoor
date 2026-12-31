import type { SeriesSignal } from "@sumdoor/categories";
import { calendarDay } from "@sumdoor/ledger/candidates";

import {
  isScheduledDate,
  isSlotOccupied,
  matchDates,
  matchesGroup,
  matchesSeriesAmount,
  nearestSlot,
  type Payment,
  paymentStatus,
  reserveMargin,
  slotMargin,
  stepSeriesDate,
  targetBillOwner,
  targetBillOwners,
} from "./payments";
import type { Cadence, HistoryRow, Series } from "./types";

type Importance = SeriesSignal["importance"];
type BillStatus =
  "expected" | "overdue" | "missed" | "skipped" | "paid" | "paid_different" | "late";

export interface CalendarSeries extends Pick<
  Series,
  | "spaceId"
  | "primaryAccountId"
  | "cadence"
  | "days"
  | "currency"
  | "expectedMinor"
  | "direction"
  | "nextExpected"
> {
  id: string;
  name?: string;
  importance: Importance;
  targetAccountId: string | null;
  day: number;
  dayWindow?: number;
  membershipTolerancePct?: number;
  amountAgnostic?: boolean;
  memberTransactionIds?: readonly string[];
  cadenceHint?: HistoryRow["cadenceHint"];
}

export interface ScheduleRow {
  name?: string;
  spaceId: string;
  source: "card_due" | "loan_payment";
  targetAccountId: string;
  cadence: Cadence;
  dueDate: string;
  payingAccountId: string;
  amountMinor: bigint;
  currency: string;
  importance: Exclude<Importance, "income">;
}

export interface Occurrence {
  spaceId: string;
  id: string;
  source: "series" | "invoice" | "manual" | ScheduleRow["source"];
  seriesId: string | null;
  inboxItemId: string | null;
  targetAccountId: string | null;
  cadence: Cadence | null;
  expectedDate: string;
  expectedMinor: bigint | null;
  overrideAmountMinor: bigint | null;
  currency: string | null;
  status: BillStatus;
  transactionId: string | null;
  paymentDate: string | null;
  paymentAccountId?: string;
}

interface Bill {
  source: Occurrence["source"];
  name?: string;
  dueDate: string;
  occurrenceId: string | null;
  seriesId: string | null;
  inboxItemId: string | null;
  payingAccountId: string | null;
  targetAccountId: string | null;
  cadence: Cadence | null;
  importance: Importance;
  direction: Series["direction"];
  currency: string | null;
  amountMinor: bigint | null;
  status: BillStatus;
  transactionId: string | null;
}

type Account = {
  accountId: string;
  historyCompleteFrom: string | null;
  currency: string;
} & (
  { cashCoverage: true; balanceMinor: bigint | null } | { cashCoverage: false; balanceMinor: null }
);

export interface ProjectionInput {
  spaceId: string;
  from: string;
  to: string;
  asOf: string;
  series: readonly CalendarSeries[];
  occurrences: readonly Occurrence[];
  peerOwners?: ReadonlyMap<string, string>;
  peerDayWindows?: ReadonlyMap<string, number>;
  peerScheduleOwners?: ReadonlyMap<number, string>;
  peerOwnedOccurrenceIds?: ReadonlySet<string>;
  schedules?: readonly ScheduleRow[];
  memberPayments?: readonly {
    seriesId: string;
    targetAccountId: string | null;
    cadence: Cadence;
    dayWindow: number;
    tolerancePct: number;
    payments: readonly Payment[];
  }[];
  accounts: readonly Account[];
  missingRates?: ReadonlySet<string>;
  unavailable?: boolean;
}

export function isOpenBill({ status, transactionId }: Pick<Bill, "status" | "transactionId">) {
  return (
    transactionId === null && (status === "expected" || status === "overdue" || status === "missed")
  );
}

export function reopensAsOf(
  { status, transactionId }: Pick<Bill, "status" | "transactionId">,
  paymentDate: string | null,
  asOf: string,
) {
  return (
    transactionId !== null &&
    (status === "paid" || status === "paid_different" || status === "late") &&
    (paymentDate === null || paymentDate > asOf)
  );
}

type SeriesOccurrence = Pick<
  Bill,
  "seriesId" | "targetAccountId" | "cadence" | "currency" | "status" | "transactionId"
>;

export function openOccurrences<T extends SeriesOccurrence>(rows: readonly T[]) {
  return occurrencesBySeries(rows.filter(isOpenBill));
}

function occurrencesBySeries<T extends SeriesOccurrence>(rows: readonly T[]) {
  const bySeries = new Map<string, T[]>();
  const byTarget = new Map<string, T[]>();
  function add(index: Map<string, T[]>, id: string, row: T) {
    const group = index.get(id);
    if (group) group.push(row);
    else index.set(id, [row]);
  }
  for (const row of rows) {
    if (row.seriesId) add(bySeries, row.seriesId, row);
    if (row.targetAccountId && row.cadence && row.currency)
      add(byTarget, targetKey(row.targetAccountId, row.cadence, row.currency), row);
  }
  return (series: Pick<CalendarSeries, "id" | "targetAccountId" | "cadence" | "currency">) => {
    const own = (bySeries.get(series.id) ?? []).filter((row) => row.currency === series.currency);
    if (!series.targetAccountId) return own;
    const target =
      byTarget.get(targetKey(series.targetAccountId, series.cadence, series.currency)) ?? [];
    return [...own, ...target.filter((row) => row.seriesId === null)];
  };
}

function key(
  bill: Pick<Bill, "targetAccountId" | "cadence" | "seriesId" | "dueDate" | "currency"> & {
    occurrenceId?: string | null;
  },
) {
  const { targetAccountId, cadence, seriesId, occurrenceId, dueDate, currency } = bill;
  return JSON.stringify([
    dueDate,
    ...(targetAccountId
      ? ["target", targetAccountId, cadence, currency ?? ""]
      : seriesId
        ? ["series", seriesId]
        : ["occurrence", occurrenceId]),
  ]);
}

export function targetKey(targetAccountId: string, cadence: Cadence, currency: string) {
  return JSON.stringify([targetAccountId, cadence, currency]);
}

export function uniqueSchedules({
  spaceId,
  schedules = [],
  peerScheduleOwners,
}: Pick<ProjectionInput, "spaceId" | "schedules" | "peerScheduleOwners">) {
  const unique = new Map<
    string,
    { schedule: ScheduleRow; order: string; peerId: string | undefined }
  >();
  for (const [index, schedule] of schedules.entries()) {
    if (schedule.spaceId !== spaceId) continue;
    const { targetAccountId, cadence, dueDate } = schedule;
    const order = scheduleOrder(schedule);
    const key = JSON.stringify([targetAccountId, cadence, dueDate, order]);
    const peerId = peerScheduleOwners?.get(index);
    const previous = unique.get(key);
    if (
      !previous ||
      (peerId !== undefined &&
        (previous.peerId === undefined || peerId.localeCompare(previous.peerId) < 0))
    )
      unique.set(key, { schedule, order, peerId });
  }
  return [...unique.values()];
}

const blank = {
  occurrenceId: null,
  seriesId: null,
  inboxItemId: null,
  transactionId: null,
  status: "expected",
  direction: "outflow",
} as const;

export function orderedBills(
  input: Pick<
    ProjectionInput,
    | "spaceId"
    | "to"
    | "asOf"
    | "series"
    | "occurrences"
    | "schedules"
    | "memberPayments"
    | "peerOwners"
    | "peerDayWindows"
    | "peerScheduleOwners"
    | "peerOwnedOccurrenceIds"
  >,
) {
  const { spaceId, to } = input;
  const distinct = uniqueSchedules(input);
  const endDay = calendarDay(to);
  const bills = new Map<string, Bill>();
  const seriesInSpace = input.series
    .filter((s) => s.spaceId === spaceId)
    .sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(seriesInSpace.map((s) => [s.id, s]));
  const memberPayments = [...(input.memberPayments ?? [])].sort((a, b) =>
    a.seriesId.localeCompare(b.seriesId),
  );
  function directSeries(row: Occurrence) {
    const series = row.seriesId ? byId.get(row.seriesId) : undefined;
    return series?.currency === row.currency ? series : undefined;
  }
  const byTarget = new Map<string, CalendarSeries[]>();
  function singleSeries(target: string) {
    const group = byTarget.get(target);
    return group && group.length > 1 ? null : group?.[0];
  }
  function siblings(series: CalendarSeries) {
    return series.targetAccountId
      ? (byTarget.get(targetKey(series.targetAccountId, series.cadence, series.currency)) ?? [])
      : [];
  }
  const reserveDayWindowByTarget = new Map<string, number>();
  function includeWindow(target: string, days: number) {
    reserveDayWindowByTarget.set(target, Math.max(reserveDayWindowByTarget.get(target) ?? 0, days));
  }
  for (const series of byId.values()) {
    if (series.targetAccountId === null) continue;
    const target = targetKey(series.targetAccountId, series.cadence, series.currency);
    const group = byTarget.get(target);
    if (group) group.push(series);
    else byTarget.set(target, [series]);
    includeWindow(target, series.dayWindow ?? 0);
  }
  for (const member of memberPayments) {
    const series = byId.get(member.seriesId);
    if (!series || member.targetAccountId === null) continue;
    includeWindow(
      targetKey(member.targetAccountId, member.cadence, series.currency),
      member.dayWindow,
    );
  }
  const candidates = new Map<string, Bill>();
  const expectedByBill = new WeakMap<Bill, bigint | null>();
  const reserved = new Set<Bill>();
  const slots = new Map<string, Set<string>>();
  const slotsBySeries = new Map<string, Set<string>>();
  const ownSlotsBySeries = new Map<string, Set<string>>();
  const unownedTargetSlots = new Map<string, Set<string>>();
  const singleUseSlots = new Map<string, bigint | null>();
  const sharedScheduleDates = new Map<string, Set<string>>();
  function addDate(index: Map<string, Set<string>>, id: string, date: string) {
    const dates = index.get(id);
    if (dates) dates.add(date);
    else index.set(id, new Set([date]));
  }
  const occurrences = input.occurrences
    .filter((row) => row.spaceId === spaceId)
    .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate) || a.id.localeCompare(b.id));
  const peerSlotsByPeer = new Map<string, Set<string>>();
  const peerBills = new Set<Bill>();
  function isPeer(id: string) {
    return input.peerOwners?.has(id) || input.peerOwnedOccurrenceIds?.has(id);
  }
  const eligibleOccurrences = occurrences.filter((row) => {
    const peerId = input.peerOwners?.get(row.id);
    if (peerId) addDate(peerSlotsByPeer, peerId, row.expectedDate);
    return !isPeer(row.id);
  });
  const targetOnlyAmounts = new Map<string, bigint | null>();
  for (const row of eligibleOccurrences) {
    if (row.seriesId !== null || !row.targetAccountId || !row.cadence || !row.currency) continue;
    const target = targetKey(row.targetAccountId, row.cadence, row.currency);
    targetOnlyAmounts.set(`${target}\0${row.expectedDate}`, storedAmount(row).amountMinor);
  }
  const seriesScopedDates = new Set<string>();
  for (const row of eligibleOccurrences) {
    const direct = directSeries(row);
    if (!direct || direct.targetAccountId === null) continue;
    const target = targetKey(direct.targetAccountId, direct.cadence, direct.currency);
    if (row.targetAccountId === null || targetOnlyAmounts.has(`${target}\0${row.expectedDate}`))
      seriesScopedDates.add(`${direct.id}\0${row.expectedDate}`);
  }
  function isSeriesScoped(seriesId: string, date: string) {
    return seriesScopedDates.has(`${seriesId}\0${date}`);
  }
  const stored = occurrencesBySeries(eligibleOccurrences);
  function storedAmount(row: Occurrence) {
    return { amountMinor: row.expectedMinor ?? row.overrideAmountMinor, currency: row.currency };
  }
  function storedOwners(group: CalendarSeries[], row: Occurrence) {
    const bill = {
      transactionId: row.seriesId === null ? row.transactionId : null,
      ...storedAmount(row),
      dueDate: row.expectedDate,
    };
    if (group.length >= 2 && !matchesGroup(group, bill)) return [];
    return targetBillOwners(group, bill);
  }
  if (distinct.length) {
    for (const row of eligibleOccurrences) {
      const direct = directSeries(row);
      const target = row.targetAccountId ?? direct?.targetAccountId;
      const cadence = row.cadence ?? direct?.cadence;
      if (!target || !cadence || !row.currency) continue;
      const key = targetKey(target, cadence, row.currency);
      const group = byTarget.get(key) ?? [];
      if (row.seriesId && !direct && group.length > 0) continue;
      addDate(slots, key, row.expectedDate);
      const amount = storedAmount(row);
      const owners = direct ? [direct] : storedOwners(group, row);
      if (owners.length === 1 && owners[0]) {
        addDate(ownSlotsBySeries, owners[0].id, row.expectedDate);
      } else {
        if (!owners.length) addDate(unownedTargetSlots, key, row.expectedDate);
        singleUseSlots.set(`${key}\0${row.expectedDate}`, amount.amountMinor);
      }
      for (const owner of owners) addDate(slotsBySeries, owner.id, row.expectedDate);
    }
  }
  for (const series of byId.values()) {
    const {
      id,
      primaryAccountId,
      cadence,
      targetAccountId,
      importance,
      direction,
      currency,
      expectedMinor,
    } = series;
    const group = siblings(series);
    const storedDates = new Set(
      stored(series).flatMap((row) => {
        if (row.seriesId === id || group.length < 2) return [row.expectedDate];
        const owners = storedOwners(group, row);
        return owners.length === 1 && owners[0]?.id === id ? [row.expectedDate] : [];
      }),
    );
    const storedDays = [...storedDates].map(calendarDay);
    const { nextExpected, dayWindow = 0 } = series;
    const scheduleTarget = distinct.length ? targetAccountId : null;
    const reserveThrough = endDay + reserveMargin(cadence, dayWindow);
    let through = reserveThrough;
    if (scheduleTarget !== null) {
      const targetWindow =
        reserveDayWindowByTarget.get(targetKey(scheduleTarget, cadence, currency)) ?? dayWindow;
      through = Math.max(
        reserveThrough,
        endDay + reserveMargin(cadence, targetWindow) + 2 * slotMargin(cadence, targetWindow),
      );
    }
    for (
      let dueDate = nextExpected;
      dueDate;
      dueDate = stepSeriesDate(series, dueDate, storedDates)
    ) {
      const dueDay = calendarDay(dueDate);
      if (dueDay > through) break;
      if (!storedDates.has(dueDate) && isSlotOccupied(storedDays, dueDay, cadence, dayWindow))
        continue;
      if (scheduleTarget) {
        addDate(slots, targetKey(scheduleTarget, cadence, currency), dueDate);
        addDate(slotsBySeries, id, dueDate);
        addDate(ownSlotsBySeries, id, dueDate);
      }
      if (dueDay > reserveThrough) continue;
      const bill = {
        ...blank,
        ...(series.name !== undefined && { name: series.name }),
        source: "series" as const,
        seriesId: id,
        payingAccountId: primaryAccountId,
        cadence,
        targetAccountId,
        importance,
        direction,
        currency,
        amountMinor: expectedMinor,
        dueDate,
      };
      const idKey =
        group.length > 1 || isSeriesScoped(id, dueDate)
          ? JSON.stringify([dueDate, "series", id])
          : key(bill);
      if (candidates.has(idKey)) continue;
      expectedByBill.set(bill, expectedMinor);
      candidates.set(idKey, bill);
      reserved.add(bill);
      if (dueDate <= to) bills.set(idKey, bill);
    }
  }
  const consumedSingleUseSlots = new Map<string, string>();
  function sharedSlots(target: string, owners: readonly CalendarSeries[]) {
    const [first, ...others] = owners;
    if (!first) return unownedTargetSlots.get(target);
    const dates = slotsBySeries.get(first.id);
    if (!dates || !others.length) return dates;
    return new Set(
      [...dates].filter((date) => others.every((s) => slotsBySeries.get(s.id)?.has(date))),
    );
  }
  function matchesScopedSeries(
    series: CalendarSeries,
    schedule: Omit<ScheduleRow, "spaceId">,
    slot: string,
  ) {
    if (!targetOnlyAmounts.has(slot)) return true;
    if (series.amountAgnostic)
      return (
        schedule.amountMinor !== targetOnlyAmounts.get(slot) ||
        schedule.payingAccountId === series.primaryAccountId
      );
    return matchesSeriesAmount(series, schedule);
  }
  function exactAmount(owner: CalendarSeries, amount: bigint) {
    return !owner.amountAgnostic && owner.expectedMinor === amount;
  }
  const claimedSeriesSlots = new Set<string>();
  function canClaim(owner: CalendarSeries, date: string, scheduledDay: number) {
    return (
      ownSlotsBySeries.get(owner.id)?.has(date) &&
      !claimedSeriesSlots.has(`${owner.id}\0${date}`) &&
      Math.abs(calendarDay(date) - scheduledDay) <= slotMargin(owner.cadence, owner.dayWindow ?? 0)
    );
  }
  function unclaimedDates(owners: readonly CalendarSeries[], scheduledDay: number) {
    const dates = new Set<string>();
    for (const owner of owners) {
      for (const date of ownSlotsBySeries.get(owner.id) ?? []) {
        if (canClaim(owner, date, scheduledDay)) dates.add(date);
      }
    }
    return dates;
  }
  function matchingPayerSlot(
    owners: readonly CalendarSeries[],
    schedule: Omit<ScheduleRow, "spaceId">,
    dayWindow: number,
  ) {
    if (owners.length < 2) return;
    const { payingAccountId, amountMinor, dueDate, cadence } = schedule;
    const payers = owners.filter((owner) => owner.primaryAccountId === payingAccountId);
    if (!payers.length) return;
    const scheduledDay = calendarDay(dueDate);
    const exact = payers.filter((owner) => exactAmount(owner, amountMinor));
    if (exact.length) {
      const dates = unclaimedDates(exact, scheduledDay);
      const date = nearestSlot(dates, dueDate, cadence, dayWindow);
      if (dates.has(date)) return { date, rank: 0 };
    }
    const dates = unclaimedDates(payers, scheduledDay);
    const date = nearestSlot(dates, dueDate, cadence, dayWindow);
    return dates.has(date) ? { date, rank: 1 } : undefined;
  }
  const schedules = distinct
    .flatMap(({ schedule: row, peerId, order }) => {
      const { spaceId: _spaceId, ...schedule } = row;
      const target = targetKey(schedule.targetAccountId, schedule.cadence, schedule.currency);
      const series = peerId ? undefined : singleSeries(target);
      const group = byTarget.get(target) ?? [];
      const scheduledDay = calendarDay(schedule.dueDate);
      const identity = {
        transactionId: null,
        amountMinor: schedule.amountMinor,
        currency: schedule.currency,
        dueDate: schedule.dueDate,
      };
      const nearest =
        series === null && matchesGroup(group, identity) ? targetBillOwners(group, identity) : [];
      const owners = [...nearest];
      if (nearest.length === 1 && nearest[0]?.primaryAccountId !== schedule.payingAccountId) {
        for (const sibling of group) {
          if (
            sibling.primaryAccountId !== schedule.payingAccountId ||
            !matchesGroup([sibling], identity)
          )
            continue;
          if (unclaimedDates([sibling], scheduledDay).size) owners.push(sibling);
        }
      }
      const ownerSeries = series ?? (owners.length === 1 ? owners[0] : undefined);
      const ownerId = series === null ? ownerSeries?.id : undefined;
      const dayWindow = peerId
        ? (input.peerDayWindows?.get(peerId) ?? 0)
        : (ownerSeries?.dayWindow ?? Math.max(0, ...owners.map((owner) => owner.dayWindow ?? 0)));
      const reserveWindow =
        peerId || ownerSeries ? dayWindow : (reserveDayWindowByTarget.get(target) ?? 0);
      const reserve = reserveMargin(schedule.cadence, reserveWindow);
      if (scheduledDay > endDay + reserve + slotMargin(schedule.cadence, dayWindow)) return [];
      const payerSlot = matchingPayerSlot(owners, schedule, dayWindow);
      const rawDates = peerId
        ? peerSlotsByPeer.get(peerId)
        : series === null
          ? sharedSlots(target, owners)
          : slots.get(target);
      const closest =
        payerSlot?.date ??
        (rawDates
          ? nearestSlot(rawDates, schedule.dueDate, schedule.cadence, dayWindow)
          : schedule.dueDate);
      const bestDist =
        payerSlot || rawDates?.has(closest)
          ? Math.abs(calendarDay(closest) - scheduledDay)
          : Infinity;
      const slot = `${target}\0${closest}`;
      const storedMinor = peerId ? undefined : singleUseSlots.get(slot);
      const amountRank =
        storedMinor === schedule.amountMinor
          ? 0
          : storedMinor != null &&
              owners.some(
                (owner) =>
                  !owner.amountAgnostic &&
                  matchesSeriesAmount(owner, {
                    amountMinor: storedMinor,
                    currency: schedule.currency,
                  }),
              )
            ? 1
            : 2;
      const payerRank =
        payerSlot?.rank ??
        (ownerSeries &&
        schedule.payingAccountId === ownerSeries.primaryAccountId &&
        (series
          ? isSeriesScoped(series.id, closest) && matchesScopedSeries(series, schedule, slot)
          : ownSlotsBySeries.get(ownerSeries.id)?.has(closest))
          ? exactAmount(ownerSeries, schedule.amountMinor)
            ? 0
            : 1
          : 2);
      return [
        {
          schedule,
          scheduledDay,
          target,
          peerId,
          series,
          owners,
          ownerId,
          dayWindow,
          reserve,
          rawDates,
          closest,
          bestDist,
          amountRank,
          payerRank,
          order,
        },
      ];
    })
    .sort(
      (a, b) =>
        a.payerRank - b.payerRank ||
        a.amountRank - b.amountRank ||
        a.bestDist - b.bestDist ||
        a.schedule.dueDate.localeCompare(b.schedule.dueDate) ||
        a.target.localeCompare(b.target) ||
        a.order.localeCompare(b.order),
    );
  for (const {
    schedule,
    scheduledDay,
    target,
    peerId,
    series,
    owners,
    ownerId: uniqueOwner,
    dayWindow,
    reserve,
    rawDates,
    closest,
    order,
  } of schedules) {
    const claim = uniqueOwner ?? order;
    const multipleOwners = series === null && owners.length > 1;
    function available(date: string) {
      if (series && ownSlotsBySeries.get(series.id)?.has(date)) return true;
      if (uniqueOwner && ownSlotsBySeries.get(uniqueOwner)?.has(date))
        return !claimedSeriesSlots.has(`${uniqueOwner}\0${date}`);
      const slot = `${target}\0${date}`;
      if (multipleOwners) {
        if (owners.some((owner) => canClaim(owner, date, scheduledDay))) return true;
        if (!singleUseSlots.has(slot)) return false;
      }
      if (series === null && singleUseSlots.has(slot)) {
        const unowned = unownedTargetSlots.get(target)?.has(date) ?? false;
        if (unowned !== (owners.length === 0)) return false;
      }
      const taken = consumedSingleUseSlots.get(slot);
      return taken === undefined || taken === claim;
    }
    let dueDate = closest;
    if (!peerId && !available(closest)) {
      const payer = matchingPayerSlot(owners, schedule, dayWindow);
      if (payer) dueDate = payer.date;
      else {
        const dates = new Set(rawDates);
        if (multipleOwners) {
          for (const date of unclaimedDates(owners, scheduledDay)) dates.add(date);
        }
        dueDate = nearestSlot(
          [...dates].filter(available),
          schedule.dueDate,
          schedule.cadence,
          dayWindow,
        );
      }
    }
    if (calendarDay(dueDate) > endDay + reserve) continue;
    const slot = `${target}\0${dueDate}`;
    const scoped = series && isSeriesScoped(series.id, dueDate);
    let ownerId: string | undefined;
    if (
      uniqueOwner &&
      !claimedSeriesSlots.has(`${uniqueOwner}\0${dueDate}`) &&
      (ownSlotsBySeries.get(uniqueOwner)?.has(dueDate) ||
        candidates.has(JSON.stringify([dueDate, "series", uniqueOwner])) ||
        !singleUseSlots.has(slot) ||
        !rawDates?.has(dueDate))
    )
      ownerId = uniqueOwner;
    if (scoped && matchesScopedSeries(series, schedule, slot)) {
      if (!claimedSeriesSlots.has(`${series.id}\0${dueDate}`)) ownerId = series.id;
      else if (!targetOnlyAmounts.has(slot)) continue;
    }
    if (multipleOwners) {
      const exact = (owner: CalendarSeries) => exactAmount(owner, schedule.amountMinor);
      const payer = (owner: CalendarSeries) => owner.primaryAccountId === schedule.payingAccountId;
      ownerId = [...owners]
        .sort(
          (a, b) =>
            Number(exact(b)) - Number(exact(a)) ||
            Number(payer(b)) - Number(payer(a)) ||
            a.id.localeCompare(b.id),
        )
        .find((owner) => canClaim(owner, dueDate, scheduledDay))?.id;
    }
    const singleUse = !ownerId && !peerId && singleUseSlots.has(slot);
    const matched = singleUse && rawDates?.has(dueDate) && available(dueDate);
    if (matched) consumedSingleUseSlots.set(slot, claim);
    if (ownerId) claimedSeriesSlots.add(`${ownerId}\0${dueDate}`);
    const id = peerId
      ? JSON.stringify([dueDate, "peer", peerId])
      : ownerId
        ? JSON.stringify([dueDate, "series", ownerId])
        : !matched && (singleUse || owners.length > 0)
          ? JSON.stringify([dueDate, "schedule", target, order])
          : key({ ...schedule, dueDate, seriesId: null });
    const previous = bills.get(id) ?? candidates.get(id);
    const bill: Bill = {
      ...blank,
      ...schedule,
      dueDate,
      ...(series &&
        (!scoped || ownerId === series.id) && {
          seriesId: series.id,
          payingAccountId: series.primaryAccountId,
          importance: series.importance,
          direction: series.direction,
          ...(series.name !== undefined && { name: series.name }),
        }),
    };
    if (peerId) peerBills.add(bill);
    expectedByBill.set(bill, schedule.amountMinor);
    const selected =
      previous && (previous.source === "series" || scheduleOrder(previous) <= scheduleOrder(bill))
        ? previous
        : bill;
    for (const owner of owners) addDate(sharedScheduleDates, owner.id, dueDate);
    if (dueDate <= to) {
      bills.set(id, selected);
      if (selected.source !== "series") reserved.delete(selected);
    } else reserved.add(selected);
    candidates.set(id, selected);
  }
  for (const row of occurrences) {
    const peerId = input.peerOwners?.get(row.id);
    const peer = isPeer(row.id);
    const direct = peer ? undefined : directSeries(row);
    const identity = {
      occurrenceId: row.id,
      seriesId: row.seriesId,
      dueDate: row.expectedDate,
      currency: row.currency,
      targetAccountId: row.targetAccountId ?? direct?.targetAccountId ?? null,
      cadence: row.cadence ?? direct?.cadence ?? null,
    };
    const { targetAccountId, cadence, currency } = identity;
    const group =
      targetAccountId && cadence && currency
        ? byTarget.get(targetKey(targetAccountId, cadence, currency))
        : undefined;
    let owner = direct && isSeriesScoped(direct.id, row.expectedDate) ? direct : undefined;
    if (!peer && group && group.length > 1) {
      const owners = direct ? [direct] : storedOwners(group, row);
      const only = owners.length === 1 ? owners[0] : undefined;
      if (only && (direct || !isSeriesScoped(only.id, row.expectedDate))) owner = only;
    }
    const id = peerId
      ? JSON.stringify([row.expectedDate, "peer", peerId])
      : peer
        ? JSON.stringify([row.expectedDate, "occurrence", row.id])
        : owner
          ? JSON.stringify([row.expectedDate, "series", owner.id])
          : key(identity);
    const existing = direct ? undefined : (bills.get(id) ?? candidates.get(id));
    const previous = existing?.currency === row.currency ? existing : undefined;
    if (
      row.seriesId &&
      !direct &&
      (!previous || previous.source === "series" || (group && group.length > 0 && !peer))
    )
      continue;
    let series = direct;
    if (!peer && !row.seriesId && !previous && row.targetAccountId && row.cadence && row.currency) {
      const candidate = singleSeries(targetKey(row.targetAccountId, row.cadence, row.currency));
      if (candidate && !isSeriesScoped(candidate.id, row.expectedDate)) series = candidate;
    }
    const name = series?.name ?? previous?.name;
    const reopen = reopensAsOf(row, row.paymentDate, input.asOf);
    const bill: Bill = {
      ...identity,
      targetAccountId: targetAccountId ?? previous?.targetAccountId ?? null,
      cadence: cadence ?? previous?.cadence ?? null,
      ...(name !== undefined && { name }),
      source: previous?.source ?? row.source,
      seriesId: previous ? previous.seriesId : row.seriesId,
      inboxItemId: row.inboxItemId,
      transactionId: reopen ? null : row.transactionId,
      status: reopen ? "expected" : row.status,
      payingAccountId:
        (reopen ? row.paymentAccountId : undefined) ??
        series?.primaryAccountId ??
        previous?.payingAccountId ??
        row.paymentAccountId ??
        null,
      importance: series?.importance ?? previous?.importance ?? "other",
      direction: series?.direction ?? previous?.direction ?? "outflow",
      amountMinor: row.overrideAmountMinor ?? row.expectedMinor,
    };
    if (peer) peerBills.add(bill);
    expectedByBill.set(bill, row.expectedMinor ?? row.overrideAmountMinor);
    candidates.set(id, bill);
    if (row.expectedDate <= to) bills.set(id, bill);
    if (reopen || row.expectedDate > to) reserved.add(bill);
  }
  const linked = new Set(occurrences.map((row) => row.transactionId));
  const bySeries = occurrencesBySeries([...candidates.values()]);
  for (const { seriesId, dayWindow, tolerancePct, payments } of memberPayments) {
    const series = byId.get(seriesId);
    if (!series || series.direction !== "outflow") continue;
    const group = siblings(series);
    const byDate = new Map<string, Bill>();
    for (const bill of bySeries(series)) {
      if (peerBills.has(bill)) continue;
      if (!bill.seriesId && isSeriesScoped(seriesId, bill.dueDate)) continue;
      if (!bill.seriesId && group.length > 1) {
        const identity = {
          transactionId: bill.transactionId,
          amountMinor: expectedByBill.get(bill) ?? bill.amountMinor,
          currency: bill.currency,
          dueDate: bill.dueDate,
        };
        if (!matchesGroup(group, identity)) continue;
        const owner = targetBillOwner(group, identity);
        if (owner ? owner !== seriesId : !isScheduledDate(series, bill.dueDate)) continue;
      }
      byDate.set(bill.dueDate, bill);
    }
    const dates = new Set(byDate.keys());
    for (const date of sharedScheduleDates.get(seriesId) ?? []) dates.add(date);
    for (const { payment, dueDate } of matchDates(
      [...dates].sort(),
      payments.filter((p) => p.effectiveDate <= input.asOf && !linked.has(p.id)),
      dayWindow,
      "candidate",
    )) {
      const bill = byDate.get(dueDate);
      if (!bill || !isOpenBill(bill) || reserved.has(bill) || linked.has(payment.id)) continue;
      bill.seriesId = seriesId;
      bill.transactionId = payment.id;
      bill.status = paymentStatus(
        { expectedMinor: bill.amountMinor, currency: bill.currency, dueDate, tolerancePct },
        payment,
      );
      linked.add(payment.id);
    }
  }
  return [...bills.entries()]
    .sort(
      ([idA, a], [idB, b]) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.direction.localeCompare(b.direction) ||
        idA.localeCompare(idB),
    )
    .map(([, bill]) => bill);
}

export function scheduleOrder(bill: Bill | Omit<ScheduleRow, "spaceId">) {
  return JSON.stringify([
    bill.source,
    bill.payingAccountId,
    bill.currency,
    String(bill.amountMinor),
    bill.importance,
    bill.name,
  ]);
}

type Gap =
  | "no_balance"
  | "history_shallow"
  | "unknown_amount"
  | "missing_rate"
  | "no_payer"
  | "currency_mismatch"
  | "no_space";
type CoverageState = "ready" | "empty" | "partial" | "not_available";

function totals(values: Map<string, bigint>) {
  return [...values]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amountMinor]) => ({ currency, amountMinor }));
}

function movement(bill: Bill) {
  const { direction, amountMinor } = bill;
  if (amountMinor === null) return null;
  return direction === "outflow" ? -amountMinor : amountMinor;
}

export function projectBills(input: ProjectionInput) {
  return projectResolvedBills(input, orderedBills(input));
}

export function projectResolvedBills(
  input: Pick<ProjectionInput, "asOf" | "from" | "accounts" | "missingRates" | "unavailable">,
  resolved: readonly Bill[],
) {
  const { asOf, from } = input;
  const accounts = new Map(input.accounts.map((a) => [a.accountId, { ...a }]));
  const committed = new Map<string, bigint>();
  const income = new Map<string, bigint>();
  const reasons = new Set<Gap>();
  const checking = input.accounts.filter((a) => a.cashCoverage);
  if (input.unavailable) reasons.add("no_space");
  else if (
    !accounts.size ||
    (checking.length ? checking : input.accounts).some(
      (a) => !a.historyCompleteFrom || calendarDay(asOf) - calendarDay(a.historyCompleteFrom) < 60,
    )
  )
    reasons.add("history_shallow");
  const projected = resolved.map((bill) => {
    const { payingAccountId, currency, amountMinor, dueDate, direction, importance } = bill;
    const status =
      bill.status === "expected" && dueDate < asOf ? ("overdue" as const) : bill.status;
    const outstanding = isOpenBill(bill) && (direction === "outflow" || dueDate >= asOf);
    const cashMinor = outstanding ? movement(bill) : null;
    const committedMinor =
      cashMinor !== null && direction === "outflow" && importance !== "transfer"
        ? amountMinor
        : null;
    const account = payingAccountId ? accounts.get(payingAccountId) : undefined;
    const sameCurrency = account && account.currency === currency;
    if (outstanding) {
      if (amountMinor === null || currency === null) reasons.add("unknown_amount");
      if (currency && input.missingRates?.has(currency)) reasons.add("missing_rate");
      if (cashMinor !== null && !account) reasons.add(payingAccountId ? "no_balance" : "no_payer");
      if (account && currency !== null && !sameCurrency) reasons.add("currency_mismatch");
      if (account?.cashCoverage && account.balanceMinor === null) reasons.add("no_balance");
    }
    if (
      dueDate >= from ||
      (direction === "outflow" && dueDate < asOf && (status === "overdue" || status === "missed"))
    ) {
      if (currency && committedMinor !== null)
        committed.set(currency, (committed.get(currency) ?? 0n) + committedMinor);
      if (currency && cashMinor !== null && direction === "inflow" && importance !== "transfer")
        income.set(currency, (income.get(currency) ?? 0n) + cashMinor);
    }
    if (sameCurrency && account.balanceMinor !== null && cashMinor !== null)
      account.balanceMinor += cashMinor;
    const projectedBalanceMinor = sameCurrency ? account.balanceMinor : null;
    const mayNotBeCovered =
      projectedBalanceMinor === null || amountMinor === null
        ? null
        : cashMinor !== null && direction === "outflow" && projectedBalanceMinor < 0n;
    return { ...bill, status, cashMinor, committedMinor, projectedBalanceMinor, mayNotBeCovered };
  });
  const rows = projected.filter((r) => r.dueDate >= from);
  const overdue = projected.filter(
    (r) =>
      r.dueDate < from &&
      r.dueDate < asOf &&
      (r.status === "overdue" || r.status === "missed") &&
      r.direction === "outflow",
  );
  const state: CoverageState = input.unavailable
    ? "not_available"
    : reasons.size
      ? "partial"
      : rows.length || overdue.length
        ? "ready"
        : "empty";
  return {
    rows,
    overdue,
    committed: totals(committed),
    income: totals(income),
    coverage: { state, reasons: [...reasons].sort() },
  };
}
