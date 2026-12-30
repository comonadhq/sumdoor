import type { CandidateRow } from "@sumdoor/ledger/candidates";

export type HistoryRow = Omit<CandidateRow, "amountMinor" | "effectiveDate"> & {
  readonly amountMinor: bigint | null;
  readonly authorizedDate: string | null;
  readonly bookedDate: string | null;
  readonly merchantId: string | null;
  readonly nameKey: string | null;
} & (
    | { readonly leg: "debit"; readonly targetAccountId: string }
    | { readonly leg: "credit" | "unpaired"; readonly targetAccountId: null }
  );

export type Identity =
  | { kind: "target"; targetAccountId: string }
  | { kind: "merchant"; merchantId: string }
  | { kind: "name"; nameKey: string };

export type Cadence =
  "weekly" | "biweekly" | "semi_monthly" | "monthly" | "quarterly" | "annual" | "irregular";
export type SeriesStatus = "early_detection" | "mature" | "tombstoned" | "muted";

export interface Series {
  key: string;
  spaceId: string;
  currency: string;
  direction: "inflow" | "outflow";
  identity: Identity;
  primaryAccountId: string;
  lastSeen: string;
  memberIds: string[];
  gaps: number[];
  cadence: Cadence;
  status: SeriesStatus;
  corroborated: boolean;
}

export interface MigrationHint {
  source: "PaymentPlan" | "scheduled_payment";
  spaceId: string;
  currency: string;
  targetAccountId: string;
  cadence: Exclude<Cadence, "irregular">;
}

export interface DetectionInput {
  hints?: readonly MigrationHint[];
  detection?: ReadonlyMap<string, "off" | "suggest" | "auto">;
  decisions?: ReadonlyMap<string, "dismissed" | "muted">;
  asOf: string;
  history: readonly HistoryRow[];
}
