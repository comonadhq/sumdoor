import type { attachments, transactionSplits } from "../schema";
import { ATTACHMENT_KINDS, type AttachmentKind, FLOW_TYPES, type FlowType } from "../vocabularies";

/** JSON value allowed in Activity payloads and undo objects (ADR 0006 D6). */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

/** Domain event returned by a mutation query for post-commit Activity emission (ADR 0006 D6). */
export type DomainEvent = {
  readonly event: string;
  readonly keyParts: readonly [string, ...string[]];
  readonly payload: JsonObject;
  readonly undo?: JsonObject | null;
  readonly groupId?: string | null;
};

export type TransactionDiffEntry = {
  readonly field: string;
  readonly old: JsonValue;
  readonly new: JsonValue;
};

export type TransactionSplitSnapshot = Readonly<
  Pick<
    typeof transactionSplits.$inferSelect,
    "id" | "amountMinor" | "currency" | "categoryId" | "flowType" | "note"
  >
>;

export type TransactionAttachmentSnapshot = Readonly<
  Pick<typeof attachments.$inferSelect, "id" | "path" | "kind">
>;

export type TransactionUpdatedColumnsUndo = {
  readonly before: JsonObject;
  readonly after: JsonObject;
};

export type TransactionUpdatedSplitsUndo = {
  readonly before: readonly TransactionSplitSnapshot[];
  readonly after: readonly TransactionSplitSnapshot[];
};

export type TransactionUpdatedTagsUndo =
  | {
      readonly op: "set";
      readonly before: readonly string[];
      readonly after: readonly string[];
    }
  | {
      readonly op: "detach";
      readonly tagIds: readonly [string, ...string[]];
    }
  | {
      readonly op: "attach";
      readonly tagIds: readonly [string, ...string[]];
    };

const ATTACHMENT_REMOVAL_DOOR = "transactions_detach";

export type TransactionUpdatedAttachmentsUndo = {
  readonly door?: typeof ATTACHMENT_REMOVAL_DOOR;
  readonly remove: readonly [TransactionAttachmentSnapshot, ...TransactionAttachmentSnapshot[]];
};

type TransactionUpdatedUndoFacets =
  | {
      readonly columns: TransactionUpdatedColumnsUndo;
      readonly splits?: TransactionUpdatedSplitsUndo;
      readonly tags?: TransactionUpdatedTagsUndo;
      readonly attachments?: TransactionUpdatedAttachmentsUndo;
    }
  | {
      readonly columns?: TransactionUpdatedColumnsUndo;
      readonly splits: TransactionUpdatedSplitsUndo;
      readonly tags?: TransactionUpdatedTagsUndo;
      readonly attachments?: TransactionUpdatedAttachmentsUndo;
    }
  | {
      readonly columns?: TransactionUpdatedColumnsUndo;
      readonly splits?: TransactionUpdatedSplitsUndo;
      readonly tags: TransactionUpdatedTagsUndo;
      readonly attachments?: TransactionUpdatedAttachmentsUndo;
    }
  | {
      readonly columns?: TransactionUpdatedColumnsUndo;
      readonly splits?: TransactionUpdatedSplitsUndo;
      readonly tags?: TransactionUpdatedTagsUndo;
      readonly attachments: TransactionUpdatedAttachmentsUndo;
    };

export type TransactionUpdatedUndoInput = {
  readonly transactionId: string;
} & TransactionUpdatedUndoFacets;

export type EventsJoinErrorCode =
  "invalid_input" | "invalid_transaction_event" | "conflicting_group_id";

export class EventsJoinError extends RangeError {
  override readonly name = "EventsJoinError";

