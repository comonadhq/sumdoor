import type { PlatformCapability } from "@sumdoor/db";
import { sql } from "drizzle-orm";
import type { Transaction } from "../../trpc/context";

export type SuperAdminContext = {
  readonly db: Transaction;
  readonly requestId: string;
  readonly capability: PlatformCapability;
  readonly door: string;
};

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [field: string]: JsonValue };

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

export async function auditedWrite<R>(
  ctx: SuperAdminContext,
  entry: AuditEntry,
  write: (db: Transaction) => Promise<R>,
): Promise<R> {
  if (await hasUnauditedWrite(ctx.db)) {
    throw new Error(`auditedWrite ${ctx.door}: an earlier write of the door left no audit row`);
  }
  const result = await write(ctx.db);
  await ctx.db.execute(sql`select private.record_platform_operation(
    ${ctx.capability}, ${ctx.door}, ${entry.targetKind}, ${entry.targetId}, ${entry.spaceId}::uuid,
    ${jsonbOf(entry.before)}::jsonb, ${jsonbOf(entry.after)}::jsonb, ${ctx.requestId})`);
  tuplesAtLastAudit.set(ctx.db, await tuplesWritten(ctx.db));
  return result;
}
