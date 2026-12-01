/** JSON value allowed in Activity payloads and undo objects (ADR 0006 D6). */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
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

export type TransactionSplitSnapshot = {
  readonly id: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly categoryId: string | null;
  readonly flowType: string | null;
  readonly note: string | null;
};

export type TransactionAttachmentSnapshot = {
  readonly id: string;
  readonly path: string;
  readonly kind: string;
};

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
      readonly tagIds: readonly string[];
    }
  | {
      readonly op: "attach";
      readonly tagIds: readonly string[];
    };

export type TransactionUpdatedAttachmentsUndo = {
  readonly remove: readonly TransactionAttachmentSnapshot[];
};

export type TransactionUpdatedUndoInput = {
  readonly transactionId: string;
  readonly columns?: TransactionUpdatedColumnsUndo;
  readonly splits?: TransactionUpdatedSplitsUndo;
  readonly tags?: TransactionUpdatedTagsUndo;
  readonly attachments?: TransactionUpdatedAttachmentsUndo;
};

export type EventsJoinErrorCode =
  | "invalid_input"
  | "invalid_transaction_event"
  | "conflicting_group_id";

export class EventsJoinError extends RangeError {
  override readonly name = "EventsJoinError";

  constructor(
    readonly code: EventsJoinErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isSplitSnapshot(value: unknown): value is TransactionSplitSnapshot {
  if (!isJsonObject(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.amountMinor === "number" &&
    Number.isSafeInteger(value.amountMinor) &&
    typeof value.currency === "string" &&
    (typeof value.categoryId === "string" || value.categoryId === null) &&
    (typeof value.flowType === "string" || value.flowType === null) &&
    (typeof value.note === "string" || value.note === null)
  );
}

function isSplitSnapshotArray(value: unknown): value is readonly TransactionSplitSnapshot[] {
  return Array.isArray(value) && value.every(isSplitSnapshot);
}

function isAttachmentSnapshot(value: unknown): value is TransactionAttachmentSnapshot {
  if (!isJsonObject(value)) return false;
  return (
    typeof value.id === "string" && typeof value.path === "string" && typeof value.kind === "string"
  );
}

function isAttachmentSnapshotArray(
  value: unknown,
): value is readonly TransactionAttachmentSnapshot[] {
  return Array.isArray(value) && value.every(isAttachmentSnapshot);
}

function serializeTransactionUpdatedUndo(input: TransactionUpdatedUndoInput): JsonObject {
  const result: Record<string, JsonValue> = {
    op: "transaction.revert",
    transactionId: input.transactionId,
  };
  if (input.columns !== undefined) {
    result.columns = {
      before: { ...input.columns.before },
      after: { ...input.columns.after },
    };
  }
  if (input.splits !== undefined) {
    result.splits = {
      before: input.splits.before.map((item) => ({ ...item })),
      after: input.splits.after.map((item) => ({ ...item })),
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
      remove: input.attachments.remove.map((item) => ({ ...item })),
    };
  }
  return result;
}

/** Builds one `transaction.updated` DomainEvent with a structured diff and optional reverse-diff undo (ADR 0006 D6). */
export function buildTransactionUpdatedEvent(params: {
  readonly transactionId: string;
  readonly diff: readonly TransactionDiffEntry[];
  readonly lockedFields: readonly string[];
  readonly undo: TransactionUpdatedUndoInput | null;
  readonly groupId?: string | null;
}): DomainEvent {
  return {
    event: "transaction.updated",
    keyParts: [params.transactionId],
    payload: {
      transactionId: params.transactionId,
      diff: params.diff.map((entry) => ({
        field: entry.field,
        old: entry.old,
        new: entry.new,
      })),
      lockedFields: [...params.lockedFields],
    },
    undo: params.undo === null ? null : serializeTransactionUpdatedUndo(params.undo),
    ...(params.groupId === undefined ? {} : { groupId: params.groupId }),
  };
}

type ParsedTransactionEvent = {
  readonly transactionId: string;
  readonly diff: readonly TransactionDiffEntry[];
  readonly lockedFields: readonly string[];
  readonly undo: TransactionUpdatedUndoInput | null;
  readonly groupId: string | null | undefined;
};

function parseTagsUndo(raw: unknown): TransactionUpdatedTagsUndo {
  if (!isJsonObject(raw) || typeof raw.op !== "string") {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated undo.tags must be an object with op",
    );
  }
  switch (raw.op) {
    case "set":
      if (!isStringArray(raw.before) || !isStringArray(raw.after)) {
        throw new EventsJoinError(
          "invalid_transaction_event",
          "events join: transaction.updated undo.tags set requires string[] before and after",
        );
      }
      return { op: "set", before: [...raw.before], after: [...raw.after] };
    case "detach":
      if (!isStringArray(raw.tagIds)) {
        throw new EventsJoinError(
          "invalid_transaction_event",
          "events join: transaction.updated undo.tags detach requires string[] tagIds",
        );
      }
      return { op: "detach", tagIds: [...raw.tagIds] };
    case "attach":
      if (!isStringArray(raw.tagIds)) {
        throw new EventsJoinError(
          "invalid_transaction_event",
          "events join: transaction.updated undo.tags attach requires string[] tagIds",
        );
      }
      return { op: "attach", tagIds: [...raw.tagIds] };
    default:
      throw new EventsJoinError(
        "invalid_transaction_event",
        `events join: unsupported transaction.updated undo.tags op "${raw.op}"`,
      );
  }
}

function parseTransactionUpdatedUndo(
  raw: JsonObject | null | undefined,
  expectedTransactionId: string,
): TransactionUpdatedUndoInput | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!isJsonObject(raw) || raw.op !== "transaction.revert") {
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

  let columns: TransactionUpdatedColumnsUndo | undefined;
  if (raw.columns !== undefined) {
    if (
      !isJsonObject(raw.columns) ||
      !isJsonObject(raw.columns.before) ||
      !isJsonObject(raw.columns.after)
    ) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated undo.columns must have object before and after",
      );
    }
    columns = { before: { ...raw.columns.before }, after: { ...raw.columns.after } };
  }

  let splits: TransactionUpdatedSplitsUndo | undefined;
  if (raw.splits !== undefined) {
    if (
      !isJsonObject(raw.splits) ||
      !isSplitSnapshotArray(raw.splits.before) ||
      !isSplitSnapshotArray(raw.splits.after)
    ) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated undo.splits must have split arrays before and after",
      );
    }
    splits = {
      before: raw.splits.before.map((item) => ({ ...item })),
      after: raw.splits.after.map((item) => ({ ...item })),
    };
  }

  const tags = raw.tags === undefined ? undefined : parseTagsUndo(raw.tags);

  let attachments: TransactionUpdatedAttachmentsUndo | undefined;
  if (raw.attachments !== undefined) {
    if (!isJsonObject(raw.attachments) || !isAttachmentSnapshotArray(raw.attachments.remove)) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: transaction.updated undo.attachments must have snapshot array remove",
      );
    }
    attachments = { remove: raw.attachments.remove.map((item) => ({ ...item })) };
  }

  return {
    transactionId: expectedTransactionId,
    ...(columns === undefined ? {} : { columns }),
    ...(splits === undefined ? {} : { splits }),
    ...(tags === undefined ? {} : { tags }),
    ...(attachments === undefined ? {} : { attachments }),
  };
}

