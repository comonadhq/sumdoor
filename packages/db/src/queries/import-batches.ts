import { desc, eq, isNull, type SQL, sql } from "drizzle-orm";

import { accounts, importBatches } from "../schema";
import {
  IMPORT_BATCH_SIGNAGES,
  IMPORT_BATCH_SOURCES,
  IMPORT_BATCH_STATUSES,
  type ImportBatchSignage,
  type ImportBatchSource,
  type ImportBatchStatus,
} from "../vocabularies";
import type { Db } from "./db";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/;
const NON_BLANK_PATTERN = /\S/;
const MAX_INT4 = 2_147_483_647;

const SOURCE_SET = new Set<string>(IMPORT_BATCH_SOURCES);
const SIGNAGE_SET = new Set<string>(IMPORT_BATCH_SIGNAGES);
const STATUS_SET = new Set<string>(IMPORT_BATCH_STATUSES);

export type ImportBatchesQueryErrorCode =
  | "invalid_space_id"
  | "invalid_import_batch_id"
  | "invalid_account_id"
  | "invalid_input"
  | "invalid_patch";

export class ImportBatchesQueryError extends RangeError {
  override readonly name = "ImportBatchesQueryError";

  constructor(
    readonly code: ImportBatchesQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type ImportBatchRow = typeof importBatches.$inferSelect;

export type ListImportBatchesOptions = {
  readonly accountId?: string;
  readonly status?: ImportBatchStatus;
};

export type CreateImportBatchInput = {
  readonly id?: string;
  readonly accountId: string;
  readonly source: ImportBatchSource;
  readonly filePath?: string | null;
  readonly fileSha256: string;
  readonly mapping?: Readonly<Record<string, unknown>>;
  readonly signage: ImportBatchSignage;
  readonly status?: ImportBatchStatus;
};

export type UpdateImportBatchPatch = {
  readonly filePath?: string | null;
  readonly mapping?: Readonly<Record<string, unknown>>;
  readonly signage?: ImportBatchSignage;
  readonly rowCount?: number;
  readonly invalidRows?: readonly unknown[];
  readonly status?: ImportBatchStatus;
  readonly undoneAt?: string | null;
  readonly supersededFromDate?: string | null;
};

const UPDATABLE_BATCH_KEY_MAP = {
  filePath: true,
  mapping: true,
  signage: true,
  rowCount: true,
  invalidRows: true,
  status: true,
  undoneAt: true,
  supersededFromDate: true,
} as const satisfies Record<keyof UpdateImportBatchPatch, true>;
const UPDATABLE_BATCH_KEYS = new Set<string>(Object.keys(UPDATABLE_BATCH_KEY_MAP));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainJsonObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return typeof value.toJSON !== "function";
}

function assertUuid(value: unknown, code: ImportBatchesQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new ImportBatchesQueryError(code, `import batches query: ${label} must be a UUID`);
  }
  return value.toLowerCase();
}

function isCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function assertNullableCalendarDate(
  value: unknown,
  code: ImportBatchesQueryErrorCode,
  label: string,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !isCalendarDate(value)) {
    throw new ImportBatchesQueryError(
      code,
      `import batches query: ${label} must be a valid YYYY-MM-DD calendar date or null`,
    );
  }
  return value;
}

function assertNullableTimestamp(
  value: unknown,
  code: ImportBatchesQueryErrorCode,
  label: string,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new ImportBatchesQueryError(
      code,
      `import batches query: ${label} must be a valid timestamp with timezone or null`,
    );
  }
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (match === null) {
    throw new ImportBatchesQueryError(
      code,
      `import batches query: ${label} must be a valid timestamp with timezone or null`,
    );
  }
  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7];
  const tzRaw = match[8];
  const tzSign = match[9];
  const tzHourRaw = match[10];
  const tzMinRaw = match[11] ?? "00";
  const tzHour = tzHourRaw === undefined ? 0 : Number(tzHourRaw);
  const tzMin = Number(tzMinRaw);
  const normalizedTz = tzRaw === "Z" ? "Z" : `${tzSign}${tzHourRaw}:${tzMinRaw}`;
  const normalizedIso = `${datePart}T${match[4]}:${match[5]}:${match[6]}${frac === undefined ? "" : `.${frac.slice(0, 3)}`}${normalizedTz}`;
  if (
    !isCalendarDate(datePart) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 15 ||
    tzMin > 59 ||
    Number.isNaN(Date.parse(normalizedIso))
  ) {
    throw new ImportBatchesQueryError(
      code,
      `import batches query: ${label} must be a valid timestamp with timezone or null`,
    );
  }
  return value;
}

