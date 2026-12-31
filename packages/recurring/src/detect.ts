import { calendarDay } from "@sumdoor/ledger/candidates";
import { matchingKey } from "@sumdoor/merchants";

import { amountMargin, membershipTolerancePct, tolerancePct } from "./amounts";
import { dateAt, inferCadence } from "./cadence";
import type {
  DetectionInput,
  HistoryRow,
  Identity,
  MatchRule,
  Series,
  SeriesEvent,
  SeriesStatus,
} from "./types";

interface Evidence {
  id: string;
  date: string;
  day: number;
  accountId: string;
  amount: bigint;
  amountAgnostic: boolean;
  variableAmount: boolean;
  cadenceHint: HistoryRow["cadenceHint"];
  nameKey: string;
  spaceId: string;
  currency: string;
  direction: Series["direction"];
  identity: Identity;
}

function subject(row: HistoryRow, accountId: string): Identity | undefined {
  switch (row.leg) {
    case "credit":
      return;
    case "debit": {
      const targetAccountId = row.targetAccountId.trim();
      if (!targetAccountId || targetAccountId === accountId) return;
      if (row.amountMinor === null || row.amountMinor >= 0n) return;
      return { kind: "target", targetAccountId };
    }
    case "unpaired": {
      const merchantId = row.merchantId?.trim();
      if (merchantId) return { kind: "merchant", merchantId };
      const nameKey = matchingKey(row.nameKey ?? "");
      return nameKey ? { kind: "name", nameKey } : undefined;
    }
    default: {
      const unhandled: never = row;
      return unhandled;
    }
  }
}

