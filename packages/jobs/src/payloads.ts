import { z } from "zod";

import type { TaskId } from "./ids";

export type ClosedLeafKind =
  "uuid" | "cursor" | "iso_date" | "currency_code" | "enum" | "small_int";

const CLOSED_LEAVES = new WeakMap<object, ClosedLeafKind>();

// Source: ADR 0005 D2 (closed small-integer payload bound).
const MAX_SMALL_INT_ABS = 1_000_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

function registerLeaf<T extends z.ZodType>(schema: T, kind: ClosedLeafKind): T {
  CLOSED_LEAVES.set(schema, kind);
  return schema;
}

export function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
  );
}

/** Closed UUID leaf for job payloads (ADR 0005 D2). */
export function jobUuid() {
  return registerLeaf(z.uuid(), "uuid");
}

/** Closed opaque provider-cursor leaf for job payloads (ADR 0005 D2). */
export function jobCursor() {
  return registerLeaf(z.string().min(1).max(256), "cursor");
}

/** Closed YYYY-MM-DD calendar date leaf for job payloads (ADR 0005 D2). */
export function jobIsoDate() {
  return registerLeaf(
    z.string().regex(ISO_DATE_PATTERN).refine(isValidIsoCalendarDate, "Invalid ISO calendar date"),
    "iso_date",
  );
}

/** Closed ISO 4217 3-letter uppercase currency-code leaf for job payloads (T30, ADR 0005 D2). */
export function jobCurrencyCode() {
  return registerLeaf(z.string().regex(CURRENCY_CODE_PATTERN), "currency_code");
}

/** Closed finite enum leaf for job payloads (ADR 0005 D2). */
export function jobEnum<const T extends readonly [string, ...string[]]>(values: T) {
  return registerLeaf(z.enum(values), "enum");
}

/** Closed bounded small-integer leaf for job payloads (ADR 0005 D2). */
export function jobSmallInt(min: number, max: number) {
  if (
    !Number.isInteger(min) ||
    !Number.isInteger(max) ||
    min > max ||
    Math.abs(min) > MAX_SMALL_INT_ABS ||
    Math.abs(max) > MAX_SMALL_INT_ABS
  ) {
    throw new RangeError(
      "jobSmallInt bounds must be integers within +/- 1,000,000 with min <= max",
    );
  }
  return registerLeaf(z.number().int().min(min).max(max), "small_int");
}

function readDef(schema: unknown): Record<string, unknown> | null {
  if (typeof schema !== "object" || schema === null) return null;
  if ("def" in schema && typeof schema.def === "object" && schema.def !== null) {
    return Object.fromEntries(Object.entries(schema.def));
  }
  return null;
}

function unwrapSchema(schema: unknown): unknown {
  let current: unknown = schema;
  for (let depth = 0; depth < 8; depth += 1) {
    const def = readDef(current);
    if (def === null) break;
    const kind = def.type;
    if ((kind === "optional" || kind === "nullable" || kind === "default") && "innerType" in def) {
      current = def.innerType;
      continue;
    }
    break;
  }
  return current;
}

function inspectLeaf(path: string, schema: unknown): string[] {
  const leaf = unwrapSchema(schema);
  if (typeof leaf === "object" && leaf !== null && CLOSED_LEAVES.has(leaf)) {
    return [];
  }
  const def = readDef(leaf);
  if (def === null) {
    return [`${path}: unreadable schema leaf is forbidden in job payloads (ADR 0005 D2)`];
  }
  const kind = typeof def.type === "string" ? def.type : "unknown";
  if (kind === "enum" || kind === "literal") return [];
  if (kind === "string") {
    if (def.format === "uuid") return [];
    return [`${path}: free string is forbidden in job payloads (ADR 0005 D2)`];
  }
  if (kind === "number" || kind === "int") {
    return [`${path}: unbounded or non-integer number is forbidden in job payloads (ADR 0005 D2)`];
  }
  if (kind === "array") {
    return [`${path}: array is forbidden in job payloads (ADR 0005 D2)`];
  }
  return [`${path}: ${kind} is forbidden in job payloads (ADR 0005 D2)`];
}

/** Verifies every field of a task payload schema belongs to the closed primitive set (ADR 0005 D2). */
export function inspectPayloadSchema(schema: z.ZodType): string[] {
  const def = readDef(schema);
  if (
    def === null ||
    def.type !== "object" ||
    typeof def.shape !== "object" ||
    def.shape === null
  ) {
    return ["<root>: job payload must be a z.object of closed primitives (ADR 0005 D2)"];
  }
  const problems: string[] = [];
  for (const [key, fieldSchema] of Object.entries(def.shape)) {
    problems.push(...inspectLeaf(key, fieldSchema));
  }
  return problems;
}

/* ═══ Spine (stack lane ops) — ADR 0005 D1, D2 ═══════════════════════════════════════════════ */
const SPINE_TASK_PAYLOADS = {
  "fx.daily": z.object({
    date: jobIsoDate().optional(),
  }),
} as const;