function assertSource(value: unknown): ImportBatchSource {
  if (typeof value !== "string" || !SOURCE_SET.has(value)) {
    throw new ImportBatchesQueryError("invalid_input", "import batches query: unknown source");
  }
  for (const source of IMPORT_BATCH_SOURCES) {
    if (source === value) return source;
  }
  throw new ImportBatchesQueryError("invalid_input", "import batches query: unknown source");
}

function assertSignage(value: unknown, code: ImportBatchesQueryErrorCode): ImportBatchSignage {
  if (typeof value !== "string" || !SIGNAGE_SET.has(value)) {
    throw new ImportBatchesQueryError(code, "import batches query: unknown signage");
  }
  for (const signage of IMPORT_BATCH_SIGNAGES) {
    if (signage === value) return signage;
  }
  throw new ImportBatchesQueryError(code, "import batches query: unknown signage");
}

function assertStatus(value: unknown, code: ImportBatchesQueryErrorCode): ImportBatchStatus {
  if (typeof value !== "string" || !STATUS_SET.has(value)) {
    throw new ImportBatchesQueryError(code, "import batches query: unknown status");
  }
  for (const status of IMPORT_BATCH_STATUSES) {
    if (status === value) return status;
  }
  throw new ImportBatchesQueryError(code, "import batches query: unknown status");
}

function assertSha256(value: unknown): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new ImportBatchesQueryError(
      "invalid_input",
      "import batches query: fileSha256 must be 64 lowercase hexadecimal characters",
    );
  }
  return value;
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertStrictJsonValue(
  value: unknown,
  code: ImportBatchesQueryErrorCode,
  label: string,
  seen: Set<object>,
): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ImportBatchesQueryError(
        code,
        `import batches query: ${label} must contain only finite JSON numbers`,
      );
    }
    return;
  }
  if (typeof value === "string") {
    if (value.includes("\u0000") || hasUnpairedSurrogate(value)) {
      throw new ImportBatchesQueryError(
        code,
        `import batches query: ${label} must not contain NUL characters or unpaired UTF-16 surrogates`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      typeof Reflect.get(value, "toJSON") === "function" ||
      Object.getOwnPropertySymbols(value).length > 0 ||
      Object.keys(value).length !== value.length
    ) {
      throw new ImportBatchesQueryError(
        code,
        `import batches query: ${label} arrays must be plain dense JSON arrays`,
      );
    }
    if (seen.has(value)) {
      throw new ImportBatchesQueryError(
        code,
        `import batches query: ${label} must not contain circular references`,
      );
    }
    seen.add(value);
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) {
        throw new ImportBatchesQueryError(
          code,
          `import batches query: ${label} must not contain sparse array holes`,
        );
      }
      assertStrictJsonValue(value[i], code, label, seen);
    }
    seen.delete(value);
    return;
  }
  if (isPlainJsonObject(value)) {
    if (seen.has(value)) {
      throw new ImportBatchesQueryError(
        code,
        `import batches query: ${label} must not contain circular references`,
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new ImportBatchesQueryError(
        code,
        `import batches query: ${label} must not contain symbol properties`,
      );
    }
    seen.add(value);
    for (const key of Object.keys(value)) {
      if (key.includes("\u0000") || hasUnpairedSurrogate(key)) {
        throw new ImportBatchesQueryError(
          code,
          `import batches query: ${label} keys must not contain NUL characters or unpaired UTF-16 surrogates`,
        );
      }
      assertStrictJsonValue(value[key], code, label, seen);
    }
    seen.delete(value);
    return;
  }
  throw new ImportBatchesQueryError(
    code,
    `import batches query: ${label} must be a strict JSON value`,
  );
}

function assertJsonObject(
  value: unknown,
  code: ImportBatchesQueryErrorCode,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isPlainJsonObject(value)) {
    throw new ImportBatchesQueryError(
      code,
      `import batches query: ${label} must be a plain JSON object`,
    );
  }
  assertStrictJsonValue(value, code, label, new Set<object>());
  return value;
}

function assertJsonArray(
  value: unknown,
  code: ImportBatchesQueryErrorCode,
  label: string,
): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new ImportBatchesQueryError(code, `import batches query: ${label} must be a JSON array`);
  }
  assertStrictJsonValue(value, code, label, new Set<object>());
  return value;
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