  constructor(
    readonly code: EventsJoinErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const FLOW_TYPE_SET = new Set<string>(FLOW_TYPES);
const ATTACHMENT_KIND_SET = new Set<string>(ATTACHMENT_KINDS);

const CORE_PAYLOAD_KEY_MAP = {
  transactionId: true,
  diff: true,
  lockedFields: true,
} as const;
const CORE_PAYLOAD_KEYS = new Set<string>(Object.keys(CORE_PAYLOAD_KEY_MAP));

const DIFF_ENTRY_KEY_MAP = {
  field: true,
  old: true,
  new: true,
} as const satisfies Record<keyof TransactionDiffEntry, true>;
const DIFF_ENTRY_KEYS = new Set<string>(Object.keys(DIFF_ENTRY_KEY_MAP));

const BUILDER_UNDO_KEY_MAP = {
  transactionId: true,
  columns: true,
  splits: true,
  tags: true,
  attachments: true,
} as const satisfies Record<keyof TransactionUpdatedUndoInput, true>;
const BUILDER_UNDO_ALLOWED_KEYS = new Set<string>(Object.keys(BUILDER_UNDO_KEY_MAP));

const UNDO_ALLOWED_KEYS = new Set<string>(["op", ...Object.keys(BUILDER_UNDO_KEY_MAP)]);

const COLUMNS_UNDO_KEY_MAP = {
  before: true,
  after: true,
} as const satisfies Record<keyof TransactionUpdatedColumnsUndo, true>;
const COLUMNS_UNDO_KEYS = new Set<string>(Object.keys(COLUMNS_UNDO_KEY_MAP));

const SPLITS_UNDO_KEY_MAP = {
  before: true,
  after: true,
} as const satisfies Record<keyof TransactionUpdatedSplitsUndo, true>;
const SPLITS_UNDO_KEYS = new Set<string>(Object.keys(SPLITS_UNDO_KEY_MAP));

const SPLIT_SNAPSHOT_KEY_MAP = {
  id: true,
  amountMinor: true,
  currency: true,
  categoryId: true,
  flowType: true,
  note: true,
} as const satisfies Record<keyof TransactionSplitSnapshot, true>;
const SPLIT_SNAPSHOT_KEYS = new Set<string>(Object.keys(SPLIT_SNAPSHOT_KEY_MAP));

type TagsSetUndo = Extract<TransactionUpdatedTagsUndo, { readonly op: "set" }>;
type TagsDeltaUndo = Extract<TransactionUpdatedTagsUndo, { readonly op: "detach" }>;

const TAGS_SET_KEY_MAP = {
  op: true,
  before: true,
  after: true,
} as const satisfies Record<keyof TagsSetUndo, true>;
const TAGS_SET_KEYS = new Set<string>(Object.keys(TAGS_SET_KEY_MAP));

const TAGS_DELTA_KEY_MAP = {
  op: true,
  tagIds: true,
} as const satisfies Record<keyof TagsDeltaUndo, true>;
const TAGS_DELTA_KEYS = new Set<string>(Object.keys(TAGS_DELTA_KEY_MAP));

const ATTACHMENTS_UNDO_KEY_MAP = {
  door: true,
  remove: true,
} as const satisfies Record<keyof TransactionUpdatedAttachmentsUndo, true>;
const ATTACHMENTS_UNDO_KEYS = new Set<string>(Object.keys(ATTACHMENTS_UNDO_KEY_MAP));

const ATTACHMENT_SNAPSHOT_KEY_MAP = {
  id: true,
  path: true,
  kind: true,
} as const satisfies Record<keyof TransactionAttachmentSnapshot, true>;
const ATTACHMENT_SNAPSHOT_KEYS = new Set<string>(Object.keys(ATTACHMENT_SNAPSHOT_KEY_MAP));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function assertValidJsonString(value: unknown, label: string, requireNonBlank: boolean): string {
  if (typeof value !== "string") {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must be a string`,
    );
  }
  if (value.includes("\u0000") || hasUnpairedSurrogate(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must not contain NUL characters or unpaired UTF-16 surrogates`,
    );
  }
  if (requireNonBlank && value.trim() === "") {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must be a non-empty string`,
    );
  }
  return value;
}

function assertAllowedKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: unexpected property "${key}" in ${label}`,
      );
    }
  }
}

function validateAndCloneJsonValue(value: unknown, label: string, seen: Set<object>): JsonValue {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} must contain only finite JSON numbers`,
      );
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "string") {
    return assertValidJsonString(value, label, false);
  }
  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      typeof Reflect.get(value, "toJSON") === "function" ||
      Object.getOwnPropertySymbols(value).length > 0 ||
      Object.keys(value).length !== value.length
    ) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} arrays must be plain dense JSON arrays`,
      );
    }
    if (seen.has(value)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} must not contain circular references`,
      );
    }
    seen.add(value);
    const cloned: JsonValue[] = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) {
        seen.delete(value);
        throw new EventsJoinError(
          "invalid_transaction_event",
          `events join: ${label} must not contain sparse array holes`,
        );
      }
      cloned.push(validateAndCloneJsonValue(value[i], label, seen));
    }
    seen.delete(value);
    return cloned;
  }
  if (isRecord(value)) {
    const proto = Object.getPrototypeOf(value);
    if (
      (proto !== Object.prototype && proto !== null) ||
      typeof value.toJSON === "function" ||
      Object.getOwnPropertySymbols(value).length > 0
    ) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} must contain only plain JSON objects`,
      );
    }
    if (seen.has(value)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} must not contain circular references`,
      );
    }
    seen.add(value);
    const cloned: Record<string, JsonValue> = {};
    for (const key of Object.keys(value)) {
      if (key === "__proto__") {
        seen.delete(value);
        throw new EventsJoinError(
          "invalid_transaction_event",
          `events join: ${label} must not contain "__proto__" keys`,
        );
      }
      assertValidJsonString(key, `${label} key`, false);
      cloned[key] = validateAndCloneJsonValue(value[key], `${label}.${key}`, seen);
    }
    seen.delete(value);
    return cloned;
  }
  throw new EventsJoinError(
    "invalid_transaction_event",
    `events join: ${label} must be a strict JSON value`,
  );
}

function validateAndCloneJsonObject(value: unknown, label: string): JsonObject {
  if (!isRecord(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must be an object`,
    );
  }
  const cloned = validateAndCloneJsonValue(value, label, new Set<object>());
  if (!isRecord(cloned)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must be an object`,
    );
  }
  return cloned;
}

function jsonDeepEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      const av = a[i];
      const bv = b[i];
      if (av === undefined || bv === undefined || !jsonDeepEqual(av, bv)) {
        return false;
      }
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.hasOwn(b, key)) {
      return false;
    }
    const av = a[key];
    const bv = b[key];
    if (av === undefined || bv === undefined || !jsonDeepEqual(av, bv)) {
      return false;
    }
  }
  return true;
}

function parseStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must be a string array`,
    );
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} must not contain sparse holes`,
      );
    }
    out.push(assertValidJsonString(value[i], `${label}[${i}]`, true));
  }
  return out;
}

function parseNonEmptyStringArray(value: unknown, label: string): readonly [string, ...string[]] {
  const items = parseStringArray(value, label);
  const [first, ...rest] = items;
  if (first === undefined) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must not be empty`,
    );
  }
  return [first, ...rest];
}

