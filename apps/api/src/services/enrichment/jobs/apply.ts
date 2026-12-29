import type { Db } from "@sumdoor/db/queries/db";
import { failRuleRun, runWhere } from "@sumdoor/db/queries/rules";
import { ruleRuns } from "@sumdoor/db/schema";
import type { TaskPayload } from "@sumdoor/jobs";

import { ActivityConsumerFailureError, dispatchConsumers, type DomainEvent } from "../../emission";
import type { ExplicitJobContext } from "../../jobs/context";
import { deferredNotices, emitNotice } from "../../notifications/events";

type Payload = TaskPayload<"rules.apply">;
export const RULE_PROCEDURE = "rules.run";
async function delivery(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select({
      id: ruleRuns.id,
      spaceId: ruleRuns.spaceId,
      ruleId: ruleRuns.ruleId,
      status: ruleRuns.status,
      appliedIds: ruleRuns.appliedIds,
      actionCodes: ruleRuns.actionCodes,
      affectedCount: ruleRuns.affectedCount,
    })
    .from(ruleRuns)
    .where(runWhere(spaceId, id));
  return row;
}
type CommittedRun = NonNullable<Awaited<ReturnType<typeof delivery>>>;
export function ruleEnvelope(row: CommittedRun) {
  return { spaceId: row.spaceId, correlationId: row.id, actorKind: "system", door: "job" } as const;
}
export function appliedEvent(row: CommittedRun): DomainEvent {
  const ruleRunId = row.id;
  return {
    event: "rule.applied",
    keyParts: [ruleRunId],
    payload: {
      ruleId: row.ruleId,
      ruleRunId,
      affectedIds: row.appliedIds,
      actions: row.actionCodes,
    },
    undo: row.affectedCount ? { ruleRunId } : null,
  };
}
export async function endUnfinishedRun<T extends Db>(
  { spaceId, ruleRunId }: Payload,
  ctx: ExplicitJobContext<T>,
  reason: "execution_failed" | "cancelled" | "aborted" = "execution_failed",
) {
  await ctx.withTransaction((db) => failRuleRun(db, spaceId, ruleRunId, reason));
}
export async function run<T extends Db>(payload: Payload, ctx: ExplicitJobContext<T>) {
  const { spaceId, ruleRunId } = payload;
  try {
    ctx.signal.throwIfAborted();
    const status = await ctx.withTransaction(async (db) => {
      const [row] = await db
        .select({ status: ruleRuns.status })
        .from(ruleRuns)
        .where(runWhere(spaceId, ruleRunId))
        .for("update");
      if (!row) throw new Error("Missing Rule run");
      if (row.status === "pending")
        await db.update(ruleRuns).set({ status: "running" }).where(runWhere(spaceId, ruleRunId));
      return row.status;
    });
    if (status === "failed") return;
    ctx.signal.throwIfAborted();
    if (status !== "completed") await ctx.callApi(RULE_PROCEDURE, payload);
    ctx.signal.throwIfAborted();
    const row = await ctx.withTransaction((db) => delivery(db, spaceId, ruleRunId));
    if (row?.status === "failed") return;
    if (row?.status !== "completed") throw new Error("Unfinished Rule run");
    const envelope = ruleEnvelope(row);
    const events = [appliedEvent(row)];
    const notices = deferredNotices(envelope, events);
    if (notices.length)
      await ctx.withTransaction(async (db) => {
        for (const notice of notices) await emitNotice(db, notice);
      });
    const failures = await dispatchConsumers(envelope, events, {
      transact: (work) => ctx.withTransaction((db) => work(db)),
      log: ctx.log,
      triggerChildrenAndWait: ctx.triggerChildrenAndWait,
    });
    if (failures.length) throw new ActivityConsumerFailureError(failures);
    return { ruleRunId };
  } catch (error) {
    await endUnfinishedRun(payload, ctx, ctx.signal.aborted ? "aborted" : "execution_failed");
    throw error;
  }
}
