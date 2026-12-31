import type { SeriesSignal } from "@sumdoor/categories";
import { calendarDay } from "@sumdoor/ledger/candidates";

import { previousDueDate } from "./cadence";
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
  uniquePayments,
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

type SingleUseSlot = {
  kind: "singleUse";
  date: string;
  day: number;
  storedMinor: bigint | null;
  owners: readonly CalendarSeries[];
  exactDateOnly: boolean;
};

type OwnedSlot = {
  date: string;
  day: number;
  owner: CalendarSeries;
  margin: number;
} & (
  { kind: "series" } | { kind: "historical"; paymentDays: readonly number[]; dayWindow: number }
);

type ScheduleSlot = SingleUseSlot | OwnedSlot;

function compareMinor(a: bigint | null, b: bigint | null) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

function compareSchedules(a: ScheduleRow | Bill, b: ScheduleRow | Bill) {
  return (
    compareMinor(a.amountMinor, b.amountMinor) || scheduleOrder(a).localeCompare(scheduleOrder(b))
  );
}

function compareOwnedSlots(a: OwnedSlot, b: OwnedSlot) {
  return (
    a.day - b.day ||
    a.margin - b.margin ||
    compareMinor(a.owner.expectedMinor, b.owner.expectedMinor) ||
    a.owner.primaryAccountId.localeCompare(b.owner.primaryAccountId) ||
    a.owner.id.localeCompare(b.owner.id)
  );
}

type Cost = readonly [
  payerTier: bigint,
  amountRank: bigint,
  distance: bigint,
  slotKind: bigint,
  missingPayment: bigint,
  minPaymentGap: bigint,
  sharedPayer: bigint,
  amountGap: bigint,
];

const zeroCost: Cost = [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];

function addCost(a: Cost, b: Cost): Cost {
  return [
    a[0] + b[0],
    a[1] + b[1],
    a[2] + b[2],
    a[3] + b[3],
    a[4] + b[4],
    a[5] + b[5],
    a[6] + b[6],
    a[7] + b[7],
  ];
}

function negateCost(cost: Cost): Cost {
  return [-cost[0], -cost[1], -cost[2], -cost[3], -cost[4], -cost[5], -cost[6], -cost[7]];
}

function compareCost(a: Cost, b: Cost) {
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7] as const) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

type ScheduleEdge = { schedule: ScheduleRow; slot: ScheduleSlot; cost: Cost };

function matchSchedules(edges: ReadonlyMap<ScheduleRow, ScheduleEdge[]>) {
  const matches = minimumCostMatching(edges);
  const historical = new Map<ScheduleRow, ScheduleEdge[]>();
  for (const [schedule, choices] of edges) {
    if (matches.get(schedule)?.kind !== "historical") continue;
    const alternatives: ScheduleEdge[] = [];
    for (const { slot, cost } of choices) {
      if (slot.kind !== "historical") continue;
      const [payer, amount, distance, kind, missing, gap, shared, amountGap] = cost;
      alternatives.push({
        schedule,
        slot,
        cost: [payer, amount, missing, distance, kind, gap, shared, amountGap],
      });
    }
    historical.set(schedule, alternatives);
  }
  const occupied = new Set(matches.values());
  const nearer = new Map<ScheduleRow, ScheduleEdge[]>();
  for (const [schedule, slot] of minimumCostMatching(historical)) {
    matches.set(schedule, slot);
    const choices = edges.get(schedule) ?? [];
    const assigned = choices.find((edge) => edge.slot === slot);
    if (!assigned) continue;
    const open = choices.filter(
      (edge) =>
        edge.slot.kind !== "historical" &&
        !occupied.has(edge.slot) &&
        compareCost(edge.cost, assigned.cost) < 0,
    );
    if (open.length) nearer.set(schedule, [assigned, ...open]);
  }
  for (const [schedule, slot] of minimumCostMatching(nearer)) matches.set(schedule, slot);
  return matches;
}

