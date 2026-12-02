import { describe, expect, test } from "bun:test";

import {
  NOT_ENABLED_REASONS,
  type NotEnabledReason,
  type Read,
  READ_REASONS,
  type Reason,
} from "./read";

// Source: docs/product/module-map.md §1; DS-168 (4); B09 Open question 45.
const REQUIRED_REASONS = [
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

const REQUIRED_NOT_ENABLED_REASONS = [
  "feature_flag_off",
  "plan_gated",
  "provider_unsupported",
  "market_not_open",
] as const;

function missingOrDuplicateReasons(
  actual: readonly string[],
  required: readonly string[],
): { readonly missing: readonly string[]; readonly duplicates: readonly string[] } {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const value of actual) {
    if (seen.has(value)) duplicates.push(value);
    seen.add(value);
  }
  const missing = required.filter((value) => !seen.has(value));
  return { missing, duplicates };
}

describe("[control:T28-REASONS] READ_REASONS and NOT_ENABLED_REASONS tuples", () => {
  test("retain every canonical module-map §1 reason plus no_balance and needs_review without duplicates", () => {
    expect(missingOrDuplicateReasons(READ_REASONS, REQUIRED_REASONS)).toEqual({
      missing: [],
      duplicates: [],
    });
    expect(READ_REASONS).toEqual(REQUIRED_REASONS);
    expect(NOT_ENABLED_REASONS).toEqual(REQUIRED_NOT_ENABLED_REASONS);
    const allReasons: ReadonlySet<string> = new Set(READ_REASONS);
    for (const reason of NOT_ENABLED_REASONS) {
      expect(allReasons.has(reason)).toBe(true);
    }
  });

  test("planted control: removing or renaming a reason is refused", () => {
    const removed = READ_REASONS.filter((value) => value !== "no_balance");
    expect(missingOrDuplicateReasons(removed, REQUIRED_REASONS).missing).toEqual(["no_balance"]);

    const renamed = READ_REASONS.map((value) =>
      value === "needs_review" ? "awaiting_review" : value,
    );
    expect(missingOrDuplicateReasons(renamed, REQUIRED_REASONS).missing).toEqual(["needs_review"]);
  });
});

describe("[control:T28-READ-SHAPE] Read<T> server discriminant", () => {
  test("models ready, partial, not_available, not_enabled with optional detail, and empty without coercing absence to data", () => {
    const samples: readonly Read<number>[] = [
      { state: "ready", data: 0 },
      {
        state: "partial",
        data: 1200,
        completeFrom: "2026-01-01",
        reason: "history_shallow",
        detail: "History before 2026-01-01 is incomplete",
      },
      { state: "not_available", reason: "no_balance", detail: "No valuation yet" },
      { state: "not_available", reason: "needs_review" },
      {
        state: "not_enabled",
        reason: "provider_unsupported",
        detail: "Bank connections for GB are not enabled yet",
      },
      { state: "empty" },
    ];

    const summary = samples.map((item) => {
      switch (item.state) {
        case "ready":
          return `ready:${item.data}`;
        case "partial":
          return `partial:${item.data}:${item.reason}:${item.completeFrom ?? ""}:${item.detail ?? ""}`;
        case "not_available": {
          const reason: Reason = item.reason;
          expect("data" in item).toBe(false);
          return `not_available:${reason}:${item.detail ?? ""}`;
        }
        case "not_enabled": {
          const reason: NotEnabledReason = item.reason;
          expect("data" in item).toBe(false);
          return `not_enabled:${reason}:${item.detail ?? ""}`;
        }
        case "empty":
          expect("data" in item).toBe(false);
          return "empty";
        default: {
          const exhaustive: never = item;
          return exhaustive;
        }
      }
    });

    expect(summary).toEqual([
      "ready:0",
      "partial:1200:history_shallow:2026-01-01:History before 2026-01-01 is incomplete",
      "not_available:no_balance:No valuation yet",
      "not_available:needs_review:",
      "not_enabled:provider_unsupported:Bank connections for GB are not enabled yet",
      "empty",
    ]);
  });
});