function parseTransactionUpdatedEvent(event: DomainEvent): ParsedTransactionEvent {
  if (!isJsonObject(event.payload)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated payload must be an object",
    );
  }
  const transactionId = event.payload.transactionId;
  if (typeof transactionId !== "string" || transactionId.trim() === "") {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated payload.transactionId must be a non-empty string",
    );
  }
  if (event.keyParts.length !== 1 || event.keyParts[0] !== transactionId) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated keyParts must equal [transactionId]",
    );
  }
  const rawDiff = event.payload.diff;
  if (!Array.isArray(rawDiff)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated payload.diff must be an array",
    );
  }
  const diff: TransactionDiffEntry[] = [];
  for (const item of rawDiff) {
    if (
      !isJsonObject(item) ||
      typeof item.field !== "string" ||
      item.field.trim() === "" ||
      !Object.hasOwn(item, "old") ||
      !Object.hasOwn(item, "new")
    ) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: every transaction.updated diff entry must carry field, old, and new",
      );
    }
    const oldValue = item.old;
    const newValue = item.new;
    if (oldValue === undefined || newValue === undefined) {
      throw new EventsJoinError(
        "invalid_transaction_event",
        "events join: every transaction.updated diff entry must carry field, old, and new",
      );
    }
    diff.push({ field: item.field, old: oldValue, new: newValue });
  }
  if (!isStringArray(event.payload.lockedFields)) {
    throw new EventsJoinError(
      "invalid_transaction_event",
      "events join: transaction.updated payload.lockedFields must be a string array",
    );
  }

  return {
    transactionId,
    diff,
    lockedFields: [...event.payload.lockedFields],
    undo: parseTransactionUpdatedUndo(event.undo, transactionId),
    groupId: event.groupId,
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

function mergeDiffEntries(
  events: readonly ParsedTransactionEvent[],
): readonly TransactionDiffEntry[] {
  const merged: TransactionDiffEntry[] = [];
  const indexByField = new Map<string, number>();

  for (const item of events) {
    for (const entry of item.diff) {
      if (entry.field === "attachments") {
        merged.push(entry);
        continue;
      }
      const existingIndex = indexByField.get(entry.field);
      if (existingIndex === undefined) {
        indexByField.set(entry.field, merged.length);
        merged.push(entry);
      } else {
        const previous = merged[existingIndex];
        if (previous !== undefined) {
          merged[existingIndex] = { field: entry.field, old: previous.old, new: entry.new };
        }
      }
    }
  }
  return merged;
}

function mergeTagsUndos(
  undos: readonly TransactionUpdatedTagsUndo[],
  mergedDiff: readonly TransactionDiffEntry[],
): TransactionUpdatedTagsUndo | undefined {
  if (undos.length === 0) return undefined;
  if (undos.length === 1) return undos[0];

  const first = undos[0];
  if (first !== undefined && (first.op === "detach" || first.op === "attach")) {
    const allSameOp = undos.every((item) => item.op === first.op);
    if (allSameOp) {
      const seen = new Set<string>();
      let hasOverlap = false;
      for (const item of undos) {
        if (item.op !== first.op) continue;
        for (const id of item.tagIds) {
          if (seen.has(id)) {
            hasOverlap = true;
          }
          seen.add(id);
        }
      }
      if (!hasOverlap) {
        return { op: first.op, tagIds: [...seen].sort() };
      }
    }
  }

  const tagsDiff = mergedDiff.find((entry) => entry.field === "tags");
  if (tagsDiff !== undefined && isStringArray(tagsDiff.old) && isStringArray(tagsDiff.new)) {
    return { op: "set", before: [...tagsDiff.old], after: [...tagsDiff.new] };
  }
  throw new EventsJoinError(
    "invalid_transaction_event",
    "events join: combining heterogeneous tag undo ops requires a string[] tags diff entry",
  );
}

function joinParsedGroup(
  transactionId: string,
  group: readonly [ParsedTransactionEvent, ...ParsedTransactionEvent[]],
): DomainEvent {
  const groupId = mergeGroupIds(group);
  const diff = mergeDiffEntries(group);
  const lastEvent = group[group.length - 1];
  const lockedFields = lastEvent?.lockedFields ?? [];

  if (group.some((item) => item.undo === null)) {
    return buildTransactionUpdatedEvent({
      transactionId,
      diff,
      lockedFields,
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
  const seenAttachmentIds = new Set<string>();

  for (const item of group) {
    const undo = item.undo;
    if (undo === null) continue;

    if (undo.columns !== undefined) {
      hasColumns = true;
      for (const [key, value] of Object.entries(undo.columns.before)) {
        if (!Object.hasOwn(beforeCols, key)) {
          beforeCols[key] = value;
        }
      }
      for (const [key, value] of Object.entries(undo.columns.after)) {
        afterCols[key] = value;
      }
    }

    if (undo.splits !== undefined) {
      if (firstSplitsBefore === undefined) {
        firstSplitsBefore = undo.splits.before;
      }
      lastSplitsAfter = undo.splits.after;
    }

    if (undo.tags !== undefined) {
      tagsUndos.push(undo.tags);
    }

    if (undo.attachments !== undefined) {
      for (const snap of undo.attachments.remove) {
        if (!seenAttachmentIds.has(snap.id)) {
          seenAttachmentIds.add(snap.id);
          removeAttachments.push(snap);
        }
      }
    }
  }

  const mergedTags = mergeTagsUndos(tagsUndos, diff);
  const mergedUndo: TransactionUpdatedUndoInput = {
    transactionId,
    ...(hasColumns ? { columns: { before: beforeCols, after: afterCols } } : {}),
    ...(firstSplitsBefore !== undefined && lastSplitsAfter !== undefined
      ? { splits: { before: firstSplitsBefore, after: lastSplitsAfter } }
      : {}),
    ...(mergedTags === undefined ? {} : { tags: mergedTags }),
    ...(removeAttachments.length > 0 ? { attachments: { remove: removeAttachments } } : {}),
  };

  return buildTransactionUpdatedEvent({
    transactionId,
    diff,
    lockedFields,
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

  type Slot =
    | { readonly kind: "other"; readonly event: DomainEvent }
    | {
        readonly kind: "transaction";
        readonly transactionId: string;
        readonly items: [ParsedTransactionEvent, ...ParsedTransactionEvent[]];
      };

  const slots: Slot[] = [];
  const transactionSlotIndex = new Map<string, number>();

  for (const event of events) {
    if (event.event !== "transaction.updated") {
      slots.push({ kind: "other", event });
      continue;
    }
    const parsed = parseTransactionUpdatedEvent(event);
    const existingIdx = transactionSlotIndex.get(parsed.transactionId);
    if (existingIdx === undefined) {
      transactionSlotIndex.set(parsed.transactionId, slots.length);
      slots.push({
        kind: "transaction",
        transactionId: parsed.transactionId,
        items: [parsed],
      });
    } else {
      const slot = slots[existingIdx];
      if (slot !== undefined && slot.kind === "transaction") {
        slot.items.push(parsed);
      }
    }
  }

  return slots.map((slot) => {
    switch (slot.kind) {
      case "other":
        return slot.event;
      case "transaction":
        return slot.items.length === 1
          ? buildTransactionUpdatedEvent({
              transactionId: slot.transactionId,
              diff: slot.items[0].diff,
              lockedFields: slot.items[0].lockedFields,
              undo: slot.items[0].undo,
              groupId: slot.items[0].groupId,
            })
          : joinParsedGroup(slot.transactionId, slot.items);
      default: {
        const exhaustive: never = slot;
        throw new Error(`unexpected join slot: ${String(exhaustive)}`);
      }
    }
  });
}
