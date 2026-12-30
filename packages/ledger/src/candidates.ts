import { epochDayOf, isoDateOf } from "./fx/calendar";

export interface CandidateRow {
  readonly id: string;
  readonly spaceId: string;
  readonly accountId: string;
  readonly amountMinor: number | null;
  readonly currency: string;
  readonly effectiveDate: string;
  readonly synthetic: boolean;
  readonly status: "posted" | "pending" | "excluded" | "needs_review";
  readonly held?: boolean;
  readonly removedAt?: string | null;
  readonly mergedIntoId?: string | null;
  readonly supersededById?: string | null;
}

export function isVisibleRow(row: CandidateRow): boolean {
  return (
    !row.held &&
    row.removedAt == null &&
    row.mergedIntoId == null &&
    row.supersededById == null &&
    (row.status === "posted" || row.status === "pending")
  );
}

export function isCandidate(row: CandidateRow): boolean {
  return !row.synthetic && isVisibleRow(row) && Number.isSafeInteger(row.amountMinor);
}

export function calendarDay(isoDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return NaN;
  const day = epochDayOf(isoDate);
  return isoDateOf(day) === isoDate ? day : NaN;
}

export function dayGap(a: CandidateRow, b: CandidateRow): number {
  return Math.abs(calendarDay(a.effectiveDate) - calendarDay(b.effectiveDate));
}

export type PairIds = readonly [string, string];

export function orderedIds(a: string, b: string): PairIds {
  return a < b ? [a, b] : [b, a];
}

export function pairKey(a: string, b: string): string {
  return JSON.stringify(orderedIds(a, b));
}

type ScoredOverlap = {
  readonly loserId: string;
  readonly canonicalId: string;
  readonly tier: 4 | 5;
  readonly evidence: { readonly daysApart: number; readonly descriptorSimilarity: number };
};

/** Select one-to-one links from scored pairs in a single Account's overlap window (ADR 0014 D2, D5). */
export function assignOverlaps(source: "relink" | "csv", pairs: readonly ScoredOverlap[]) {
  const ranked = pairs
    .filter(({ tier, evidence: { daysApart, descriptorSimilarity } }) =>
      source === "csv"
        ? tier === 4 && daysApart <= 3
        : daysApart <= 1 && descriptorSimilarity >= 0.8,
    )
    .sort(
      (a, b) =>
        b.evidence.descriptorSimilarity - a.evidence.descriptorSimilarity ||
        a.evidence.daysApart - b.evidence.daysApart ||
        a.loserId.localeCompare(b.loserId) ||
        a.canonicalId.localeCompare(b.canonicalId),
    );
  const used = new Set<string>();
  const links = [];
  for (const { loserId, canonicalId } of ranked) {
    if (loserId === canonicalId || used.has(loserId) || used.has(canonicalId)) continue;
    used.add(loserId);
    used.add(canonicalId);
    links.push({ loserId, canonicalId });
  }
  return links;
}