function isJsonStringArray(value: JsonValue): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function parseFlowType(value: unknown): FlowType | null {
  if (value === null) return null;
  if (typeof value !== "string" || !FLOW_TYPE_SET.has(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: split snapshot flowType must be a valid FlowType or null",
    );
  }
  for (const flowType of FLOW_TYPES) {
    if (flowType === value) return flowType;
  }
  throw new EventsJoinError(
    "invalid_transaction_event",
    "events join: split snapshot flowType must be a valid FlowType or null",
  );
}

function parseAttachmentKind(value: unknown): AttachmentKind {
  if (typeof value !== "string" || !ATTACHMENT_KIND_SET.has(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: attachment snapshot kind must be a valid AttachmentKind",
    );
  }
  for (const kind of ATTACHMENT_KINDS) {
    if (kind === value) return kind;
  }
  throw new EventsJoinError(
    "invalid_transaction_event",
    "events join: attachment snapshot kind must be a valid AttachmentKind",
  );
}

function parseSplitSnapshot(value: unknown): TransactionSplitSnapshot {
  if (!isRecord(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: split snapshot must be an object",
    );
  }
  assertAllowedKeys(value, SPLIT_SNAPSHOT_KEYS, "undo.splits snapshot");
  const id = assertValidJsonString(value.id, "split.id", true);
  if (typeof value.amountMinor !== "number" || !Number.isSafeInteger(value.amountMinor)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: split.amountMinor must be a safe integer",
    );
  }
  const currency = assertValidJsonString(value.currency, "split.currency", true);
  const categoryId =
    value.categoryId === null
      ? null
      : assertValidJsonString(value.categoryId, "split.categoryId", true);
  const flowType = parseFlowType(value.flowType);
  const note = value.note === null ? null : assertValidJsonString(value.note, "split.note", false);
  return {
    id,
    amountMinor: Object.is(value.amountMinor, -0) ? 0 : value.amountMinor,
    currency,
    categoryId,
    flowType,
    note,
  };
}

function parseSplitSnapshotArray(
  value: unknown,
  label: string,
): readonly TransactionSplitSnapshot[] {
  if (!Array.isArray(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      `events join: ${label} must be a split snapshot array`,
    );
  }
  const out: TransactionSplitSnapshot[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: ${label} must not contain sparse holes`,
      );
    }
    out.push(parseSplitSnapshot(value[i]));
  }
  return out;
}

function parseAttachmentSnapshot(value: unknown): TransactionAttachmentSnapshot {
  if (!isRecord(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: attachment snapshot must be an object",
    );
  }
  assertAllowedKeys(value, ATTACHMENT_SNAPSHOT_KEYS, "undo.attachments snapshot");
  const id = assertValidJsonString(value.id, "attachment.id", true);
  const path = assertValidJsonString(value.path, "attachment.path", true);
  const kind = parseAttachmentKind(value.kind);
  return { id, path, kind };
}

function parseAttachmentSnapshotNonEmptyArray(
  value: unknown,
): readonly [TransactionAttachmentSnapshot, ...TransactionAttachmentSnapshot[]] {
  if (!Array.isArray(value)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.attachments.remove must be an array",
    );
  }
  const out: TransactionAttachmentSnapshot[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated undo.attachments.remove must not contain sparse holes",
      );
    }
    out.push(parseAttachmentSnapshot(value[i]));
  }
  const [first, ...rest] = out;
  if (first === undefined) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.attachments.remove must not be empty",
    );
  }
  return [first, ...rest];
}

function parseColumnsUndo(raw: unknown): TransactionUpdatedColumnsUndo {
  if (!isRecord(raw)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.columns must be an object",
    );
  }
  assertAllowedKeys(raw, COLUMNS_UNDO_KEYS, "undo.columns");
  const before = validateAndCloneJsonObject(raw.before, "undo.columns.before");
  const after = validateAndCloneJsonObject(raw.after, "undo.columns.after");
  const beforeKeys = Object.keys(before);
  const afterKeys = Object.keys(after);
  if (beforeKeys.length === 0) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.columns must contain at least one column",
    );
  }
  if (
    beforeKeys.length !== afterKeys.length ||
    !beforeKeys.every((key) => Object.hasOwn(after, key))
  ) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.columns before and after must hold the same keys",
    );
  }
  return { before, after };
}

function parseSplitsUndo(raw: unknown): TransactionUpdatedSplitsUndo {
  if (!isRecord(raw)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.splits must be an object",
    );
  }
  assertAllowedKeys(raw, SPLITS_UNDO_KEYS, "undo.splits");
  return {
    before: parseSplitSnapshotArray(raw.before, "undo.splits.before"),
    after: parseSplitSnapshotArray(raw.after, "undo.splits.after"),
  };
}

function parseTagsUndo(raw: unknown): TransactionUpdatedTagsUndo {
  if (!isRecord(raw) || typeof raw.op !== "string") {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.tags must be an object with op",
    );
  }
  switch (raw.op) {
    case "set":
      assertAllowedKeys(raw, TAGS_SET_KEYS, "undo.tags");
      return {
        op: "set",
        before: parseStringArray(raw.before, "undo.tags.before"),
        after: parseStringArray(raw.after, "undo.tags.after"),
      };
    case "detach":
      assertAllowedKeys(raw, TAGS_DELTA_KEYS, "undo.tags");
      return {
        op: "detach",
        tagIds: parseNonEmptyStringArray(raw.tagIds, "undo.tags.tagIds"),
      };
    case "attach":
      assertAllowedKeys(raw, TAGS_DELTA_KEYS, "undo.tags");
      return {
        op: "attach",
        tagIds: parseNonEmptyStringArray(raw.tagIds, "undo.tags.tagIds"),
      };
    default:
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: unsupported transaction.updated undo.tags op "${raw.op}"`,
      );
  }
}

