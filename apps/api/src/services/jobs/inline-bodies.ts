import { TASK_PAYLOADS, type TaskId, type TaskTransactionMode } from "@sumdoor/jobs";
import { runFxDaily } from "../fx/jobs/daily";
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
  | AmbientInlineBody<Output>
  | ExplicitInlineBody<Output>;

type TypedInlineBody<Id extends TaskId> =
  TaskTransactionMode<Id> extends "explicit" ? ExplicitInlineBody : AmbientInlineBody;

/* ═══ Spine (stack lane ops) — ADR 0005 D1 ═══════════════════════════════════════════════════ */
const SPINE_INLINE_BODIES = {
  "fx.daily": {
    transactionMode: "ambient",
    run: (payload: unknown, ctx: AmbientJobContext) =>
      runFxDaily(TASK_PAYLOADS["fx.daily"].parse(payload), ctx),
  },
} as const;

/* ═══ Lane A — ledger & rhythm (ADR 0005 D1) ═════════════════════════════════════════════════ */
const LANE_A_INLINE_BODIES = {} as const;

/* ═══ Lane B — connections & budgets (ADR 0005 D1) ═══════════════════════════════════════════ */
const LANE_B_INLINE_BODIES = {} as const;

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0005 D1) ══════════════════════════════════ */
const LANE_C_INLINE_BODIES = {} as const;

export const INLINE_BODIES = {
  ...SPINE_INLINE_BODIES,
  ...LANE_A_INLINE_BODIES,
  ...LANE_B_INLINE_BODIES,
  ...LANE_C_INLINE_BODIES,
} as const satisfies { readonly [K in TaskId]: TypedInlineBody<K> };
