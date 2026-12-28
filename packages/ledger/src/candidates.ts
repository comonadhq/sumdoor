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