function minimumCostMatching(edges: ReadonlyMap<ScheduleRow, ScheduleEdge[]>) {
  const assigned = new Map<ScheduleRow, ScheduleSlot>();
  const occupied = new Map<ScheduleSlot, ScheduleEdge>();
  type Step = { edge: ScheduleEdge; distance: Cost };
  while (assigned.size < edges.size) {
    const reached = new Map<ScheduleSlot, Step>();
    const queue = [...edges.keys()]
      .filter((s) => !assigned.has(s))
      .map((schedule) => ({ schedule, distance: zeroCost }));
    let best: Step | undefined;
    for (const { schedule, distance } of queue) {
      for (const edge of edges.get(schedule) ?? []) {
        const { slot, cost } = edge;
        const next = addCost(distance, cost);
        const previous = reached.get(slot);
        if (previous && compareCost(previous.distance, next) <= 0) continue;
        const step = { edge, distance: next };
        reached.set(slot, step);
        const reverse = occupied.get(slot);
        if (reverse)
          queue.push({
            schedule: reverse.schedule,
            distance: addCost(next, negateCost(reverse.cost)),
          });
        else if (!best || compareCost(next, best.distance) < 0) best = step;
      }
    }
    if (!best) break;
    while (best) {
      const { edge } = best;
      const old = assigned.get(edge.schedule);
      assigned.set(edge.schedule, edge.slot);
      occupied.set(edge.slot, edge);
      best = old && reached.get(old);
    }
  }
  return assigned;
}

function exactAmount(owner: CalendarSeries, amount: bigint) {
  return !owner.amountAgnostic && owner.expectedMinor === amount;
}

function paymentGapScore(day: number, scheduledDay: number) {
  return 2 * Math.abs(day - scheduledDay) + (day > scheduledDay ? 1 : 0);
}

export function paymentRank(
  bill: Parameters<typeof paymentStatus>[0],
  payment: Payment,
  series: CalendarSeries,
  payingAccountId?: string | null,
) {
  const amount = payment.amountMinor < 0n ? -payment.amountMinor : payment.amountMinor;
  const gap = amount - (bill.expectedMinor ?? amount);
  return {
    score: paymentGapScore(calendarDay(payment.effectiveDate), calendarDay(bill.dueDate)),
    status: paymentStatus(bill, payment),
    payerMatched: series.primaryAccountId === payingAccountId,
    amountGap: gap < 0n ? -gap : gap,
    dueDate: bill.dueDate,
    expectedMinor: bill.expectedMinor,
    series,
  } as const;
}

export function comparePaymentRanks(
  a: ReturnType<typeof paymentRank>,
  b: ReturnType<typeof paymentRank>,
) {
  return (
    a.score - b.score ||
    Number(b.status === "paid") - Number(a.status === "paid") ||
    Number(b.payerMatched) - Number(a.payerMatched) ||
    compareMinor(a.amountGap, b.amountGap) ||
    a.dueDate.localeCompare(b.dueDate) ||
    compareMinor(a.expectedMinor, b.expectedMinor) ||
    compareMinor(a.series.expectedMinor, b.series.expectedMinor) ||
    a.series.day - b.series.day ||
    (a.series.nextExpected ?? "").localeCompare(b.series.nextExpected ?? "") ||
    a.series.importance.localeCompare(b.series.importance) ||
    (a.series.name ?? "").localeCompare(b.series.name ?? "")
  );
}

