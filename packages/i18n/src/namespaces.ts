import type { Reason } from "@sumdoor/permissions/read";

import auth from "../messages/en-GB/auth.json" with { type: "json" };
import categories from "../messages/en-GB/categories.json" with { type: "json" };
import commonA from "../messages/en-GB/common/a.json" with { type: "json" };
import commonSpine from "../messages/en-GB/common/spine.json" with { type: "json" };
import docs from "../messages/en-GB/docs.json" with { type: "json" };
import exportMessages from "../messages/en-GB/export.json" with { type: "json" };
import fx from "../messages/en-GB/fx.json" with { type: "json" };
import imports from "../messages/en-GB/imports.json" with { type: "json" };
import inbox from "../messages/en-GB/inbox.json" with { type: "json" };
import ledger from "../messages/en-GB/ledger.json" with { type: "json" };
import notifications from "../messages/en-GB/notifications.json" with { type: "json" };
import onboarding from "../messages/en-GB/onboarding.json" with { type: "json" };
import pushSpine from "../messages/en-GB/push/spine.json" with { type: "json" };
import recurring from "../messages/en-GB/recurring.json" with { type: "json" };
import reports from "../messages/en-GB/reports.json" with { type: "json" };
import rules from "../messages/en-GB/rules.json" with { type: "json" };
import settings from "../messages/en-GB/settings.json" with { type: "json" };
import shell from "../messages/en-GB/shell.json" with { type: "json" };
import statusA from "../messages/en-GB/status/a.json" with { type: "json" };
import statusSpine from "../messages/en-GB/status/spine.json" with { type: "json" };
import transactions from "../messages/en-GB/transactions.json" with { type: "json" };
import uiA from "../messages/en-GB/ui/a.json" with { type: "json" };
import uiC from "../messages/en-GB/ui/c.json" with { type: "json" };
import uiSpine from "../messages/en-GB/ui/spine.json" with { type: "json" };

// Source: ADR 0023 D2; shared namespaces split one file per lane (a | b | c | spine).
export const SPLIT_NAMESPACES = ["ui", "status", "common", "push"] as const;
export type SplitNamespace = (typeof SPLIT_NAMESPACES)[number];

export const LANE_KEYS = ["a", "b", "c", "spine"] as const;
export type LaneKey = (typeof LANE_KEYS)[number];

export type MessageTree = { readonly [key: string]: string | MessageTree };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepMergeUnique(
  parts: readonly { readonly lane: string; readonly tree: MessageTree }[],
  namespace: string,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};

  const mergeInto = (
    target: Record<string, unknown>,
    source: Record<string, unknown>,
    prefix: string,
    lane: string,
  ) => {
    for (const [key, value] of Object.entries(source)) {
      const path = prefix === "" ? `${namespace}.${key}` : `${prefix}.${key}`;
      if (!(key in target)) {
        if (isRecord(value)) {
          const branch: Record<string, unknown> = {};
          mergeInto(branch, value, path, lane);
          target[key] = branch;
        } else {
          target[key] = value;
        }
        continue;
      }
      const existing = target[key];
      if (isRecord(existing) && isRecord(value)) {
        mergeInto(existing, value, path, lane);
        continue;
      }
      throw new Error(`i18n split namespace collision at "${path}" (lane "${lane}")`);
    }
  };

  for (const part of parts) {
    mergeInto(merged, part.tree, "", part.lane);
  }
  return merged;
}

const uiMessages = {
  ...uiA,
  ...uiC,
  ...uiSpine,
} as const;

const statusMessages = {
  ...statusA,
  ...statusSpine,
} as const;

const commonMessages = {
  ...commonA,
  ...commonSpine,
} as const;

const pushMessages = {
  ...pushSpine,
} as const;

deepMergeUnique(
  [
    { lane: "a", tree: uiA },
    { lane: "c", tree: uiC },
    { lane: "spine", tree: uiSpine },
  ],
  "ui",
);
deepMergeUnique(
  [
    { lane: "a", tree: statusA },
    { lane: "spine", tree: statusSpine },
  ],
  "status",
);
deepMergeUnique(
  [
    { lane: "a", tree: commonA },
    { lane: "spine", tree: commonSpine },
  ],
  "common",
);
deepMergeUnique([{ lane: "spine", tree: pushSpine }], "push");