export function validateImportMappingWrite(
  spaceId: unknown,
  batchId: unknown,
  mapping: unknown,
  signage: unknown,
) {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validBatchId = assertUuid(batchId, "invalid_import_batch_id", "batchId");
  const validMapping = assertJsonObject(mapping, "invalid_input", "mapping");
  if (Object.keys(validMapping).length === 0) {
    throw new ImportBatchesQueryError("invalid_input", "import batches query: mapping is empty");
  }
  return {
    spaceId: validSpaceId,
    batchId: validBatchId,
    mapping: validMapping,
    signage: assertSignage(signage, "invalid_input"),
  };
}

/** Lists Import batches of one Space ordered by creation time and id descending. */
export async function listImportBatches(
  db: Db,
  spaceId: string,
  options: ListImportBatchesOptions = {},
): Promise<readonly ImportBatchRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(options)) {
    throw new ImportBatchesQueryError(
      "invalid_input",
      "import batches query: options must be an object",
    );
  }
  const conditions: [SQL, ...SQL[]] = [eq(importBatches.spaceId, validSpaceId)];
  if (options.accountId !== undefined) {
    conditions.push(
      eq(importBatches.accountId, assertUuid(options.accountId, "invalid_account_id", "accountId")),
    );
  }
  if (options.status !== undefined) {
    conditions.push(eq(importBatches.status, assertStatus(options.status, "invalid_input")));
  }

  return db
    .select()
    .from(importBatches)
    .where(combineAnd(conditions))
    .orderBy(desc(importBatches.createdAt), desc(importBatches.id));
}

/** Reads one Import batch of a Space by id, or returns null when absent or in another Space. */
export async function getImportBatchById(
  db: Db,
  spaceId: string,
  importBatchId: string,
): Promise<ImportBatchRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validBatchId = assertUuid(importBatchId, "invalid_import_batch_id", "importBatchId");
  const [row] = await db
    .select()
    .from(importBatches)
    .where(
      combineAnd([eq(importBatches.spaceId, validSpaceId), eq(importBatches.id, validBatchId)]),
    )
    .limit(1);
  return row ?? null;
}

/** Finds an active completed (not undone) Import batch matching an Account and file SHA-256 in one Space. */
export async function findCompletedImportBatchBySha256(
  db: Db,
  spaceId: string,
  accountId: string,
  fileSha256: string,
): Promise<ImportBatchRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAccountId = assertUuid(accountId, "invalid_account_id", "accountId");
  const validSha256 = assertSha256(fileSha256);

  const [row] = await db
    .select()
    .from(importBatches)
    .where(
      combineAnd([
        eq(importBatches.spaceId, validSpaceId),
        eq(importBatches.accountId, validAccountId),
        eq(importBatches.fileSha256, validSha256),
        eq(importBatches.status, "completed"),
        isNull(importBatches.undoneAt),
      ]),
    )
    .orderBy(desc(importBatches.createdAt), desc(importBatches.id))
    .limit(1);
  return row ?? null;
}

/** Creates an Import batch targeting one Account of a Space, returning null when the Account is absent or foreign. */
export async function createImportBatch(
  db: Db,
  spaceId: string,
  input: CreateImportBatchInput,
): Promise<ImportBatchRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(input)) {
    throw new ImportBatchesQueryError(
      "invalid_input",
      "import batches query: input must be an object",
    );
  }
  const validId =
    input.id === undefined ? undefined : assertUuid(input.id, "invalid_import_batch_id", "id");
  const validAccountId = assertUuid(input.accountId, "invalid_account_id", "accountId");
  const validSource = assertSource(input.source);
  const validFilePath =
    input.filePath === undefined || input.filePath === null ? null : input.filePath;
  if (
    validFilePath !== null &&
    (typeof validFilePath !== "string" || !NON_BLANK_PATTERN.test(validFilePath))
  ) {
    throw new ImportBatchesQueryError(
      "invalid_input",
      "import batches query: filePath must be a non-blank string or null",
    );
  }
  const validFileSha256 = assertSha256(input.fileSha256);
  const validMapping =
    input.mapping === undefined ? {} : assertJsonObject(input.mapping, "invalid_input", "mapping");
  const validSignage = assertSignage(input.signage, "invalid_input");
  const validStatus =
    input.status === undefined ? "pending" : assertStatus(input.status, "invalid_input");

  return db.transaction(async (tx) => {
    const [account] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(combineAnd([eq(accounts.spaceId, validSpaceId), eq(accounts.id, validAccountId)]))
      .for("share")
      .limit(1);
    if (account === undefined) {
      return null;
    }

    const id = validId ?? crypto.randomUUID();
    await tx.execute(sql`
      insert into ${importBatches}
        (id, space_id, account_id, source, file_path, file_sha256, mapping, signage, status)
      values
        (${id}, ${validSpaceId}, ${validAccountId}, ${validSource}, ${validFilePath},
         ${validFileSha256}, ${JSON.stringify(validMapping)}::jsonb, ${validSignage}, ${validStatus})
    `);
    const created = await getImportBatchById(tx, validSpaceId, id);
    if (created === null) {
      throw new Error("import batches query: expected inserted import batch row");
    }
    return created;
  });
}