function scheduleCost(
  schedule: ScheduleRow,
  scheduledDay: number,
  matchingOwners: readonly CalendarSeries[],
  margin: number,
  slot: ScheduleSlot,
): Cost | undefined {
  const distance = Math.abs(slot.day - scheduledDay);
  let payerMatched: boolean;
  let amountRank: bigint;
  if (slot.kind !== "singleUse") {
    const { owner } = slot;
    if (distance > slot.margin || !matchingOwners.includes(owner)) return;
    payerMatched = owner.primaryAccountId === schedule.payingAccountId;
    amountRank = exactAmount(owner, schedule.amountMinor) ? 0n : owner.amountAgnostic ? 2n : 1n;
  } else {
    if (slot.exactDateOnly && distance !== 0) return;
    if (distance > margin || (slot.owners.length === 0) !== (matchingOwners.length === 0)) return;
    if (slot.owners.length && !slot.owners.some((owner) => matchingOwners.includes(owner))) return;
    const { storedMinor } = slot;
    payerMatched = slot.owners.some((owner) => owner.primaryAccountId === schedule.payingAccountId);
    amountRank =
      storedMinor === schedule.amountMinor
        ? 0n
        : storedMinor !== null &&
            matchingOwners.some(
              (owner) =>
                !owner.amountAgnostic &&
                matchesSeriesAmount(owner, {
                  amountMinor: storedMinor,
                  currency: schedule.currency,
                }),
            )
          ? 1n
          : 2n;
  }
  let minPaymentGap: number | undefined;
  if (slot.kind === "historical") {
    for (const day of slot.paymentDays) {
      if (Math.abs(day - scheduledDay) > slot.dayWindow) continue;
      const score = paymentGapScore(day, scheduledDay);
      if (minPaymentGap === undefined || score < minPaymentGap) minPaymentGap = score;
    }
  }
  const missingPayment = slot.kind === "historical" && minPaymentGap === undefined ? 1n : 0n;
  const expected = slot.kind === "singleUse" ? slot.storedMinor : slot.owner.expectedMinor;
  const difference = expected === null ? 0n : expected - schedule.amountMinor;
  const amountGap = difference < 0n ? -difference : difference;
  return [
    payerMatched ? 0n : 1n,
    amountRank,
    BigInt(distance),
    slot.kind === "series" ? 0n : slot.kind === "singleUse" ? 1n : 2n,
    missingPayment,
    BigInt(minPaymentGap ?? 0),
    slot.kind === "singleUse" && payerMatched ? 1n : 0n,
    amountGap,
  ];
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
  const memberPayments = (input.memberPayments ?? [])
    .map((member) => ({ ...member, payments: uniquePayments(member.payments) }))
    .sort((a, b) => a.seriesId.localeCompare(b.seriesId));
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
  const ownSlotsBySeries = new Map<string, Set<string>>();
  const singleUseSlots = new Map<string, SingleUseSlot>();
  const sharedScheduleDates = new Map<string, Set<string>>();
  const rejectedOwners = new WeakMap<Bill, Set<string>>();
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
        const eligible = owners.length
          ? owners
          : group.filter((s) => matchesGroup([s], { ...amount, transactionId: row.transactionId }));
        singleUseSlots.set(`${key}\0${row.expectedDate}`, {
          kind: "singleUse",
          date: row.expectedDate,
          day: calendarDay(row.expectedDate),
          storedMinor: amount.amountMinor,
          owners: eligible,
          exactDateOnly: owners.length === 0 && eligible.length > 0,
        });
      }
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
  function placeSchedule(id: string, bill: Bill) {
    const previous = bills.get(id) ?? candidates.get(id);
    expectedByBill.set(bill, bill.amountMinor);
    const selected =
      previous && (previous.source === "series" || compareSchedules(previous, bill) <= 0)
        ? previous
        : bill;
    if (bill.dueDate <= to) {
      bills.set(id, selected);
      if (selected.source !== "series") reserved.delete(selected);
    } else reserved.add(selected);
    candidates.set(id, selected);
  }

  const historicalOwners = new WeakMap<Bill, string>();
  const billOrder = new Map<string, string>();
  const linked = new Set(occurrences.map((row) => row.transactionId));
  const membersBySeries = new Map(memberPayments.map((member) => [member.seriesId, member]));
  function availablePayment(payment: Payment) {
    return payment.effectiveDate <= input.asOf && !linked.has(payment.id);
  }
  type FeedRow = { schedule: ScheduleRow; order: string };
  const shared = new Map<string, FeedRow[]>();
  function assignShared(target: string, feed: FeedRow[]) {
    const group = byTarget.get(target) ?? [];
    const first = group[0];
    if (!first) return;
    const { cadence } = first;
    const maxWindow = reserveDayWindowByTarget.get(target) ?? 0;
    const through = endDay + reserveMargin(cadence, maxWindow);
    const cutoff = through + slotMargin(cadence, maxWindow);
    const available: ScheduleSlot[] = group
      .flatMap((owner) =>
        [...(ownSlotsBySeries.get(owner.id) ?? [])].map((date) => ({
          kind: "series" as const,
          owner,
          margin: slotMargin(cadence, owner.dayWindow ?? 0),
          date,
          day: calendarDay(date),
        })),
      )
      .sort(compareOwnedSlots);
    for (const date of [...(slots.get(target) ?? [])].sort()) {
      const stored = singleUseSlots.get(`${target}\0${date}`);
      if (stored) available.push(stored);
    }
    const edges = new Map<ScheduleRow, ScheduleEdge[]>();
    const entries: (FeedRow & { nearest: readonly CalendarSeries[] })[] = [];
    feed.sort(
      (a, b) =>
        a.schedule.dueDate.localeCompare(b.schedule.dueDate) ||
        compareSchedules(a.schedule, b.schedule),
    );
    const historical: OwnedSlot[] = [];
    for (const owner of group) {
      const { nextExpected, dayWindow = 0 } = owner;
      if (!nextExpected) continue;
      const days = feed.flatMap(({ schedule }) =>
        schedule.dueDate < nextExpected &&
        matchesGroup([owner], { ...schedule, transactionId: null })
          ? [calendarDay(schedule.dueDate)]
          : [],
      );
      const earliest = days[0];
      if (earliest === undefined) continue;
      const margin = slotMargin(cadence, dayWindow);
      const occupied = available
        .filter((slot) =>
          slot.kind === "singleUse" ? slot.owners.includes(owner) : slot.owner === owner,
        )
        .map((slot) => slot.day);
      const dates: string[] = [];
      for (
        let date = previousDueDate(owner, nextExpected);
        date;
        date = previousDueDate(owner, date)
      ) {
        const day = calendarDay(date);
        if (day < earliest - margin) break;
        if (isSlotOccupied(occupied, day, cadence, dayWindow)) continue;
        if (isSlotOccupied(days, day, cadence, dayWindow)) dates.push(date);
      }
      if (!dates.length) continue;
      const member = membersBySeries.get(owner.id);
      const payments =
        member?.payments.filter((p) => p.currency === owner.currency && availablePayment(p)) ?? [];
      const paymentWindow = member?.dayWindow ?? dayWindow;
      const existingDates = [...(ownSlotsBySeries.get(owner.id) ?? [])].sort();
      const consumed = new Set(
        matchDates(existingDates, payments, paymentWindow, "candidate").map(
          ({ payment }) => payment.id,
        ),
      );
      const paymentDays = payments
        .filter((payment) => !consumed.has(payment.id))
        .map((payment) => calendarDay(payment.effectiveDate));
      for (const date of dates) {
        historical.push({
          kind: "historical",
          date,
          day: calendarDay(date),
          margin,
          owner,
          paymentDays,
          dayWindow: paymentWindow,
        });
      }
    }
    available.push(...historical.sort(compareOwnedSlots));
    for (const { schedule, order } of feed) {
      const day = calendarDay(schedule.dueDate);
      if (day > cutoff) continue;
      const identity = { ...schedule, transactionId: null };
      const matching = group.filter((owner) => matchesGroup([owner], identity));
      const nearest = matching.length ? targetBillOwners(matching, identity) : [];
      const margin = slotMargin(
        cadence,
        Math.max(0, ...matching.map((owner) => owner.dayWindow ?? 0)),
      );
      const choices: ScheduleEdge[] = [];
      for (const slot of available) {
        const cost = scheduleCost(schedule, day, matching, margin, slot);
        if (cost === undefined) continue;
        choices.push({ schedule, slot, cost });
      }
      edges.set(schedule, choices);
      entries.push({ schedule, order, nearest });
    }
    const matches = matchSchedules(edges);
    for (const { schedule: row, order, nearest } of entries) {
      const { spaceId: _spaceId, ...schedule } = row;
      const slot = matches.get(row);
      const dueDate = slot && slot.kind !== "historical" ? slot.date : schedule.dueDate;
      if (calendarDay(dueDate) > through) continue;
      const bill = { ...blank, ...schedule, dueDate };
      let id: string;
      if (slot?.kind === "series") {
        id = JSON.stringify([dueDate, "series", slot.owner.id]);
        addDate(sharedScheduleDates, slot.owner.id, dueDate);
      } else if (slot?.kind === "singleUse") {
        id = key(bill);
      } else {
        id = JSON.stringify([dueDate, "schedule", target, order]);
        const choices = edges.get(row) ?? [];
        if (slot) historicalOwners.set(bill, slot.owner.id);
        else if (choices.length) {
          const rejected = new Set<string>();
          const day = calendarDay(dueDate);
          for (const { slot } of choices) {
            if (slot.kind !== "singleUse") rejected.add(slot.owner.id);
            else {
              for (const owner of slot.owners) {
                if (isSlotOccupied([slot.day], day, cadence, owner.dayWindow ?? 0))
                  rejected.add(owner.id);
              }
            }
          }
          if (rejected.size) rejectedOwners.set(bill, rejected);
        }
        const owner =
          slot?.owner ?? (nearest.length === 1 && !choices.length ? nearest[0] : undefined);
        if (owner) {
          billOrder.set(id, JSON.stringify([dueDate, "series", owner.id]));
          addDate(sharedScheduleDates, owner.id, dueDate);
        }
      }
      placeSchedule(id, bill);
    }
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
  const claimedSeriesSlots = new Set<string>();
  const schedules = distinct
    .flatMap(({ schedule, peerId, order }) => {
      const target = targetKey(schedule.targetAccountId, schedule.cadence, schedule.currency);
      const series = peerId !== undefined ? undefined : singleSeries(target);
      if (series === null) {
        const feed = shared.get(target);
        if (feed) feed.push({ schedule, order });
        else shared.set(target, [{ schedule, order }]);
        return [];
      }
      const scheduledDay = calendarDay(schedule.dueDate);
      const dayWindow = peerId
        ? (input.peerDayWindows?.get(peerId) ?? 0)
        : (series?.dayWindow ?? 0);
      const reserveWindow =
        peerId || series ? dayWindow : (reserveDayWindowByTarget.get(target) ?? 0);
      const reserve = reserveMargin(schedule.cadence, reserveWindow);
      if (scheduledDay > endDay + reserve + slotMargin(schedule.cadence, dayWindow)) return [];
      const rawDates = peerId ? peerSlotsByPeer.get(peerId) : slots.get(target);
      const closest = rawDates
        ? nearestSlot(rawDates, schedule.dueDate, schedule.cadence, dayWindow)
        : schedule.dueDate;
      const bestDist = rawDates?.has(closest)
        ? Math.abs(calendarDay(closest) - scheduledDay)
        : Infinity;
      const slot = `${target}\0${closest}`;
      const storedMinor = peerId ? undefined : singleUseSlots.get(slot)?.storedMinor;
      const amountRank = storedMinor === schedule.amountMinor ? 0 : 2;
      const payerRank =
        series &&
        schedule.payingAccountId === series.primaryAccountId &&
        isSeriesScoped(series.id, closest) &&
        matchesScopedSeries(series, schedule, slot)
          ? exactAmount(series, schedule.amountMinor)
            ? 0
            : 1
          : 2;
      return [
        {
          schedule,
          target,
          peerId,
          series,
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
        compareSchedules(a.schedule, b.schedule),
    );
  const targetEdges = new Map<string, Map<ScheduleRow, ScheduleEdge[]>>();
  for (const { schedule, target, peerId, series, dayWindow, rawDates, closest } of schedules) {
    const key = `${target}\0${closest}`;
    if (peerId || !rawDates || !singleUseSlots.has(key)) continue;
    if (
      series &&
      ownSlotsBySeries.get(series.id)?.has(closest) &&
      matchesScopedSeries(series, schedule, key)
    )
      continue;
    const day = calendarDay(schedule.dueDate);
    const margin = slotMargin(schedule.cadence, dayWindow);
    const choices: ScheduleEdge[] = [];
    for (const date of rawDates) {
      const slot = singleUseSlots.get(`${target}\0${date}`);
      if (!slot) continue;
      const cost = scheduleCost(schedule, day, [], margin, slot);
      if (cost !== undefined) choices.push({ schedule, slot, cost });
    }
    const edges = targetEdges.get(target) ?? new Map<ScheduleRow, ScheduleEdge[]>();
    edges.set(schedule, choices);
    targetEdges.set(target, edges);
  }
  const assigned = new Map<ScheduleRow, ScheduleSlot>();
  for (const edges of targetEdges.values()) {
    for (const [row, slot] of minimumCostMatching(edges)) assigned.set(row, slot);
  }
  for (const {
    schedule: row,
    target,
    peerId,
    series,
    dayWindow,
    reserve,
    closest,
    order,
  } of schedules) {
    const { spaceId: _spaceId, ...schedule } = row;
    const matched = assigned.get(row);
    const dueDate =
      matched?.date ??
      (targetEdges.get(target)?.has(row)
        ? nearestSlot(
            series ? (ownSlotsBySeries.get(series.id) ?? []) : [],
            schedule.dueDate,
            schedule.cadence,
            dayWindow,
          )
        : closest);
    if (calendarDay(dueDate) > endDay + reserve) continue;
    const slot = `${target}\0${dueDate}`;
    const scoped = series && isSeriesScoped(series.id, dueDate);
    let ownerId: string | undefined;
    if (scoped && matchesScopedSeries(series, schedule, slot)) {
      if (!claimedSeriesSlots.has(`${series.id}\0${dueDate}`)) ownerId = series.id;
      else if (!targetOnlyAmounts.has(slot)) continue;
    }
    const singleUse = !ownerId && !peerId && singleUseSlots.has(slot);
    if (ownerId) claimedSeriesSlots.add(`${ownerId}\0${dueDate}`);
    const id = peerId
      ? JSON.stringify([dueDate, "peer", peerId])
      : ownerId
        ? JSON.stringify([dueDate, "series", ownerId])
        : !matched && singleUse
          ? JSON.stringify([dueDate, "schedule", target, order])
          : key({ ...schedule, dueDate, seriesId: null });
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
    placeSchedule(id, bill);
  }
  for (const [target, feed] of shared) assignShared(target, feed);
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
    if (owner && !row.seriesId && group?.some((s) => isSeriesScoped(s.id, row.expectedDate))) {
      series = owner;
      billOrder.set(id, key(identity));
    }
    if (!peer && !row.seriesId && !previous && targetAccountId && cadence && currency) {
      const earlierOwner =
        row.expectedDate <= input.asOf && group?.every((s) => s.nextExpected) ? owner : undefined;
      const candidate = singleSeries(targetKey(targetAccountId, cadence, currency)) ?? earlierOwner;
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
  const bySeries = occurrencesBySeries([...candidates.values()]);
  type Settlement = {
    seriesId: string;
    transactionId: string;
    status: ReturnType<typeof paymentStatus>;
  };
  function link(bill: Bill, match: Settlement) {
    Object.assign(bill, match);
    linked.add(match.transactionId);
  }
  const wonBy = new Map<Bill, string>();
  function matchingDates(seriesId: string, byDate: ReadonlyMap<string, Bill>) {
    const dates = new Set(sharedScheduleDates.get(seriesId));
    for (const [date, bill] of byDate) {
      const winner = wonBy.get(bill);
      if (!winner || winner === seriesId) dates.add(date);
    }
    return [...dates].sort();
  }
  type Proposal = {
    bill: Bill;
    rank: ReturnType<typeof paymentRank>;
    match: Settlement;
  };
  function compareProposals(a: Proposal, b: Proposal) {
    return (
      comparePaymentRanks(a.rank, b.rank) ||
      a.bill.source.localeCompare(b.bill.source) ||
      a.match.transactionId.localeCompare(b.match.transactionId) ||
      a.match.seriesId.localeCompare(b.match.seriesId)
    );
  }
  const groups: {
    series: CalendarSeries;
    dayWindow: number;
    tolerancePct: number;
    payments: Payment[];
    byDate: Map<string, Bill>;
  }[] = [];
  for (const { seriesId, dayWindow, tolerancePct, payments } of memberPayments) {
    const series = byId.get(seriesId);
    if (!series || series.direction !== "outflow") continue;
    const group = siblings(series);
    const byDate = new Map<string, Bill>();
    for (const bill of bySeries(series)) {
      if (peerBills.has(bill) || rejectedOwners.get(bill)?.has(seriesId)) continue;
      if (!bill.seriesId && isSeriesScoped(seriesId, bill.dueDate)) continue;
      if (!bill.seriesId && group.length > 1) {
        const identity = {
          transactionId: bill.transactionId,
          amountMinor: expectedByBill.get(bill) ?? bill.amountMinor,
          currency: bill.currency,
          dueDate: bill.dueDate,
        };
        if (!matchesGroup(group, identity)) continue;
        const owner = historicalOwners.get(bill) ?? targetBillOwner(group, identity);
        if (owner ? owner !== seriesId : !isScheduledDate(series, bill.dueDate)) continue;
      }
      const previous = byDate.get(bill.dueDate);
      if (previous && !bill.seriesId) {
        if (previous.seriesId !== null) continue;
        const previousPayer = previous.payingAccountId === series.primaryAccountId;
        const currentPayer = bill.payingAccountId === series.primaryAccountId;
        if (previousPayer !== currentPayer ? previousPayer : historicalOwners.has(previous))
          continue;
      }
      byDate.set(bill.dueDate, bill);
    }
    if (byDate.size && payments.length)
      groups.push({ series, dayWindow, tolerancePct, payments, byDate });
  }
  for (;;) {
    const proposals: Proposal[] = [];
    const billCount = new Map<Bill, number>();
    const paymentCount = new Map<string, number>();
    for (const { series, dayWindow, tolerancePct, payments, byDate } of groups) {
      for (const { payment, dueDate } of matchDates(
        matchingDates(series.id, byDate),
        payments.filter(availablePayment),
        dayWindow,
        "candidate",
      )) {
        const bill = byDate.get(dueDate);
        if (!bill || !isOpenBill(bill) || reserved.has(bill)) continue;
        const rank = paymentRank(
          { expectedMinor: bill.amountMinor, currency: bill.currency, dueDate, tolerancePct },
          payment,
          series,
          bill.payingAccountId,
        );
        const match: Settlement = {
          seriesId: series.id,
          transactionId: payment.id,
          status: rank.status,
        };
        proposals.push({ bill, rank, match });
        paymentCount.set(payment.id, (paymentCount.get(payment.id) ?? 0) + 1);
        billCount.set(bill, (billCount.get(bill) ?? 0) + 1);
      }
    }
    const [winner] = proposals
      .filter(
        ({ bill, match }) =>
          (billCount.get(bill) ?? 0) > 1 || (paymentCount.get(match.transactionId) ?? 0) > 1,
      )
      .sort(compareProposals);
    if (!winner) {
      for (const { bill, match } of proposals) link(bill, match);
      break;
    }
    link(winner.bill, winner.match);
    wonBy.set(winner.bill, winner.match.seriesId);
  }
  return [...bills.entries()]
    .sort(
      ([idA, a], [idB, b]) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.direction.localeCompare(b.direction) ||
        (billOrder.get(idA) ?? idA).localeCompare(billOrder.get(idB) ?? idB) ||
        idA.localeCompare(idB),
    )
    .map(([, bill]) => bill);
}

const postgresBigintDigits = 19;

export function scheduleOrder(bill: Bill | Omit<ScheduleRow, "spaceId">) {
  return JSON.stringify([
    bill.amountMinor?.toString().padStart(postgresBigintDigits, "0"),
    bill.source,
    bill.currency,
    bill.importance,
    bill.name,
    bill.payingAccountId,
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
