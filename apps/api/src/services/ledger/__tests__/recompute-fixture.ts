import { baseCurrencyRuns } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { type ChildOutcome, type ChildSpec, TASK_PAYLOADS } from "@sumdoor/jobs";
import { eq } from "drizzle-orm";

import type { Transaction } from "../../../trpc/context";
import { jobContextIn } from "../../fx/__tests__/fx-store";
import { run as rollup } from "../../insights/jobs/rollup";
import type { ExplicitJobContext, JobLogEntry } from "../../jobs/context";
import { run as detectTransfers } from "../jobs/detect-transfers";
import { run as runRecomputeAccount } from "../jobs/recompute-base-account";
import { insertRow, mintAccount, mintSpace } from "./snapshot-fixture";

export type ChildBody = typeof runRecomputeAccount;

export type RecomputeSwitch = { readonly from: string; readonly to: string };

export function switchOf(spaceId: string, codes: RecomputeSwitch, runId = crypto.randomUUID()) {
  return { runId, spaceId, ...codes };
}

export async function childOutcome(
  child: ChildSpec,
  ctx: ExplicitJobContext,
  body: ChildBody = runRecomputeAccount,
): Promise<ChildOutcome> {
  const { entityId } = child;
  try {
    if (child.id === "analytics.rollup") {
      const input = TASK_PAYLOADS["analytics.rollup"].parse(child.payload);
      const output = await ctx.withTransaction((db, recordEvents) =>
        rollup(input, { ...ctx, db, recordEvents }),
      );
      return { entityId, ok: true, output, runId: "run_child" };
    }
    if (child.id === "ledger.detect_transfers") {
      const output = await detectTransfers(
        TASK_PAYLOADS["ledger.detect_transfers"].parse(child.payload),
        ctx,
      );
      return { entityId, ok: true, output, runId: "run_child" };
    }
    const payload = TASK_PAYLOADS["ledger.recompute_base_account"].parse(child.payload);
    return { entityId, ok: true, output: await body(payload, ctx), runId: "run_child" };
  } catch (error) {
    return { entityId, ok: false, error: String(error) };
  }
}

export function summaryOf(outcomes: readonly ChildOutcome[]) {
  const failedEntityIds = outcomes.filter(({ ok }) => !ok).map(({ entityId }) => entityId);
  return { outcomes, failedEntityIds };
}

export type RecomputeRun = {
  readonly ctx: ExplicitJobContext;
  readonly events: Array<readonly [string, DomainEvent]>;
  readonly childKeys: Array<string | undefined>;
  readonly logs: JobLogEntry[];
};

export function recomputeRunIn(
  tx: Transaction,
  role: "sumdoor_jobs" | "sumdoor_service",
  options: {
    readonly failing?: readonly string[];
    readonly beforeEnd?: () => Promise<void>;
  } = {},
): RecomputeRun {
  const events: RecomputeRun["events"] = [];
  const childKeys: RecomputeRun["childKeys"] = [];
  const logs: JobLogEntry[] = [];
  const ctx: ExplicitJobContext = jobContextIn(tx, role, {
    correlationId: "run_recompute",
    recordEvents: (spaceId, recorded) => {
      events.push(...recorded.map((event) => [spaceId, event] as const));
    },
    triggerTask: async (taskId) => {
      throw new Error(`the recompute starts no other task, and it started ${taskId}`);
    },
    triggerChildrenAndWait: async (children) => {
      const outcomes: ChildOutcome[] = [];
      for (const child of children) {
        childKeys.push(child.idempotencyKey);
        outcomes.push(
          options.failing?.includes(child.entityId)
            ? { entityId: child.entityId, ok: false, error: "planted" }
            : await childOutcome(child, ctx),
        );
      }
      await options.beforeEnd?.();
      return summaryOf(outcomes);
    },
    log: { info: (entry) => logs.push(entry), error: (entry) => logs.push(entry) },
  });
  return { ctx, events, childKeys, logs };
}

export async function mintSpaceWithAccount(db: Db, baseCurrency: string, currency: string) {
  const { userId, spaceId } = await mintSpace(db, baseCurrency);
  const accountId = await mintAccount(db, spaceId, currency);
  return { userId, spaceId, accountId, currency };
}

export type MintedAccount = Awaited<ReturnType<typeof mintSpaceWithAccount>>;

export function atParity(baseCurrency: string, baseAmountMinor: number, fxRateDate: string) {
  return { baseAmountMinor, baseCurrency, fxRate: "1.0000000000", fxRateDate };
}

export async function insertInBase(
  db: Db,
  { spaceId, accountId, currency }: Omit<MintedAccount, "userId">,
  row: Partial<Parameters<typeof insertRow>[1]> & { readonly amountMinor?: number } = {},
): Promise<string> {
  const { bookedDate = "2026-10-30", amountMinor = -1000 } = row;
  return insertRow(db, {
    spaceId,
    accountId,
    currency,
    ...atParity(currency, amountMinor, row.authorizedDate ?? bookedDate ?? "2026-10-30"),
    ...row,
    bookedDate,
    amountMinor,
  });
}

export { storedBaseCurrencyCode as baseCurrencyOf } from "../../access/read-contracts";

export async function storedRun(db: Db, runId: string) {
  const [row] = await db
    .select({
      from: baseCurrencyRuns.fromCurrency,
      to: baseCurrencyRuns.toCurrency,
      status: baseCurrencyRuns.status,
      rowsTotal: baseCurrencyRuns.rowsTotal,
      rowsRecomputed: baseCurrencyRuns.rowsRecomputed,
    })
    .from(baseCurrencyRuns)
    .where(eq(baseCurrencyRuns.id, runId));
  return row;
}
