import type { z } from "zod";

import type { TaskId } from "./ids";
import { TASK_PAYLOADS } from "./payloads";

export const TRANSACTION_MODES = ["ambient", "explicit"] as const;
export type TransactionMode = (typeof TRANSACTION_MODES)[number];

export type TaskDescriptor<
  Id extends string = string,
  Schema extends z.ZodType = z.ZodType,
  Mode extends TransactionMode = TransactionMode,
> = {
  readonly id: Id;
  readonly payload: Schema;
  readonly routed: boolean;
  readonly unroutedReason?: string;
  readonly transactionMode: Mode;
  readonly usesDb: boolean;
};

/* ═══ Spine (stack lane ops) — ADR 0005 D1 ═══════════════════════════════════════════════════ */
const SPINE_TASK_DESCRIPTORS = {
  "fx.daily": {
    id: "fx.daily",
    payload: TASK_PAYLOADS["fx.daily"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
} as const;

const SPINE_ROUTED_TASKS: readonly TaskId[] = ["fx.daily"];

/* ═══ Lane A — ledger & rhythm (ADR 0005 D1) ═════════════════════════════════════════════════ */
const LANE_A_TASK_DESCRIPTORS = {
  "recurring.detect": {
    id: "recurring.detect",
    payload: TASK_PAYLOADS["recurring.detect"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "recurring.remind": {
    id: "recurring.remind",
    payload: TASK_PAYLOADS["recurring.remind"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "recurring.remind_space": {
    id: "recurring.remind_space",
    payload: TASK_PAYLOADS["recurring.remind_space"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },

  "analytics.rollup": {
    id: "analytics.rollup",
    payload: TASK_PAYLOADS["analytics.rollup"],
    routed: true,
    transactionMode: "ambient",
    usesDb: true,
  },
  "rules.apply": {
    id: "rules.apply",
    payload: TASK_PAYLOADS["rules.apply"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.detect_transfers": {
    id: "ledger.detect_transfers",
    payload: TASK_PAYLOADS["ledger.detect_transfers"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.snapshot_balances": {
    id: "ledger.snapshot_balances",
    payload: TASK_PAYLOADS["ledger.snapshot_balances"],
    routed: true,
    transactionMode: "ambient",
    usesDb: true,
  },
  "ledger.snapshot_balances_daily": {
    id: "ledger.snapshot_balances_daily",
    payload: TASK_PAYLOADS["ledger.snapshot_balances_daily"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
} as const;

const LANE_A_ROUTED_TASKS: readonly TaskId[] = [
  "ledger.snapshot_balances",
  "ledger.snapshot_balances_daily",
  "ledger.detect_transfers",
  "rules.apply",
  "analytics.rollup",
  "recurring.detect",
  "recurring.remind",
  "recurring.remind_space",
];

/* ═══ Lane B — connections & budgets (ADR 0005 D1) ═══════════════════════════════════════════ */
const LANE_B_TASK_DESCRIPTORS = {
  "ledger.detect_duplicates": {
    id: "ledger.detect_duplicates",
    payload: TASK_PAYLOADS["ledger.detect_duplicates"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "notifications.dispatch": {
    id: "notifications.dispatch",
    payload: TASK_PAYLOADS["notifications.dispatch"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "notifications.deliver": {
    id: "notifications.deliver",
    payload: TASK_PAYLOADS["notifications.deliver"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.import_csv": {
    id: "ledger.import_csv",
    payload: TASK_PAYLOADS["ledger.import_csv"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
} as const;

const LANE_B_ROUTED_TASKS: readonly TaskId[] = [
  "ledger.import_csv",
  "ledger.detect_duplicates",
  "notifications.dispatch",
  "notifications.deliver",
];

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0005 D1) ══════════════════════════════════ */
const LANE_C_TASK_DESCRIPTORS = {
  "inbox.ingest": {
    id: "inbox.ingest",
    payload: TASK_PAYLOADS["inbox.ingest"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "inbox.no_match_sweep": {
    id: "inbox.no_match_sweep",
    payload: TASK_PAYLOADS["inbox.no_match_sweep"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "inbox.match": {
    id: "inbox.match",
    payload: TASK_PAYLOADS["inbox.match"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "merchants.apply_merge": {
    id: "merchants.apply_merge",
    payload: TASK_PAYLOADS["merchants.apply_merge"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "merchants.re_resolve": {
    id: "merchants.re_resolve",
    payload: TASK_PAYLOADS["merchants.re_resolve"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.enrich": {
    id: "ledger.enrich",
    payload: TASK_PAYLOADS["ledger.enrich"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.export": {
    id: "ledger.export",
    payload: TASK_PAYLOADS["ledger.export"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.retry_snapshots": {
    id: "ledger.retry_snapshots",
    payload: TASK_PAYLOADS["ledger.retry_snapshots"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.retry_snapshots_space": {
    id: "ledger.retry_snapshots_space",
    payload: TASK_PAYLOADS["ledger.retry_snapshots_space"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.recompute_base": {
    id: "ledger.recompute_base",
    payload: TASK_PAYLOADS["ledger.recompute_base"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
  "ledger.recompute_base_account": {
    id: "ledger.recompute_base_account",
    payload: TASK_PAYLOADS["ledger.recompute_base_account"],
    routed: true,
    transactionMode: "explicit",
    usesDb: true,
  },
} as const;

const LANE_C_ROUTED_TASKS: readonly TaskId[] = [
  "ledger.retry_snapshots",
  "ledger.retry_snapshots_space",
  "ledger.recompute_base",
  "ledger.recompute_base_account",
  "ledger.export",
  "ledger.enrich",
  "merchants.apply_merge",
  "merchants.re_resolve",
  "inbox.ingest",
  "inbox.match",
  "inbox.no_match_sweep",
];

export const TASK_DESCRIPTORS = {
  ...SPINE_TASK_DESCRIPTORS,
  ...LANE_A_TASK_DESCRIPTORS,
  ...LANE_B_TASK_DESCRIPTORS,
  ...LANE_C_TASK_DESCRIPTORS,
} as const satisfies Record<TaskId, TaskDescriptor<TaskId>>;

export const ROUTED_TASKS: ReadonlySet<TaskId> = new Set<TaskId>([
  ...SPINE_ROUTED_TASKS,
  ...LANE_A_ROUTED_TASKS,
  ...LANE_B_ROUTED_TASKS,
  ...LANE_C_ROUTED_TASKS,
]);

export type TaskTransactionMode<Id extends TaskId> =
  (typeof TASK_DESCRIPTORS)[Id]["transactionMode"];

/** Verifies every descriptor matches its key and explains any unrouted DB-touching task (ADR 0005 D1). */
export function validateTaskDescriptors(
  descriptors: Readonly<Record<string, TaskDescriptor>>,
): string[] {
  const problems: string[] = [];
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (descriptor.id !== key) {
      problems.push(`${key}: descriptor.id "${descriptor.id}" does not match key`);
    }
    if (!descriptor.routed && (descriptor.unroutedReason ?? "").trim() === "") {
      problems.push(`${key}: unrouted task must carry a non-empty unroutedReason (ADR 0005 D1)`);
    }
  }
  return problems;
}
