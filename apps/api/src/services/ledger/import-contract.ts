import { createHash } from "node:crypto";

import type { ImportBatchRow } from "@sumdoor/db/queries/import-batches";
import { IMPORT_BATCH_STATUSES } from "@sumdoor/db/vocabularies";
import { batchMapping, CURRENCY_REASONS, INVALID_ROW_CODES, signages } from "@sumdoor/import";
import { z } from "zod";

export const IMPORT_DURATION_SECONDS = 300;
const IMPORT_STALE_SECONDS = IMPORT_DURATION_SECONDS + 30;
export const RANGE_BYTES = 1024 * 1024;
export const FILE_BYTES = 5 * RANGE_BYTES;
export const MAX_CSV_BASE64_LENGTH = Math.ceil(FILE_BYTES / 3) * 4;
export const READ_FILE = "imports.readFile";

export function importStatus(
  batch: Pick<ImportBatchRow, "status" | "startedAt">,
  production = process.env.NODE_ENV === "production",
  now = Date.now(),
) {
  if (
    production &&
    batch.status === "running" &&
    batch.startedAt &&
    now - Date.parse(batch.startedAt) >= IMPORT_STALE_SECONDS * 1000
  )
    return "failed";
  return batch.status;
}

export function fileHash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export const RANGE_INPUT = z.strictObject({
  batchId: z.guid(),
  offset: z.int().nonnegative().lt(FILE_BYTES),
  length: z.int().positive().max(RANGE_BYTES),
});
export const RANGE_OUTPUT = z.strictObject({
  file: z.string().max(Math.ceil(RANGE_BYTES / 3) * 4),
  nextOffset: z.int().positive().max(FILE_BYTES).nullable(),
});

const file = z.string().max(MAX_CSV_BASE64_LENGTH);
const mapping = batchMapping.partial({ header_line: true, encoding: true, delimiter: true });
const signage = z.enum(signages);
const target = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  accountId: z.guid().nullable(),
});
const options = { mapping: mapping.optional(), signage: signage.optional() };
export const PROPOSE = z.strictObject({ file, mapping: options.mapping });
export const CREATE = z.strictObject({
  file,
  mapping,
  signage: options.signage,
  targets: z.array(target).min(1),
});
export const BATCH = z.strictObject({ id: z.guid(), ...options });
export const PROPOSAL = z.discriminatedUnion("state", [
  z.object({ state: z.literal("empty") }),
  z.object({
    state: z.literal("ready"),
    data: z.object({
      header: z.array(z.string()),
      mapping: batchMapping.nullable(),
      source: z.string().nullable(),
      currencies: z.array(z.string()).nullable(),
    }),
  }),
]);

export const IMPORT_ROW = z.strictObject({
  line: z.int().positive(),
  bookedDate: z.iso.date(),
  description: z.string(),
  counterparty: z.string().nullable(),
  amountMinor: z.int(),
  currency: z.string(),
  originalAmountMinor: z.int().optional(),
  originalCurrency: z.string().optional(),
});
export const PREVIEW = z.object({
  state: z.literal("ready"),
  data: z.object({
    status: z.enum(IMPORT_BATCH_STATUSES),
    row_count: z.int(),
    invalid_row_count: z.int(),
    rows: IMPORT_ROW.array(),
    invalid: z.array(z.object({ line: z.int(), reason: z.enum(INVALID_ROW_CODES) })),
    mapping: batchMapping,
    source: z.string(),
    signage,
    signageNeedsChoice: z.boolean(),
    choices: z.array(z.enum(["date_format", "decimal_separator", "signage"])),
    duplicateCount: z.int(),
    omitted: z.array(z.object({ reason: z.enum(CURRENCY_REASONS), count: z.int() })),
  }),
});
export const CREATED = z.object({
  batches: z.array(
    z.object({ id: z.guid(), accountId: z.guid(), currency: z.string(), preview: PREVIEW }),
  ),
});