function magnitude(value: bigint) {
  return value < 0n ? -value : value;
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function evidence({ history, detection }: DetectionInput, cutoff: number): Evidence[] {
  const rows: Evidence[] = [];
  for (const row of history) {
    const id = row.id.trim();
    const spaceId = row.spaceId.trim();
    const accountId = row.accountId.trim();
    if (!id || !spaceId || !accountId) continue;
    if (
      detection?.get(spaceId) === "off" ||
      row.status !== "posted" ||
      row.held ||
      row.synthetic ||
      row.mergedIntoId != null ||
      row.supersededById != null ||
      row.removedAt != null ||
      !row.amountMinor ||
      !/^[A-Z]{3}$/.test(row.currency)
    )
      continue;
    const date = row.authorizedDate ?? row.bookedDate;
    if (!date) continue;
    const day = calendarDay(date);
    if (!(day <= cutoff)) continue;
    const identity = subject(row, accountId);
    if (!identity) continue;
    rows.push({
      id,
      date,
      day,
      accountId,
      amount: magnitude(row.amountMinor),
      amountAgnostic: row.amountAgnostic ?? false,
      variableAmount: row.variableAmount ?? false,
      cadenceHint: row.cadenceHint ?? null,
      nameKey: matchingKey(row.nameKey ?? ""),
      spaceId,
      currency: row.currency,
      direction: row.amountMinor < 0n ? "outflow" : "inflow",
      identity,
    });
  }
  rows.sort(
    (a, b) =>
      a.day - b.day ||
      compare(a.id, b.id) ||
      compare(a.spaceId, b.spaceId) ||
      compare(groupKey(a), groupKey(b)) ||
      compare(a.accountId, b.accountId) ||
      compare(String(a.amount), String(b.amount)) ||
      compare(a.nameKey, b.nameKey) ||
      Number(a.amountAgnostic) - Number(b.amountAgnostic) ||
      Number(a.variableAmount) - Number(b.variableAmount) ||
      compare(JSON.stringify(a.cadenceHint), JSON.stringify(b.cadenceHint)),
  );
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = JSON.stringify([row.spaceId, row.id]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

type SeriesGroup = Pick<Series, "spaceId" | "currency" | "direction" | "identity">;

function groupKey(row: SeriesGroup) {
  return JSON.stringify([row.spaceId, row.currency, row.direction, row.identity]);
}

export function seriesKey(group: SeriesGroup, firstPaymentId: string) {
  return JSON.stringify([groupKey(group), firstPaymentId]);
}

interface Cluster {
  first: Evidence;
  last: Evidence;
  members: Evidence[];
}

function clusterAmounts(rows: Evidence[]) {
  const agnostic = new Set(rows.filter((row) => row.amountAgnostic).map(groupKey));
  const groups = new Map<string, Cluster[]>();
  const clusters: Cluster[] = [];
  for (const observed of rows) {
    const key = groupKey(observed);
    const row = agnostic.has(key) ? { ...observed, amountAgnostic: true } : observed;
    const group = groups.get(key) ?? [];
    let closest: Cluster | undefined;
    let distance: bigint | undefined;
    for (const cluster of group) {
      const delta = magnitude(row.amount - cluster.last.amount);
      if (
        (row.amountAgnostic ||
          delta <= amountMargin(cluster.last.amount, membershipTolerancePct)) &&
        (distance === undefined || delta < distance)
      ) {
        closest = cluster;
        distance = delta;
      }
    }
    if (closest) {
      closest.members.push(row);
      closest.last = row;
    } else {
      const cluster = { first: row, last: row, members: [row] };
      group.push(cluster);
      groups.set(key, group);
      clusters.push(cluster);
    }
  }
  return clusters;
}

function matchRule({ last, members }: Cluster, dayWindow: number): MatchRule {
  const amount = last.amountAgnostic
    ? members.reduce((peak, row) => (row.amount > peak ? row.amount : peak), last.amount)
    : last.amount;
  const margin = amountMargin(amount, membershipTolerancePct);
  const limits = {
    amountMinMinor: last.amountAgnostic ? 0n : amount - margin,
    amountMaxMinor: amount + margin,
    dayWindow,
    accountId: last.accountId,
  };
  const identity = last.identity;
  switch (identity.kind) {
    case "target":
      return { ...limits, targetAccountId: identity.targetAccountId };
    case "name":
      return { ...limits, nameKey: identity.nameKey };
    case "merchant":
      return { ...limits, nameKey: last.nameKey || "merchant:" + identity.merchantId };
    default: {
      const unhandled: never = identity;
      return unhandled;
    }
  }
}

function changes(
  previous: Evidence,
  row: Evidence,
  expectedTolerancePct: number,
  events: SeriesEvent[],
) {
  const { id: transactionId, date: at } = row;
  const delta = magnitude(row.amount - previous.amount);
  if (
    !row.amountAgnostic &&
    (delta * 100n === previous.amount * BigInt(membershipTolerancePct) ||
      delta > amountMargin(previous.amount, expectedTolerancePct))
  ) {
    events.push({
      kind: "amount_changed",
      at,
      payload: { transactionId, from: previous.amount, to: row.amount },
    });
  }
  if (previous.accountId !== row.accountId) {
    events.push({
      kind: "account_changed",
      at,
      payload: { transactionId, from: previous.accountId, to: row.accountId },
    });
  }
}

function lifecycle(
  cluster: Cluster,
  cutoff: number,
  muted: boolean,
  expectedByLastPayment: DetectionInput["expectedByLastPayment"],
) {
  const { members } = cluster;
  const { gaps, cadences, schedules, anchor, days } = inferCadence(cluster);
  const stored = expectedByLastPayment?.get(cluster.last.id);
  const last = schedules.at(-1);
  if (
    stored &&
    last &&
    stored.spaceId === cluster.last.spaceId &&
    stored.lastSeen === cluster.last.date &&
    stored.memberIds.length === members.length &&
    members.every((row, i) => row.id === stored.memberIds[i])
  ) {
    const due = stored.nextExpected ? calendarDay(stored.nextExpected) : null;
    schedules[members.length - 1] =
      due !== null && due > cluster.last.day
        ? { ...last, due, end: due + (last.end - last.due) }
        : undefined;
  }
  const events: SeriesEvent[] = [];
  let total = 0n;
  let squares = 0n;
  let expectedTolerancePct = 0;
  let status: SeriesStatus = "early_detection";
  let nextExpected: string | null = null;
  let dayWindow = 0;

  for (const [i, row] of members.entries()) {
    const previous = members[i - 1];
    if (previous) changes(previous, row, expectedTolerancePct, events);
    total += row.amount;
    squares += row.amount * row.amount;
    expectedTolerancePct = tolerancePct(row, i + 1, total, squares);
    if (!previous) continue;

    const cadence = cadences[i] ?? "irregular";
    if (status === "early_detection" && (i >= 2 || cadence === "annual")) {
      status = "mature";
      events.push({
        kind: "matured",
        at: row.date,
        payload: { transactionId: row.id, count: i + 1 },
      });
    }

    const schedule = schedules[i];
    nextExpected = schedule ? dateAt(row, schedule.due) : null;
    dayWindow = schedule?.dayWindow ?? 0;
    if (!schedule || !nextExpected || muted) continue;
    const next = members[i + 1];
    const through = next?.day ?? cutoff;
    const missed = schedule.due + dayWindow + 1;
    if (through < missed) continue;
    events.push({
      kind: "missed",
      at: dateAt(row, missed),
      payload: { expectedDate: nextExpected, missedBy: missed - schedule.due },
    });
    if (through >= schedule.end) {
      events.push({
        kind: "tombstoned",
        at: dateAt(row, schedule.end),
        payload: { expectedDate: nextExpected, missedBy: schedule.end - schedule.due },
      });
      if (!next) status = "tombstoned";
    }
    if (next)
      events.push({
        kind: "resumed",
        at: next.date,
        payload: { transactionId: next.id, expectedDate: nextExpected },
      });
  }
  if (muted) status = "muted";
  return {
    gaps,
    anchor,
    days,
    cadence: cadences.at(-1) ?? "irregular",
    matchRule: matchRule(cluster, dayWindow),
    events,
    status,
    nextExpected,
    expectedTolerancePct,
  };
}

export function detect(input: DetectionInput): Series[] {
  const series: Series[] = [];
  const cutoff = calendarDay(input.asOf);
  for (const cluster of clusterAmounts(evidence(input, cutoff))) {
    const { first, last, members } = cluster;
    if (members.length < 2) continue;
    const key = seriesKey(first, first.id);
    const decision = input.decisions?.get(key);
    if (decision === "dismissed") continue;
    const timeline = lifecycle(cluster, cutoff, decision === "muted", input.expectedByLastPayment);
    const { identity, spaceId, currency, direction } = first;
    const corroborated =
      identity.kind === "target" &&
      !!input.hints?.some(
        (hint) =>
          hint.spaceId === spaceId &&
          hint.currency === currency &&
          hint.targetAccountId === identity.targetAccountId &&
          hint.cadence === timeline.cadence,
      );
    series.push({
      key,
      spaceId,
      currency,
      identity,
      direction,
      primaryAccountId: last.accountId,
      membershipTolerancePct,
      expectedMinor: last.amount,
      amountAgnostic: last.amountAgnostic,
      lastSeen: last.date,
      memberIds: members.map((row) => row.id),
      ...timeline,
      corroborated,
    });
  }
  return series;
}