function parseAttachmentsUndo(raw: unknown): TransactionUpdatedAttachmentsUndo {
  if (!isRecord(raw)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.attachments must be an object",
    );
  }
  assertAllowedKeys(raw, ATTACHMENTS_UNDO_KEYS, "undo.attachments");
  if (raw.door !== undefined && raw.door !== ATTACHMENT_REMOVAL_DOOR) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: invalid Attachment removal Door",
    );
  }
  return { remove: parseAttachmentSnapshotNonEmptyArray(raw.remove) };
}

function buildValidatedUndoInput(
  transactionId: string,
  facets: {
    readonly columns: TransactionUpdatedColumnsUndo | undefined;
    readonly splits: TransactionUpdatedSplitsUndo | undefined;
    readonly tags: TransactionUpdatedTagsUndo | undefined;
    readonly attachments: TransactionUpdatedAttachmentsUndo | undefined;
  },
): TransactionUpdatedUndoInput {
  if (facets.columns !== undefined) {
    return {
      transactionId,
      columns: facets.columns,
      ...(facets.splits === undefined ? {} : { splits: facets.splits }),
      ...(facets.tags === undefined ? {} : { tags: facets.tags }),
      ...(facets.attachments === undefined ? {} : { attachments: facets.attachments }),
    };
  }
  if (facets.splits !== undefined) {
    return {
      transactionId,
      splits: facets.splits,
      ...(facets.tags === undefined ? {} : { tags: facets.tags }),
      ...(facets.attachments === undefined ? {} : { attachments: facets.attachments }),
    };
  }
  if (facets.tags !== undefined) {
    return {
      transactionId,
      tags: facets.tags,
      ...(facets.attachments === undefined ? {} : { attachments: facets.attachments }),
    };
  }
  if (facets.attachments !== undefined) {
    return {
      transactionId,
      attachments: facets.attachments,
    };
  }
  throw new EventsJoinError(
    "invalid_transaction_event",
    "events join: transaction.updated undo must contain at least one undo facet",
  );
}

function parseTransactionUpdatedUndo(
  raw: unknown,
  expectedTransactionId: string,
): TransactionUpdatedUndoInput | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!isRecord(raw)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      'events join: transaction.updated undo must be an object with op "transaction.revert"',
    );
  }
  assertAllowedKeys(raw, UNDO_ALLOWED_KEYS, "undo");
  if (raw.op !== "transaction.revert") {
    throw new EventsJoinError(
      "invalid_transaction_event",
      'events join: transaction.updated undo must have op "transaction.revert"',
    );
  }
  if (raw.transactionId !== expectedTransactionId) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.transactionId must match payload.transactionId",
    );
  }

  return buildValidatedUndoInput(expectedTransactionId, {
    columns: raw.columns === undefined ? undefined : parseColumnsUndo(raw.columns),
    splits: raw.splits === undefined ? undefined : parseSplitsUndo(raw.splits),
    tags: raw.tags === undefined ? undefined : parseTagsUndo(raw.tags),
    attachments: raw.attachments === undefined ? undefined : parseAttachmentsUndo(raw.attachments),
  });
}

function parseGroupId(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }
  return assertValidJsonString(value, "groupId", true);
}

