import { TASK_PAYLOADS, type TaskId, type TaskTransactionMode } from "@sumdoor/jobs";

import { runFxDaily } from "../fx/jobs/daily";
import { run as runRecomputeBase } from "../ledger/jobs/recompute-base";
import { run as runRecomputeBaseAccount } from "../ledger/jobs/recompute-base-account";
import { run as runRetrySnapshots } from "../ledger/jobs/retry-snapshots";
import { run as runRetrySnapshotsSpace } from "../ledger/jobs/retry-snapshots-space";
import type { AmbientJobContext, ExplicitJobContext } from "./context";

export type AmbientInlineBody<Output = unknown> = {
  readonly transactionMode: "ambient";
  readonly run: (payload: unknown, ctx: AmbientJobContext) => Promise<Output>;
};

export type ExplicitInlineBody<Output = unknown> = {
  readonly transactionMode: "explicit";
  readonly run: (payload: unknown, ctx: ExplicitJobContext) => Promise<Output>;
};

export type InlineBodyEntry<Output = unknown> =
  AmbientInlineBody<Output> | ExplicitInlineBody<Output>;

type TypedInlineBody<Id extends TaskId> =
  TaskTransactionMode<Id> extends "explicit" ? ExplicitInlineBody : AmbientInlineBody;

/* ═══ Spine (stack lane ops) — ADR 0005 D1 ═══════════════════════════════════════════════════ */
const SPINE_INLINE_BODIES = {
  "fx.daily": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runFxDaily(TASK_PAYLOADS["fx.daily"].parse(payload), ctx),
  },
} as const;

import { run as applyRule } from "../enrichment/jobs/apply";
/* ═══ Lane A — ledger & rhythm (ADR 0005 D1) ═════════════════════════════════════════════════ */
import { run as rollup } from "../insights/jobs/rollup";
import { run as detectTransfers } from "../ledger/jobs/detect-transfers";
import { run as snapshotBalances } from "../ledger/jobs/snapshot-balances";
import { run as snapshotBalancesDaily } from "../ledger/jobs/snapshot-balances-daily";
import { detectRecurring, remind, remindSpace } from "../recurring/jobs";
const LANE_A_INLINE_BODIES = {
  "recurring.detect": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      detectRecurring(TASK_PAYLOADS["recurring.detect"].parse(payload), ctx),
  },
  "recurring.remind": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      remind(TASK_PAYLOADS["recurring.remind"].parse(payload), ctx),
  },
  "recurring.remind_space": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      remindSpace(TASK_PAYLOADS["recurring.remind_space"].parse(payload), ctx),
  },

  "analytics.rollup": {
    transactionMode: "ambient",
    run: (payload: unknown, ctx: AmbientJobContext) =>
      rollup(TASK_PAYLOADS["analytics.rollup"].parse(payload), ctx),
  },
  "rules.apply": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      applyRule(TASK_PAYLOADS["rules.apply"].parse(payload), ctx),
  },
  "ledger.detect_transfers": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      detectTransfers(TASK_PAYLOADS["ledger.detect_transfers"].parse(payload), ctx),
  },
  "ledger.snapshot_balances": {
    transactionMode: "ambient",
    run: (payload: unknown, ctx: AmbientJobContext) =>
      snapshotBalances(TASK_PAYLOADS["ledger.snapshot_balances"].parse(payload), ctx),
  },
  "ledger.snapshot_balances_daily": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      snapshotBalancesDaily(TASK_PAYLOADS["ledger.snapshot_balances_daily"].parse(payload), ctx),
  },
} as const;

/* ═══ Lane B — connections & budgets (ADR 0005 D1) ═══════════════════════════════════════════ */
import { run as detectDuplicates } from "../ledger/jobs/detect-duplicates";
import { run as importCsv } from "../ledger/jobs/import-csv";
import { deliver, dispatch } from "../notifications/jobs";

const LANE_B_INLINE_BODIES = {
  "ledger.detect_duplicates": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      detectDuplicates(TASK_PAYLOADS["ledger.detect_duplicates"].parse(payload), ctx),
  },
  "notifications.dispatch": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      dispatch(TASK_PAYLOADS["notifications.dispatch"].parse(payload), ctx),
  },
  "notifications.deliver": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      deliver(TASK_PAYLOADS["notifications.deliver"].parse(payload), ctx),
  },
  "ledger.import_csv": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      importCsv(TASK_PAYLOADS["ledger.import_csv"].parse(payload), ctx),
  },
} as const;

import { run as runIngest } from "../inbox/jobs/ingest";
/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0005 D1) ══════════════════════════════════ */
import { run as runMatch } from "../inbox/jobs/match";
import { run as runNoMatchSweep } from "../inbox/jobs/no-match-sweep";
import { run as runExport } from "../ledger/jobs/export";
import { resolveDecision, runInline, runMerge } from "./enrichment";

const LANE_C_INLINE_BODIES = {
  "inbox.ingest": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runIngest(TASK_PAYLOADS["inbox.ingest"].parse(payload), ctx),
  },
  "inbox.no_match_sweep": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runNoMatchSweep(TASK_PAYLOADS["inbox.no_match_sweep"].parse(payload), ctx),
  },
  "inbox.match": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runMatch(TASK_PAYLOADS["inbox.match"].parse(payload), ctx),
  },
  "merchants.apply_merge": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runMerge(TASK_PAYLOADS["merchants.apply_merge"].parse(payload), ctx),
  },
  "merchants.re_resolve": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      resolveDecision(TASK_PAYLOADS["merchants.re_resolve"].parse(payload), ctx),
  },
  "ledger.enrich": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runInline(TASK_PAYLOADS["ledger.enrich"].parse(payload), ctx),
  },
  "ledger.export": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runExport(TASK_PAYLOADS["ledger.export"].parse(payload), ctx),
  },
  "ledger.retry_snapshots": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runRetrySnapshots(TASK_PAYLOADS["ledger.retry_snapshots"].parse(payload), ctx),
  },
  "ledger.retry_snapshots_space": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runRetrySnapshotsSpace(TASK_PAYLOADS["ledger.retry_snapshots_space"].parse(payload), ctx),
  },
  "ledger.recompute_base": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runRecomputeBase(TASK_PAYLOADS["ledger.recompute_base"].parse(payload), ctx),
  },
  "ledger.recompute_base_account": {
    transactionMode: "explicit",
    run: (payload: unknown, ctx: ExplicitJobContext) =>
      runRecomputeBaseAccount(TASK_PAYLOADS["ledger.recompute_base_account"].parse(payload), ctx),
  },
} as const;

export const INLINE_BODIES = {
  ...SPINE_INLINE_BODIES,
  ...LANE_A_INLINE_BODIES,
  ...LANE_B_INLINE_BODIES,
  ...LANE_C_INLINE_BODIES,
} as const satisfies { readonly [K in TaskId]: TypedInlineBody<K> };