/** Updates mutable lifecycle, mapping, undo, or cutover fields of one Import batch under a row lock. */
export async function updateImportBatch(
  db: Db,
  spaceId: string,
  importBatchId: string,
  patch: UpdateImportBatchPatch,
): Promise<ImportBatchRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validBatchId = assertUuid(importBatchId, "invalid_import_batch_id", "importBatchId");
  if (!isRecord(patch)) {
    throw new ImportBatchesQueryError(
      "invalid_patch",
      "import batches query: patch must be an object",
    );
  }
  for (const key of Object.keys(patch)) {
    if (!UPDATABLE_BATCH_KEYS.has(key)) {
      throw new ImportBatchesQueryError(
        "invalid_patch",
        `import batches query: field "${key}" cannot be updated`,
      );
    }
  }

  const updates: {
    filePath?: string | null;
    mapping?: Readonly<Record<string, unknown>>;
    signage?: ImportBatchSignage;
    rowCount?: number;
    invalidRows?: readonly unknown[];
    status?: ImportBatchStatus;
    undoneAt?: string | null;
    supersededFromDate?: string | null;
  } = {};

  if (patch.filePath !== undefined) {
    if (
      patch.filePath !== null &&
      (typeof patch.filePath !== "string" || !NON_BLANK_PATTERN.test(patch.filePath))
    ) {
      throw new ImportBatchesQueryError(
        "invalid_patch",
        "import batches query: filePath must be a non-blank string or null",
      );
    }
    updates.filePath = patch.filePath;
  }
  if (patch.mapping !== undefined) {
    updates.mapping = assertJsonObject(patch.mapping, "invalid_patch", "mapping");
  }
  if (patch.signage !== undefined) {
    updates.signage = assertSignage(patch.signage, "invalid_patch");
  }
  if (patch.rowCount !== undefined) {
    if (
      typeof patch.rowCount !== "number" ||
      !Number.isSafeInteger(patch.rowCount) ||
      patch.rowCount < 0 ||
      patch.rowCount > MAX_INT4
    ) {
      throw new ImportBatchesQueryError(
        "invalid_patch",
        "import batches query: rowCount must be an integer between 0 and 2147483647",
      );
    }
    updates.rowCount = patch.rowCount;
  }
  if (patch.invalidRows !== undefined) {
    updates.invalidRows = assertJsonArray(patch.invalidRows, "invalid_patch", "invalidRows");
  }
  if (patch.status !== undefined) {
    updates.status = assertStatus(patch.status, "invalid_patch");
  }
  if (patch.undoneAt !== undefined) {
    updates.undoneAt = assertNullableTimestamp(patch.undoneAt, "invalid_patch", "undoneAt");
  }
  if (patch.supersededFromDate !== undefined) {
    updates.supersededFromDate = assertNullableCalendarDate(
      patch.supersededFromDate,
      "invalid_patch",
      "supersededFromDate",
    );
  }

  if (Object.keys(updates).length === 0) {
    throw new ImportBatchesQueryError(
      "invalid_patch",
      "import batches query: patch must specify at least one updatable field",
    );
  }

  return db.transaction(async (tx) => {
    const predicate = combineAnd([
      eq(importBatches.spaceId, validSpaceId),
      eq(importBatches.id, validBatchId),
    ]);
    const [existing] = await tx
      .select()
      .from(importBatches)
      .where(predicate)
      .for("update")
      .limit(1);
    if (existing === undefined) {
      return null;
    }

    const [updated] = await tx.update(importBatches).set(updates).where(predicate).returning();
    if (updated === undefined) {
      throw new Error("import batches query: expected updated import batch row");
    }
    return updated;
  });
}