export const enGB = {
  ui: uiMessages,
  status: statusMessages,
  common: commonMessages,
  push: pushMessages,
  auth,
  docs,
  notifications,
  onboarding,
  export: exportMessages,
  fx,
  shell,
  settings,
  categories,
  imports,
  inbox,
  ledger,
  recurring,
  reports,
  transactions,
  rules,
} as const;

export type Messages = typeof enGB;
export type Namespace = keyof Messages;

type LeafPaths<T, Prefix extends string = ""> = T extends string
  ? Prefix
  : T extends Record<string, unknown>
    ? {
        [K in keyof T & string]: LeafPaths<T[K], Prefix extends "" ? K : `${Prefix}.${K}`>;
      }[keyof T & string]
    : never;

export type MessageKey = LeafPaths<Messages>;

export const CLIENT_NAMESPACES = [
  "ui",
  "common",
  "status",
  "auth",
  "notifications",
  "fx",
  "onboarding",
  "export",
  "shell",
  "settings",
  "categories",
  "imports",
  "inbox",
  "ledger",
  "recurring",
  "reports",
  "transactions",
  "rules",
] as const satisfies readonly Namespace[];
export type ClientNamespace = (typeof CLIENT_NAMESPACES)[number];

export function selectClientMessages(messages: Messages): Pick<Messages, ClientNamespace> {
  return {
    ui: messages.ui,
    common: messages.common,
    status: messages.status,
    auth: messages.auth,
    notifications: messages.notifications,
    fx: messages.fx,
    onboarding: messages.onboarding,
    export: messages.export,
    shell: messages.shell,
    settings: messages.settings,
    categories: messages.categories,
    imports: messages.imports,
    inbox: messages.inbox,
    ledger: messages.ledger,
    recurring: messages.recurring,
    reports: messages.reports,
    transactions: messages.transactions,
    rules: messages.rules,
  };
}

export type StatusWord =
  "synced" | "updating" | "partial" | "needs_review" | "error" | "not_available" | "archived";

export const STATUS_MESSAGE_KEYS = {
  synced: "status.synced",
  updating: "status.updating",
  partial: "status.partial",
  needs_review: "status.needsReview",
  error: "status.error",
  not_available: "status.notAvailable",
  archived: "status.archived",
} as const satisfies Record<StatusWord, MessageKey>;

export const TRANSACTION_STATUSES = ["pending", "posted", "excluded", "needs_review"] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export const TRANSACTION_STATUS_MESSAGE_KEYS = {
  posted: "status.posted",
  pending: "status.pending",
  needs_review: "status.needsReview",
  excluded: "status.excluded",
} as const satisfies Record<TransactionStatus, MessageKey>;

export const READ_REASON_MESSAGE_KEYS = {
  history_shallow: "status.reason.historyShallow",
  consent_expired: "status.reason.consentExpired",
  needs_reauth: "status.reason.needsReauth",
  sync_failed: "status.reason.syncFailed",
  test_status_expired: "status.reason.testStatusExpired",
  provider_unsupported: "status.reason.providerUnsupported",
  no_original_amount: "status.reason.noOriginalAmount",
  missing_rate: "status.reason.missingRate",
  not_calibrated: "status.reason.notCalibrated",
  not_yet_detected: "status.reason.notYetDetected",
  needs_terms: "status.reason.needsTerms",
  feature_flag_off: "status.reason.featureFlagOff",
  plan_gated: "status.reason.planGated",
  market_not_open: "status.reason.marketNotOpen",
  deletion_pending: "status.reason.deletionPending",
  onboarding_incomplete: "status.reason.onboardingIncomplete",
  assistant_allowance: "status.reason.assistantAllowance",
  no_balance: "status.reason.noBalance",
  needs_review: "status.reason.needsReview",
} as const satisfies Record<Reason, MessageKey>;
