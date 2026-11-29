// Source: docs/product/module-map.md §1; DS-168 (4); B09 Open question 45. Append-only.
export const READ_REASONS = [
  "history_shallow",
  "consent_expired",
  "needs_reauth",
  "sync_failed",
  "test_status_expired",
  "provider_unsupported",
  "no_original_amount",
  "missing_rate",
  "not_calibrated",
  "not_yet_detected",
  "needs_terms",
  "feature_flag_off",
  "plan_gated",
  "market_not_open",
  "deletion_pending",
  "onboarding_incomplete",
  "assistant_allowance",
  "no_balance",
  "needs_review",
] as const;

export type Reason = (typeof READ_REASONS)[number];

export const NOT_ENABLED_REASONS = [
  "feature_flag_off",
  "plan_gated",
  "provider_unsupported",
  "market_not_open",
] as const satisfies readonly Reason[];

export type NotEnabledReason = (typeof NOT_ENABLED_REASONS)[number];

/** Server read envelope distinguishing ready, partial, absent, and disabled states without zero coercion. */
export type Read<T> =
  | { readonly state: "ready"; readonly data: T }
  | {
      readonly state: "partial";
      readonly data: T;
      readonly completeFrom?: string;
      readonly reason: Reason;
      readonly detail?: string;
    }
  | { readonly state: "not_available"; readonly reason: Reason; readonly detail?: string }
  | { readonly state: "not_enabled"; readonly reason: NotEnabledReason; readonly detail?: string }
  | { readonly state: "empty" };