function parseDiffEntries(
  rawDiff: unknown,
): readonly [TransactionDiffEntry, ...TransactionDiffEntry[]] {
  if (!Array.isArray(rawDiff)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated payload.diff must be an array",
    );
  }
  const diff: TransactionDiffEntry[] = [];
  for (let i = 0; i < rawDiff.length; i += 1) {
    if (!Object.hasOwn(rawDiff, i)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated payload.diff must not contain sparse holes",
      );
    }
    const item = rawDiff[i];
    if (!isRecord(item)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: every transaction.updated diff entry must be an object",
      );
    }
    assertAllowedKeys(item, DIFF_ENTRY_KEYS, `payload.diff[${i}]`);
    if (!Object.hasOwn(item, "old") || !Object.hasOwn(item, "new")) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: every transaction.updated diff entry must carry field, old, and new",
      );
    }
    const field = assertValidJsonString(item.field, `payload.diff[${i}].field`, true);
    const oldValue = validateAndCloneJsonValue(
      item.old,
      `payload.diff[${i}].old`,
      new Set<object>(),
    );
    const newValue = validateAndCloneJsonValue(
      item.new,
      `payload.diff[${i}].new`,
      new Set<object>(),
    );
    diff.push({ field, old: oldValue, new: newValue });
  }
  const [first, ...rest] = diff;
  if (first === undefined) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated payload.diff must not be empty",
    );
  }
  return [first, ...rest];
}

function cloneSplitSnapshot(item: TransactionSplitSnapshot): JsonObject {
  return {
    id: item.id,
    amountMinor: item.amountMinor,
    currency: item.currency,
    categoryId: item.categoryId,
    flowType: item.flowType,
    note: item.note,
  };
}

function cloneAttachmentSnapshot(item: TransactionAttachmentSnapshot): JsonObject {
  return {
    id: item.id,
    path: item.path,
    kind: item.kind,
  };
}

function serializeTransactionUpdatedUndo(input: TransactionUpdatedUndoInput): JsonObject {
  const result: Record<string, JsonValue> = {
    op: "transaction.revert",
    transactionId: input.transactionId,
  };
  if (input.columns !== undefined) {
    result.columns = {
      before: validateAndCloneJsonObject(input.columns.before, "undo.columns.before"),
      after: validateAndCloneJsonObject(input.columns.after, "undo.columns.after"),
    };
  }
  if (input.splits !== undefined) {
    result.splits = {
      before: input.splits.before.map(cloneSplitSnapshot),
      after: input.splits.after.map(cloneSplitSnapshot),
    };
  }
  if (input.tags !== undefined) {
    switch (input.tags.op) {
      case "set":
        result.tags = {
          op: "set",
          before: [...input.tags.before],
          after: [...input.tags.after],
        };
        break;
      case "detach":
        result.tags = {
          op: "detach",
          tagIds: [...input.tags.tagIds],
        };
        break;
      case "attach":
        result.tags = {
          op: "attach",
          tagIds: [...input.tags.tagIds],
        };
        break;
      default: {
        const exhaustive: never = input.tags;
        throw new Error(`unexpected transaction tags undo op: ${String(exhaustive)}`);
      }
    }
  }
  if (input.attachments !== undefined) {
    result.attachments = {
      door: ATTACHMENT_REMOVAL_DOOR,
      remove: input.attachments.remove.map(cloneAttachmentSnapshot),
    };
  }
  return result;
}

function buildNormalizedTransactionUpdatedEvent(params: {
  readonly transactionId: string;
  readonly diff: readonly [TransactionDiffEntry, ...TransactionDiffEntry[]];
  readonly lockedFields: readonly string[];
  readonly extraPayload: JsonObject;
  readonly undo: TransactionUpdatedUndoInput | null;
  readonly groupId: string | null | undefined;
}): DomainEvent {
  const payload: Record<string, JsonValue> = {
    ...validateAndCloneJsonObject(params.extraPayload, "payload"),
    transactionId: params.transactionId,
    diff: params.diff.map((entry) => ({
      field: entry.field,
      old: validateAndCloneJsonValue(entry.old, "diff.old", new Set<object>()),
      new: validateAndCloneJsonValue(entry.new, "diff.new", new Set<object>()),
    })),
    lockedFields: [...params.lockedFields],
  };
  return {
    event: "transaction.updated",
    keyParts: [params.transactionId],
    payload,
    undo: params.undo === null ? null : serializeTransactionUpdatedUndo(params.undo),
    ...(params.groupId === undefined ? {} : { groupId: params.groupId }),
  };
}

/** Builds one `transaction.updated` DomainEvent with a structured diff and nullable reverse-diff undo (ADR 0006 D6). */
export function buildTransactionUpdatedEvent(params: {
  readonly transactionId: string;
  readonly diff: readonly [TransactionDiffEntry, ...TransactionDiffEntry[]];
  readonly lockedFields: readonly string[];
  readonly undo: TransactionUpdatedUndoInput | null;
  readonly groupId?: string | null;
}): DomainEvent {
  if (!isRecord(params)) {
    throw new EventsJoinError("invalid_input", "events join: params must be an object");
  }
  const transactionId = assertValidJsonString(params.transactionId, "transactionId", true);
  const diff = parseDiffEntries(params.diff);
  const lockedFields = parseStringArray(params.lockedFields, "lockedFields");
  const groupId = parseGroupId(params.groupId);
  let validatedUndo: TransactionUpdatedUndoInput | null = null;
  if (params.undo !== null) {
    if (!isRecord(params.undo)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated undo must be an object or null",
      );
    }
    assertAllowedKeys(params.undo, BUILDER_UNDO_ALLOWED_KEYS, "undo");
    if (params.undo.transactionId !== transactionId) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated undo.transactionId must match transactionId",
      );
    }
    validatedUndo = buildValidatedUndoInput(transactionId, {
      columns:
        params.undo.columns === undefined ? undefined : parseColumnsUndo(params.undo.columns),
      splits: params.undo.splits === undefined ? undefined : parseSplitsUndo(params.undo.splits),
      tags: params.undo.tags === undefined ? undefined : parseTagsUndo(params.undo.tags),
      attachments:
        params.undo.attachments === undefined
          ? undefined
          : parseAttachmentsUndo(params.undo.attachments),
    });
  }
  return buildNormalizedTransactionUpdatedEvent({
    transactionId,
    diff,
    lockedFields,
    extraPayload: {},
    undo: validatedUndo,
    groupId,
  });
}

