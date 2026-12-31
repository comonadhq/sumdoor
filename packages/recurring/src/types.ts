import type { CadenceHint } from "@sumdoor/categories";
import type { CandidateRow } from "@sumdoor/ledger/candidates";

export type HistoryRow = Omit<CandidateRow, "amountMinor" | "effectiveDate"> & {
  readonly amountMinor: bigint | null;
  readonly authorizedDate: string | null;
  readonly bookedDate: string | null;
  readonly merchantId: string | null;
  readonly nameKey: string | null;
  readonly cadenceHint?: CadenceHint | null;
  readonly amountAgnostic?: boolean;
  readonly variableAmount?: boolean;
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

export type SeriesEvent = { at: string } & (
  | { kind: "amount_changed"; payload: { transactionId: string; from: bigint; to: bigint } }
  | { kind: "account_changed"; payload: { transactionId: string; from: string; to: string } }
  | { kind: "matured"; payload: { transactionId: string; count: number } }
  | { kind: "missed" | "tombstoned"; payload: { expectedDate: string; missedBy: number } }
  | { kind: "resumed"; payload: { transactionId: string; expectedDate: string } }
);

export type MatchRule = (
  { nameKey: string; targetAccountId?: never } | { targetAccountId: string; nameKey?: never }
) & {
  amountMinMinor: bigint;
  amountMaxMinor: bigint;
  dayWindow: number;
  accountId?: string;
};

export interface Series {
  key: string;
  spaceId: string;
  currency: string;
  direction: "inflow" | "outflow";
  identity: Identity;
  primaryAccountId: string;
  lastSeen: string;
  matchRule: MatchRule;
  nextExpected: string | null;
  events: SeriesEvent[];
  membershipTolerancePct: number;
  expectedTolerancePct: number;
  amountAgnostic: boolean;
  expectedMinor: bigint;
  memberIds: string[];
  gaps: number[];
  cadence: Cadence;
  anchor: number;
  days?: readonly [number, number];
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
  expectedByLastPayment?: ReadonlyMap<
    string,
    Pick<Series, "spaceId" | "lastSeen" | "memberIds" | "nextExpected">
  >;
  decisions?: ReadonlyMap<string, "dismissed" | "muted">;
  asOf: string;
  history: readonly HistoryRow[];
}
