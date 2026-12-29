import { z } from "zod";

export const REALTIME_TABLES = [
  "activities",
  "spaces",
  "sync_runs",
  "base_currency_runs",
  "merchants",
  "inbox_items",
  "match_suggestions",
  "inbox_blocklist",
] as const;
export type RealtimeTable = (typeof REALTIME_TABLES)[number];

export const REALTIME_OPS = ["INSERT", "UPDATE", "DELETE"] as const;
export type RealtimeOp = (typeof REALTIME_OPS)[number];

const REALTIME_TABLE_SCHEMA = z.enum(REALTIME_TABLES);
const REALTIME_OP_SCHEMA = z.enum(REALTIME_OPS);

const RECORD_SCHEMA = z.record(z.string(), z.unknown());

const BROADCAST_CHANGES_PAYLOAD = z.object({
  table: REALTIME_TABLE_SCHEMA,
  operation: REALTIME_OP_SCHEMA,
  record: RECORD_SCHEMA.nullable().optional(),
  old_record: RECORD_SCHEMA.nullable().optional(),
  id: z.string().min(1).optional(),
});

const MERCHANT_TAKEDOWN = z.object({
  event: z.literal("merchant.taken_down"),
  payload: z.object({ merchantId: z.guid(), lifted: z.boolean() }),
});

const COMPACT_PAYLOAD = z.object({
  table: REALTIME_TABLE_SCHEMA,
  op: REALTIME_OP_SCHEMA,
  id: z.string().min(1),
  record: RECORD_SCHEMA.optional(),
});

export type SpaceBroadcastEvent = {
  readonly table: RealtimeTable;
  readonly op: RealtimeOp;
  readonly id: string;
  readonly record?: Readonly<Record<string, unknown>>;
};

export function spaceChannelTopic(spaceId: string): `space:${string}` {
  return `space:${spaceId}`;
}

function extractRecordId(
  record: Readonly<Record<string, unknown>> | null | undefined,
): string | undefined {
  if (record === null || record === undefined) return undefined;
  const raw = record.id;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

export function parseSpaceBroadcastEvent(raw: unknown): SpaceBroadcastEvent | null {
  const takedown = MERCHANT_TAKEDOWN.safeParse(raw);
  if (takedown.success) {
    const record = takedown.data.payload;
    return { table: "merchants", op: "UPDATE", id: record.merchantId, record };
  }
  const payload = typeof raw === "object" && raw !== null && "payload" in raw ? raw.payload : raw;

  const compact = COMPACT_PAYLOAD.safeParse(payload);
  if (compact.success) {
    const { table, op, id, record } = compact.data;
    return record === undefined ? { table, op, id } : { table, op, id, record };
  }

  const changes = BROADCAST_CHANGES_PAYLOAD.safeParse(payload);
  if (!changes.success) return null;

  const { table, operation, record, old_record, id: topId } = changes.data;
  const resolvedId = extractRecordId(record) ?? extractRecordId(old_record) ?? topId;
  if (resolvedId === undefined) return null;

  const activeRecord = record ?? old_record ?? undefined;
  return activeRecord === undefined
    ? { table, op: operation, id: resolvedId }
    : { table, op: operation, id: resolvedId, record: activeRecord };
}