type ParsedTransactionEvent = {
  readonly transactionId: string;
  readonly diff: readonly [TransactionDiffEntry, ...TransactionDiffEntry[]];
  readonly lockedFields: readonly string[];
  readonly extraPayload: JsonObject;
  readonly undo: TransactionUpdatedUndoInput | null;
  readonly groupId: string | null | undefined;
};

function parseTransactionUpdatedEvent(event: DomainEvent): ParsedTransactionEvent {
  const payload = validateAndCloneJsonObject(event.payload, "payload");
  const transactionId = assertValidJsonString(payload.transactionId, "payload.transactionId", true);
  if (
    !Array.isArray(event.keyParts) ||
    event.keyParts.length !== 1 ||
    event.keyParts[0] !== transactionId
  ) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated keyParts must equal [transactionId]",
    );
  }
  const diff = parseDiffEntries(payload.diff);
  const lockedFields = parseStringArray(payload.lockedFields, "payload.lockedFields");
  const extraPayload: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!CORE_PAYLOAD_KEYS.has(key)) {
      extraPayload[key] = value;
    }
  }

  return {
    transactionId,
    diff,
    lockedFields,
    extraPayload,
    undo: parseTransactionUpdatedUndo(event.undo, transactionId),
    groupId: parseGroupId(event.groupId),
  };
}

function mergeGroupIds(events: readonly ParsedTransactionEvent[]): string | null | undefined {
  let resolved: string | null | undefined;
  for (const item of events) {
    if (item.groupId === undefined) continue;
    if (item.groupId === null) {
      if (resolved === undefined) resolved = null;
      continue;
    }
    if (resolved !== undefined && resolved !== null && resolved !== item.groupId) {
      throw new EventsJoinError(
        "conflicting_group_id",
        "events join: cannot join transaction.updated events with conflicting groupId values",
      );
    }
    resolved = item.groupId;
  }
  return resolved;
}

function mergeExtraPayloads(events: readonly ParsedTransactionEvent[]): JsonObject {
  const merged: Record<string, JsonValue> = {};
  for (const item of events) {
    for (const [key, value] of Object.entries(item.extraPayload)) {
      if (Object.hasOwn(merged, key)) {
        const existing = merged[key];
        if (existing !== undefined && !jsonDeepEqual(existing, value)) {
          throw new EventsJoinError(
            "invalid_transaction_event",
            `events join: conflicting extra payload field "${key}" across joined events`,
          );
        }
      } else {
        merged[key] = value;
      }
    }
  }
  return merged;
}

function mergeDiffEntries(
  events: readonly ParsedTransactionEvent[],
): readonly [TransactionDiffEntry, ...TransactionDiffEntry[]] {
  const merged: TransactionDiffEntry[] = [];
  const latestByField = new Map<string, TransactionDiffEntry>();

  for (const item of events) {
    for (const entry of item.diff) {
      if (entry.field === "attachments") {
        merged.push(entry);
        continue;
      }
      const previous = latestByField.get(entry.field);
      if (previous === undefined) {
        const mutableEntry: TransactionDiffEntry = {
          field: entry.field,
          old: entry.old,
          new: entry.new,
        };
        latestByField.set(entry.field, mutableEntry);
        merged.push(mutableEntry);
      } else {
        if (!jsonDeepEqual(previous.new, entry.old)) {
          throw new EventsJoinError(
            "invalid_transaction_event",
            `events join: discontinuous diff chain for field "${entry.field}"`,
          );
        }
        const updated: TransactionDiffEntry = {
          field: entry.field,
          old: previous.old,
          new: entry.new,
        };
        latestByField.set(entry.field, updated);
        const pos = merged.indexOf(previous);
        if (pos !== -1) {
          merged[pos] = updated;
        }
      }
    }
  }
  const [first, ...rest] = merged;
  if (first === undefined) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: merged transaction.updated diff must not be empty",
    );
  }
  return [first, ...rest];
}

function mergeLockedFields(
  events: readonly ParsedTransactionEvent[],
  mergedDiff: readonly TransactionDiffEntry[],
): readonly string[] {
  const lockedDiff = mergedDiff.find((entry) => entry.field === "locked_fields");
  if (lockedDiff !== undefined && isJsonStringArray(lockedDiff.new)) {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const field of lockedDiff.new) {
      if (!seen.has(field)) {
        seen.add(field);
        out.push(field);
      }
    }
    return out;
  }

  const merged: string[] = [];
  const seen = new Set<string>();
  for (const item of events) {
    for (const field of item.lockedFields) {
      if (!seen.has(field)) {
        seen.add(field);
        merged.push(field);
      }
    }
  }
  return merged;
}