/* ═══ Lane A — ledger & rhythm (ADR 0005 D1, D2) ═════════════════════════════════════════════ */
const postedSource = {
  transactionId: jobUuid().optional(),
  importBatchId: jobUuid().optional(),
  syncRunId: jobUuid().optional(),
};
const LANE_A_TASK_PAYLOADS = {
  "recurring.detect": z.strictObject({ spaceId: jobUuid(), ...postedSource }).refine(oneSource),
  "recurring.remind": z.object({}),
  "recurring.remind_space": z.strictObject({ spaceId: jobUuid() }),
  "analytics.rollup": z
    .strictObject({
      spaceId: jobUuid(),
      ...postedSource,
      fromMonth: jobIsoDate().optional(),
      toMonth: jobIsoDate().optional(),
    })
    .refine(
      ({ fromMonth, toMonth, transactionId, importBatchId, syncRunId }) =>
        [transactionId, importBatchId, syncRunId].filter((value) => value !== undefined).length <=
          1 &&
        ((fromMonth === undefined && toMonth === undefined) ||
          (fromMonth !== undefined &&
            toMonth !== undefined &&
            fromMonth.endsWith("-01") &&
            toMonth.endsWith("-01") &&
            fromMonth <= toMonth)),
    ),
  "rules.apply": z.strictObject({ spaceId: jobUuid(), ruleRunId: jobUuid() }),
  "ledger.detect_transfers": z
    .strictObject({ spaceId: jobUuid(), ...postedSource, to: jobCurrencyCode().optional() })
    .refine(
      ({ to, transactionId, importBatchId, syncRunId }) =>
        [to, transactionId, importBatchId, syncRunId].filter((value) => value !== undefined)
          .length === 1,
    ),
  "ledger.snapshot_balances": z.object({
    spaceId: jobUuid(),
    date: jobIsoDate(),
  }),
  "ledger.snapshot_balances_daily": z.object({}),
} as const;

/* ═══ Lane B — connections & budgets (ADR 0005 D1, D2) ═══════════════════════════════════════ */
const LANE_B_TASK_PAYLOADS = {
  "ledger.detect_duplicates": z
    .strictObject({ spaceId: jobUuid(), ...postedSource })
    .refine(oneSource),
  "notifications.dispatch": z.object({}),
  "notifications.deliver": z.strictObject({ deliveryId: jobUuid() }),
  "ledger.import_csv": z.strictObject({ importBatchId: jobUuid() }),
} as const;

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0005 D1, D2) ══════════════════════════════ */
function oneSource(value: {
  transactionId?: string | undefined;
  importBatchId?: string | undefined;
  syncRunId?: string | undefined;
}) {
  return (
    [value.transactionId, value.importBatchId, value.syncRunId].filter((id) => id !== undefined)
      .length === 1
  );
}

export const enrichmentRun = z
  .strictObject({ scope: jobCursor(), ...postedSource })
  .refine(oneSource)
  .refine(({ scope }) => /^[0-9a-f]{64}$/.test(scope));
export type EnrichmentRun = z.infer<typeof enrichmentRun>;

const LANE_C_TASK_PAYLOADS = {
  "inbox.no_match_sweep": z.object({}),
  "inbox.match": z
    .strictObject({ spaceId: jobUuid(), inboxItemId: jobUuid().optional(), ...postedSource })
    .refine(
      ({ inboxItemId, transactionId, importBatchId, syncRunId }) =>
        [inboxItemId, transactionId, importBatchId, syncRunId].filter((id) => id !== undefined)
          .length === 1,
    ),
  "inbox.ingest": z
    .strictObject({
      emailId: jobUuid().optional(),
      spaceId: jobUuid().optional(),
      inboxItemId: jobUuid().optional(),
    })
    .refine(({ emailId, spaceId, inboxItemId }) =>
      emailId === undefined
        ? spaceId !== undefined && inboxItemId !== undefined
        : spaceId === undefined && inboxItemId === undefined,
    ),
  "merchants.apply_merge": z.strictObject({ loserId: jobUuid(), winnerId: jobUuid() }),
  "merchants.re_resolve": z
    .strictObject({ merchantId: jobUuid().optional(), submissionId: jobUuid().optional() })
    .refine(
      ({ merchantId, submissionId }) => (merchantId === undefined) !== (submissionId === undefined),
    ),
  "ledger.enrich": z.strictObject({ spaceId: jobUuid(), ...postedSource }).refine(oneSource),
  "ledger.export": z.strictObject({ exportId: jobUuid() }),
  "ledger.retry_snapshots": z.object({
    date: jobIsoDate(),
  }),
  "ledger.retry_snapshots_space": z.object({
    spaceId: jobUuid(),
  }),
  "ledger.recompute_base": z.object({
    runId: jobUuid(),
    spaceId: jobUuid(),
    from: jobCurrencyCode(),
    to: jobCurrencyCode(),
  }),
  "ledger.recompute_base_account": z.object({
    runId: jobUuid(),
    accountId: jobUuid(),
  }),
} as const;

export const TASK_PAYLOADS = {
  ...SPINE_TASK_PAYLOADS,
  ...LANE_A_TASK_PAYLOADS,
  ...LANE_B_TASK_PAYLOADS,
  ...LANE_C_TASK_PAYLOADS,
} as const satisfies Record<TaskId, z.ZodType>;

export type TaskPayloadMap = {
  readonly [K in TaskId]: z.infer<(typeof TASK_PAYLOADS)[K]>;
};

export type TaskPayload<Id extends TaskId> = TaskPayloadMap[Id];
