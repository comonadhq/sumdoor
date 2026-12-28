import type { PlatformCapability } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import type { EmitAfterCommit } from "../../api/emit-committed";
import type { EntryDoor, Transaction } from "../../trpc/context";
import type { SpaceEvents } from "../emission";

export type SuperAdminContext = {
  readonly db: Transaction;
  readonly requestId: string;
  readonly capability: PlatformCapability;
  readonly door: string;
  readonly entryDoor: EntryDoor;
  readonly emitAfterCommit: EmitAfterCommit;
};

export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [field: string]: JsonValue };

export type WrittenFields = { readonly [field: string]: JsonValue };

export type AuditEntry = {
  readonly targetKind: string;
  readonly targetId: string;
  readonly spaceId: string | null;
  readonly before: WrittenFields | null;
  readonly after: WrittenFields | null;
};

const tuplesAtLastAudit = new WeakMap<Transaction, number>();

const jsonbOf = (fields: WrittenFields | null) => (fields === null ? null : JSON.stringify(fields));

async function tuplesWritten(db: Transaction): Promise<number> {
  const [row] = await db.execute(sql`select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::int
    as written from pg_stat_xact_user_tables`);
  if (typeof row?.written !== "number") throw new Error("pg_stat_xact_user_tables gave no count");
  return row.written;
}

export async function openAuditCount(db: Transaction): Promise<void> {
  tuplesAtLastAudit.set(db, await tuplesWritten(db));
}

export async function markAuditRecorded(db: Transaction): Promise<void> {
  tuplesAtLastAudit.set(db, await tuplesWritten(db));
}

export async function hasUnauditedWrite(db: Transaction): Promise<boolean> {
  const atLastAudit = tuplesAtLastAudit.get(db);
  if (atLastAudit === undefined) throw new Error("the transaction has no open audit count");
  return (await tuplesWritten(db)) !== atLastAudit;
}

const hasEventFor = (spaceId: string, reached: readonly SpaceEvents[]) =>
  reached.some((space) => space.spaceId === spaceId && space.events.length > 0);

export async function auditedWrite<R>(
  ctx: SuperAdminContext,
  entry: AuditEntry,
  write: (db: Transaction) => Promise<R>,
  spaceEventsOf: (result: R) => readonly SpaceEvents[],
): Promise<R> {
  if (await hasUnauditedWrite(ctx.db)) {
    throw new Error(`auditedWrite ${ctx.door}: an earlier write of the door left no audit row`);
  }
  const result = await write(ctx.db);
  const reached = spaceEventsOf(result);
  if (entry.spaceId !== null && !hasEventFor(entry.spaceId, reached)) {
    throw new Error(`auditedWrite ${ctx.door}: the write gave no event for the Space it reaches`);
  }
  const [record] = await ctx.db.execute(sql`select private.record_platform_operation(
    ${ctx.capability}, ${ctx.door}, ${entry.targetKind}, ${entry.targetId}, ${entry.spaceId}::uuid,
    ${jsonbOf(entry.before)}::jsonb, ${jsonbOf(entry.after)}::jsonb, ${ctx.requestId}) as id`);
  const [audit] = await ctx.db.execute(sql`select id from private.platform_audit
    where id = ${record?.id}::uuid and door = ${ctx.door} and request_id = ${ctx.requestId}`);
  if (!audit) throw new Error(`auditedWrite ${ctx.door}: missing audit row`);
  tuplesAtLastAudit.set(ctx.db, await tuplesWritten(ctx.db));
  for (const { spaceId, events } of reached) {
    ctx.emitAfterCommit(
      { actorKind: "platform", spaceId, door: ctx.entryDoor, correlationId: ctx.requestId },
      events,
    );
  }
  return result;
}