function sameSortedStringSet(a: ReadonlySet<string>, b: readonly string[]): boolean {
  const bSet = new Set(b);
  if (a.size !== bSet.size) return false;
  for (const item of a) {
    if (!bSet.has(item)) return false;
  }
  return true;
}

function collapseTagsViaDiff(
  undos: readonly TransactionUpdatedTagsUndo[],
  mergedDiff: readonly TransactionDiffEntry[],
): TransactionUpdatedTagsUndo {
  const tagsDiff = mergedDiff.find((entry) => entry.field === "tags");
  if (
    tagsDiff === undefined ||
    !isJsonStringArray(tagsDiff.old) ||
    !isJsonStringArray(tagsDiff.new)
  ) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: combining heterogeneous tag undo ops requires a string[] tags diff entry",
    );
  }

  let current = new Set<string>(tagsDiff.old);
  for (const item of undos) {
    switch (item.op) {
      case "set":
        if (!sameSortedStringSet(current, item.before)) {
          throw new EventsJoinError(
            "invalid_transaction_event",
            "events join: discontinuous undo.tags set op inside heterogeneous tag chain",
          );
        }
        current = new Set<string>(item.after);
        break;
      case "detach":
        for (const id of item.tagIds) {
          if (current.has(id)) {
            throw new EventsJoinError(
              "invalid_transaction_event",
              `events join: undo.tags detach references tagId "${id}" that is already present`,
            );
          }
          current.add(id);
        }
        break;
      case "attach":
        for (const id of item.tagIds) {
          if (!current.has(id)) {
            throw new EventsJoinError(
              "invalid_transaction_event",
              `events join: undo.tags attach references tagId "${id}" that was not present`,
            );
          }
          current.delete(id);
        }
        break;
      default: {
        const exhaustive: never = item;
        throw new Error(`unexpected transaction tags undo op: ${String(exhaustive)}`);
      }
    }
  }

  if (!sameSortedStringSet(current, tagsDiff.new)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: simulated undo.tags chain does not match merged tags diff",
    );
  }
  return { op: "set", before: [...tagsDiff.old], after: [...tagsDiff.new] };
}

function mergeTagsUndos(
  undos: readonly TransactionUpdatedTagsUndo[],
  mergedDiff: readonly TransactionDiffEntry[],
): TransactionUpdatedTagsUndo | undefined {
  const [first, ...rest] = undos;
  if (first === undefined) return undefined;
  if (rest.length === 0) return first;

  switch (first.op) {
    case "detach":
    case "attach": {
      if (rest.every((item) => item.op === first.op)) {
        const seen = new Set<string>();
        for (const item of undos) {
          if (item.op !== first.op) continue;
          for (const id of item.tagIds) {
            if (seen.has(id)) {
              throw new EventsJoinError(
                "invalid_transaction_event",
                `events join: duplicate tagId "${id}" across consecutive ${first.op} undo ops`,
              );
            }
            seen.add(id);
          }
        }
        const sorted = [...seen].sort();
        const [firstTag, ...restTags] = sorted;
        if (firstTag === undefined) {
          throw new EventsJoinError(
            "invalid_transaction_event",
            `events join: merged ${first.op} undo ops must not be empty`,
          );
        }
        return { op: first.op, tagIds: [firstTag, ...restTags] };
      }
      return collapseTagsViaDiff(undos, mergedDiff);
    }
    case "set": {
      let prevAfter: readonly string[] = first.after;
      let allSet = true;
      for (const item of rest) {
        if (item.op !== "set") {
          allSet = false;
          break;
        }
        if (!jsonDeepEqual(prevAfter, item.before)) {
          throw new EventsJoinError(
            "invalid_transaction_event",
            "events join: discontinuous undo.tags set chain",
          );
        }
        prevAfter = item.after;
      }
      if (allSet) {
        return { op: "set", before: [...first.before], after: [...prevAfter] };
      }
      return collapseTagsViaDiff(undos, mergedDiff);
    }
    default: {
      const exhaustive: never = first;
      throw new Error(`unexpected transaction tags undo op: ${String(exhaustive)}`);
    }
  }
}

