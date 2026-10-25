import { sql } from "drizzle-orm";
import type { Transaction } from "../../trpc/context";

// Source: the capabilities check of private.platform_admin (06_private_platform.sql); ADR 0009 D6.
export type PlatformCapability = "governance" | "support";

export type SuperAdminContext = {
  readonly db: Transaction;
  readonly requestId: string;
  readonly capability: PlatformCapability;
  readonly door: string;
};

type WrittenFields = Readonly<Record<string, unknown>>;

export type AuditEntry = {
  readonly targetKind: string;
  readonly targetId: string;
  readonly spaceId: string | null;
  readonly before: WrittenFields | null;
  readonly after: WrittenFields | null;
};

const auditedTransactions = new WeakSet<Transaction>();

const jsonbOf = (fields: WrittenFields | null) => (fields === null ? null : JSON.stringify(fields));

export async function auditedWrite<R>(
  ctx: SuperAdminContext,
  entry: AuditEntry,
  write: (db: Transaction) => Promise<R>,
): Promise<R> {
  const result = await write(ctx.db);
  await ctx.db.execute(sql`select private.record_platform_operation(
    ${ctx.capability}, ${ctx.door}, ${entry.targetKind}, ${entry.targetId}, ${entry.spaceId}::uuid,
    ${jsonbOf(entry.before)}::jsonb, ${jsonbOf(entry.after)}::jsonb, ${ctx.requestId})`);
  auditedTransactions.add(ctx.db);
  return result;
}

export function hasAuditedWrite(db: Transaction): boolean {
  return auditedTransactions.has(db);
}
