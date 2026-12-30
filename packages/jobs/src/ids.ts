/* ═══ Spine (stack lane ops) — ADR 0005 D1 ═══════════════════════════════════════════════════ */
export const SPINE_TASK_IDS = ["fx.daily"] as const;

/* ═══ Lane A — ledger & rhythm (ADR 0005 D1) ═════════════════════════════════════════════════ */
export const LANE_A_TASK_IDS = [
  "ledger.snapshot_balances",
  "ledger.snapshot_balances_daily",
  "ledger.detect_transfers",
  "rules.apply",
  "analytics.rollup",
  "recurring.detect",
  "recurring.remind",
  "recurring.remind_space",
] as const;

/* ═══ Lane B — connections & budgets (ADR 0005 D1) ═══════════════════════════════════════════ */
export const LANE_B_TASK_IDS = [
  "ledger.import_csv",
  "ledger.detect_duplicates",
  "notifications.dispatch",
  "notifications.deliver",
] as const;

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0005 D1) ══════════════════════════════════ */
export const LANE_C_TASK_IDS = [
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
] as const;

export const TASK_IDS = [
  ...SPINE_TASK_IDS,
  ...LANE_A_TASK_IDS,
  ...LANE_B_TASK_IDS,
  ...LANE_C_TASK_IDS,
] as const;

export type TaskId = (typeof TASK_IDS)[number];
