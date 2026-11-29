import { sql } from "drizzle-orm";
import { markAuditRecorded, type WrittenFields } from "../services/platform/audit";
import type { Transaction } from "../trpc/context";
import type { SpacePrincipal } from "./resolve-principal";

export type PrivilegedAuditContext = {
  readonly db: Transaction;
  readonly requestId: string;
  readonly door: string;
  readonly principal: SpacePrincipal;
  readonly onAfterCommit?: (callback: () => void) => void;
};

export type MutationAuditEntry = {
  readonly targetKind: string;
  readonly targetId: string;
  readonly before: WrittenFields | null;
  readonly after: WrittenFields | null;
};

const jsonbOf = (fields: WrittenFields | null) => (fields === null ? null : JSON.stringify(fields));

// Source: ADR 0009 D2 (DS-8); B05 Contracts › Audit + snapshots.
export async function afterMutation(
  ctx: PrivilegedAuditContext,
  entry: MutationAuditEntry,
): Promise<void> {
  const afterPayload: WrittenFields = {
    ...(entry.after ?? {}),
    actorUserId: ctx.principal.userId,
  };
  await ctx.db.execute(sql`select set_config('app.audit_actor_id', '', true)`);
  await ctx.db.execute(sql`select private.record_platform_operation(
    null,
    ${ctx.door},
    ${entry.targetKind},
    ${entry.targetId},
    ${ctx.principal.spaceId}::uuid,
    ${jsonbOf(entry.before)}::jsonb,
    ${jsonbOf(afterPayload)}::jsonb,
    ${ctx.requestId}
  )`);
  await ctx.db.execute(sql`select set_config('app.audit_actor_id', ${ctx.principal.userId}, true)`);
  await markAuditRecorded(ctx.db);

  const emitTelemetry = () => {
    console.info(
      JSON.stringify({
        level: "info",
        event: "API Mutation",
        door: ctx.door,
        targetKind: entry.targetKind,
        authKind: ctx.principal.kind,
        requestId: ctx.requestId,
      }),
    );
  };
  if (ctx.onAfterCommit !== undefined) {
    ctx.onAfterCommit(emitTelemetry);
  } else {
    emitTelemetry();
  }
}
