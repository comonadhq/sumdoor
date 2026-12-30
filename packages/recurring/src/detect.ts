import { calendarDay } from "@sumdoor/ledger/candidates";
import { matchingKey } from "@sumdoor/merchants";

import { inferCadence, lifecycle } from "./cadence";
import type { DetectionInput, HistoryRow, Identity, Series } from "./types";

interface Evidence {
  id: string;
  date: string;
  day: number;
  accountId: string;
  amount: bigint;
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
      compare(String(a.amount), String(b.amount)),
  );
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = JSON.stringify([row.spaceId, row.id]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function groupKey(row: Evidence) {
  return JSON.stringify([row.spaceId, row.currency, row.direction, row.identity]);
}

interface Cluster {
  first: Evidence;
  last: Evidence;
  members: Evidence[];
}

function clusterAmounts(rows: Evidence[]) {
  const groups = new Map<string, Cluster[]>();
  const clusters: Cluster[] = [];
  for (const row of rows) {
    const key = groupKey(row);
    const group = groups.get(key) ?? [];
    let closest: Cluster | undefined;
    let distance: bigint | undefined;
    for (const cluster of group) {
      const delta = magnitude(row.amount - cluster.last.amount);
      if (
        delta * 100n <= cluster.last.amount * 25n &&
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

export function detect(input: DetectionInput): Series[] {
  const series: Series[] = [];
  const cutoff = calendarDay(input.asOf);
  for (const { first, last, members } of clusterAmounts(evidence(input, cutoff))) {
    if (members.length < 2) continue;
    const key = JSON.stringify([groupKey(first), first.id]);
    const decision = input.decisions?.get(key);
    if (decision === "dismissed") continue;
    const { gaps, cadence } = inferCadence(members);
    const { identity, spaceId, currency, direction } = first;
    const corroborated =
      identity.kind === "target" &&
      !!input.hints?.some(
        (hint) =>
          hint.spaceId === spaceId &&
          hint.currency === currency &&
          hint.targetAccountId === identity.targetAccountId &&
          hint.cadence === cadence,
      );
    series.push({
      key,
      spaceId,
      currency,
      identity,
      direction,
      primaryAccountId: last.accountId,
      lastSeen: last.date,
      memberIds: members.map((row) => row.id),
      gaps,
      cadence,
      status: decision ?? lifecycle(cadence, members.length, last, cutoff),
      corroborated,
    });
  }
  return series;
}