function joinParsedGroup(
  transactionId: string,
  group: readonly [ParsedTransactionEvent, ...ParsedTransactionEvent[]],
): DomainEvent {
  const groupId = mergeGroupIds(group);
  const diff = mergeDiffEntries(group);
  const lockedFields = mergeLockedFields(group, diff);
  const extraPayload = mergeExtraPayloads(group);

  if (group.some((item) => item.undo === null)) {
    return buildNormalizedTransactionUpdatedEvent({
      transactionId,
      diff,
      lockedFields,
      extraPayload,
      undo: null,
      groupId,
    });
  }

  const beforeCols: Record<string, JsonValue> = {};
  const afterCols: Record<string, JsonValue> = {};
  let hasColumns = false;

  let firstSplitsBefore: readonly TransactionSplitSnapshot[] | undefined;
  let lastSplitsAfter: readonly TransactionSplitSnapshot[] | undefined;

  const tagsUndos: TransactionUpdatedTagsUndo[] = [];

  const removeAttachments: TransactionAttachmentSnapshot[] = [];
  const seenAttachments = new Map<string, TransactionAttachmentSnapshot>();

  for (const item of group) {
    const undo = item.undo;
    if (undo === null) continue;

    if (undo.columns !== undefined) {
      hasColumns = true;
      for (const [key, beforeVal] of Object.entries(undo.columns.before)) {
        if (!Object.hasOwn(beforeCols, key)) {
          beforeCols[key] = beforeVal;
        } else {
          const prevAfter = afterCols[key];
          if (prevAfter === undefined || !jsonDeepEqual(prevAfter, beforeVal)) {
            throw new EventsJoinError(
              "invalid_transaction_event",
              `events join: discontinuous undo.columns chain for column "${key}"`,
            );
          }
        }
      }
      for (const [key, afterVal] of Object.entries(undo.columns.after)) {
        afterCols[key] = afterVal;
      }
    }

    if (undo.splits !== undefined) {
      if (firstSplitsBefore === undefined) {
        firstSplitsBefore = undo.splits.before;
      } else if (
        lastSplitsAfter === undefined ||
        !jsonDeepEqual(
          lastSplitsAfter.map(cloneSplitSnapshot),
          undo.splits.before.map(cloneSplitSnapshot),
        )
      ) {
        throw new EventsJoinError(
          "invalid_transaction_event",
          "events join: discontinuous undo.splits chain",
        );
      }
      lastSplitsAfter = undo.splits.after;
    }

    if (undo.tags !== undefined) {
      tagsUndos.push(undo.tags);
    }

    if (undo.attachments !== undefined) {
      for (const snap of undo.attachments.remove) {
        const existingSnap = seenAttachments.get(snap.id);
        if (existingSnap === undefined) {
          seenAttachments.set(snap.id, snap);
          removeAttachments.push(snap);
        } else if (existingSnap.path !== snap.path || existingSnap.kind !== snap.kind) {
          throw new EventsJoinError(
            "invalid_transaction_event",
            `events join: conflicting undo.attachments snapshot for attachment "${snap.id}"`,
          );
        }
      }
    }
  }

  const mergedTags = mergeTagsUndos(tagsUndos, diff);
  const [firstAtt, ...restAtt] = removeAttachments;
  const mergedUndo = buildValidatedUndoInput(transactionId, {
    columns: hasColumns ? { before: beforeCols, after: afterCols } : undefined,
    splits:
      firstSplitsBefore !== undefined && lastSplitsAfter !== undefined
        ? { before: firstSplitsBefore, after: lastSplitsAfter }
        : undefined,
    tags: mergedTags,
    attachments: firstAtt === undefined ? undefined : { remove: [firstAtt, ...restAtt] },
  });

  return buildNormalizedTransactionUpdatedEvent({
    transactionId,
    diff,
    lockedFields,
    extraPayload,
    undo: mergedUndo,
    groupId,
  });
}

/** Joins multiple `transaction.updated` events for the same Transaction in one command into a single DomainEvent while preserving other events in order (ADR 0006 D6). */
export function joinTransactionUpdatedEvents(
  events: readonly DomainEvent[],
): readonly DomainEvent[] {
  if (!Array.isArray(events)) {
    throw new EventsJoinError("invalid_input", "events join: events must be an array");
  }

  type TransactionSlot = {
    readonly kind: "transaction";
    readonly transactionId: string;
    readonly items: [ParsedTransactionEvent, ...ParsedTransactionEvent[]];
  };
  type Slot = { readonly kind: "other"; readonly event: DomainEvent } | TransactionSlot;

  const slots: Slot[] = [];
  const transactionSlots = new Map<string, TransactionSlot>();

  for (let i = 0; i < events.length; i += 1) {
    if (!Object.hasOwn(events, i)) {
      throw new EventsJoinError(
        "invalid_input",
        "events join: events must not contain sparse array holes",
      );
    }
    const event = events[i];
    const rawEvent: unknown = event;
    if (event === undefined || !isRecord(rawEvent) || typeof rawEvent.event !== "string") {
      throw new EventsJoinError(
        "invalid_input",
        "events join: every element in events must be a DomainEvent object",
      );
    }
    if (event.event !== "transaction.updated") {
      slots.push({ kind: "other", event });
      continue;
    }
    const parsed = parseTransactionUpdatedEvent(event);
    const existing = transactionSlots.get(parsed.transactionId);
    if (existing === undefined) {
      const slot: TransactionSlot = {
        kind: "transaction",
        transactionId: parsed.transactionId,
        items: [parsed],
      };
      transactionSlots.set(parsed.transactionId, slot);
      slots.push(slot);
    } else {
      existing.items.push(parsed);
    }
  }

  return slots.map((slot) => {
    switch (slot.kind) {
      case "other":
        return slot.event;
      case "transaction":
        return joinParsedGroup(slot.transactionId, slot.items);
      default: {
        const exhaustive: never = slot;
        throw new Error(`unexpected join slot: ${String(exhaustive)}`);
      }
    }
  });
}
