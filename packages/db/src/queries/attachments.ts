import { asc, eq, isNull, type SQL, sql } from "drizzle-orm";

import { attachments, transactions } from "../schema";
import { ATTACHMENT_KINDS, type AttachmentKind } from "../vocabularies";
import type { Db } from "./db";
import {
  buildTransactionUpdatedEvent,
  type DomainEvent,
  type TransactionAttachmentSnapshot,
} from "./events";
import { visibleTransactionsWhere } from "./transactions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NON_BLANK_PATTERN = /\S/;
const ATTACHMENT_KIND_SET = new Set<string>(ATTACHMENT_KINDS);
// Source: bounded retry ceiling for concurrent merge re-pointing (ADR 0014 D7).
const MAX_DELETE_ATTACHMENT_ATTEMPTS = 3;

export type AttachmentsQueryErrorCode =
  "invalid_space_id" | "invalid_transaction_id" | "invalid_attachment_id" | "invalid_input";

export class AttachmentsQueryError extends RangeError {
  override readonly name = "AttachmentsQueryError";

  constructor(
    readonly code: AttachmentsQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type AttachmentRow = typeof attachments.$inferSelect;

export type CreateAttachmentInput = {
  readonly id?: string;
  readonly inboxItemId?: string | null;
  readonly transactionId: string;
  readonly path: string;
  readonly kind: AttachmentKind;
  readonly extracted?: unknown;
  readonly lineItems?: unknown;
};

export type DeleteAttachmentOptions = {
  readonly transactionId?: string;
  readonly inboxItemId?: string;
};

export type CreateAttachmentResult = {
  readonly attachment: AttachmentRow;
  readonly events: readonly [DomainEvent];
};

export type DeleteAttachmentResult = {
  readonly attachment: AttachmentRow;
  readonly events: readonly [DomainEvent];
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainJsonObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return typeof value.toJSON !== "function";
}

function assertUuid(value: unknown, code: AttachmentsQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new AttachmentsQueryError(code, `attachments query: ${label} must be a UUID`);
  }
  return value.toLowerCase();
}

function assertAttachmentKind(value: unknown): AttachmentKind {
  if (typeof value !== "string" || !ATTACHMENT_KIND_SET.has(value)) {
    throw new AttachmentsQueryError("invalid_input", "attachments query: unknown attachment kind");
  }
  for (const kind of ATTACHMENT_KINDS) {
    if (kind === value) return kind;
  }
  throw new AttachmentsQueryError("invalid_input", "attachments query: unknown attachment kind");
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

function assertStrictJsonValue(value: unknown, label: string, seen: Set<object>): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new AttachmentsQueryError(
        "invalid_input",
        `attachments query: ${label} must contain only finite JSON numbers`,
      );
    }
    return;
  }
  if (typeof value === "string") {
    if (value.includes("\u0000") || hasUnpairedSurrogate(value)) {
      throw new AttachmentsQueryError(
        "invalid_input",
        `attachments query: ${label} must not contain NUL characters or unpaired UTF-16 surrogates`,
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
      throw new AttachmentsQueryError(
        "invalid_input",
        `attachments query: ${label} arrays must be plain dense JSON arrays`,
      );
    }
    if (seen.has(value)) {
      throw new AttachmentsQueryError(
        "invalid_input",
        `attachments query: ${label} must not contain circular references`,
      );
    }
    seen.add(value);
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) {
        throw new AttachmentsQueryError(
          "invalid_input",
          `attachments query: ${label} must not contain sparse array holes`,
        );
      }
      assertStrictJsonValue(value[i], label, seen);
    }
    seen.delete(value);
    return;
  }
  if (isPlainJsonObject(value)) {
    if (seen.has(value)) {
      throw new AttachmentsQueryError(
        "invalid_input",
        `attachments query: ${label} must not contain circular references`,
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new AttachmentsQueryError(
        "invalid_input",
        `attachments query: ${label} must not contain symbol properties`,
      );
    }
    seen.add(value);
    for (const key of Object.keys(value)) {
      if (key.includes("\u0000") || hasUnpairedSurrogate(key)) {
        throw new AttachmentsQueryError(
          "invalid_input",
          `attachments query: ${label} keys must not contain NUL characters or unpaired UTF-16 surrogates`,
        );
      }
      assertStrictJsonValue(value[key], label, seen);
    }
    seen.delete(value);
    return;
  }
  throw new AttachmentsQueryError(
    "invalid_input",
    `attachments query: ${label} must be a strict JSON value`,
  );
}

function assertJsonSerializable(value: unknown, label: string): void {
  if (value === undefined) return;
  assertStrictJsonValue(value, label, new Set<object>());
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

/** Lists all Attachments of one visible Transaction within a Space ordered by id ascending. */
export async function listAttachmentsByTransaction(
  db: Db,
  spaceId: string,
  transactionId: string,
): Promise<readonly AttachmentRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");
  return db
    .select({
      id: attachments.id,
      spaceId: attachments.spaceId,
      transactionId: attachments.transactionId,
      inboxItemId: attachments.inboxItemId,
      path: attachments.path,
      kind: attachments.kind,
      extracted: attachments.extracted,
      lineItems: attachments.lineItems,
    })
    .from(attachments)
    .innerJoin(
      transactions,
      combineAnd([
        eq(transactions.spaceId, attachments.spaceId),
        eq(transactions.id, attachments.transactionId),
      ]),
    )
    .where(
      combineAnd([
        eq(attachments.spaceId, validSpaceId),
        eq(attachments.transactionId, validTransactionId),
        visibleTransactionsWhere(),
      ]),
    )
    .orderBy(asc(attachments.id));
}

/** Reads one Attachment of a visible Transaction in a Space by id, or returns null when absent, hidden, or in another Space. */
export async function getAttachmentById(
  db: Db,
  spaceId: string,
  attachmentId: string,
  options: { readonly lock?: boolean } = {},
): Promise<AttachmentRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAttachmentId = assertUuid(attachmentId, "invalid_attachment_id", "attachmentId");
  const query = db
    .select({
      id: attachments.id,
      spaceId: attachments.spaceId,
      transactionId: attachments.transactionId,
      inboxItemId: attachments.inboxItemId,
      path: attachments.path,
      kind: attachments.kind,
      extracted: attachments.extracted,
      lineItems: attachments.lineItems,
    })
    .from(attachments)
    .innerJoin(
      transactions,
      combineAnd([
        eq(transactions.spaceId, attachments.spaceId),
        eq(transactions.id, attachments.transactionId),
      ]),
    )
    .where(
      combineAnd([
        eq(attachments.spaceId, validSpaceId),
        eq(attachments.id, validAttachmentId),
        visibleTransactionsWhere(),
      ]),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for("update", { of: attachments }) : query);
  return row ?? null;
}

function toAttachmentSnapshot(row: AttachmentRow): TransactionAttachmentSnapshot {
  return { id: row.id, path: row.path, kind: row.kind };
}

/** Attaches one Vault path row to a visible Transaction of a Space, returning its `transaction.updated` event. */
export async function createAttachment(
  db: Db,
  spaceId: string,
  input: CreateAttachmentInput,
): Promise<CreateAttachmentResult | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(input)) {
    throw new AttachmentsQueryError("invalid_input", "attachments query: input must be an object");
  }
  const validId =
    input.id === undefined ? undefined : assertUuid(input.id, "invalid_attachment_id", "id");
  const validTransactionId = assertUuid(
    input.transactionId,
    "invalid_transaction_id",
    "transactionId",
  );
  if (typeof input.path !== "string" || !NON_BLANK_PATTERN.test(input.path)) {
    throw new AttachmentsQueryError(
      "invalid_input",
      "attachments query: path must be a non-blank string",
    );
  }
  if (input.path.includes("\u0000") || hasUnpairedSurrogate(input.path)) {
    throw new AttachmentsQueryError(
      "invalid_input",
      "attachments query: path must not contain NUL characters or unpaired UTF-16 surrogates",
    );
  }
  const inboxItemId =
    input.inboxItemId == null
      ? null
      : assertUuid(input.inboxItemId, "invalid_input", "inboxItemId");
  const validKind = assertAttachmentKind(input.kind);
  assertJsonSerializable(input.extracted, "extracted");
  assertJsonSerializable(input.lineItems, "lineItems");

  return db.transaction(async (tx) => {
    const [parent] = await tx
      .select({ id: transactions.id, lockedFields: transactions.lockedFields })
      .from(transactions)
      .where(
        combineAnd([
          eq(transactions.spaceId, validSpaceId),
          eq(transactions.id, validTransactionId),
          visibleTransactionsWhere(),
        ]),
      )
      .for("share")
      .limit(1);

    if (parent === undefined) {
      return null;
    }

    const baseValues = {
      spaceId: validSpaceId,
      transactionId: validTransactionId,
      inboxItemId,
      path: input.path,
      kind: validKind,
      extracted: input.extracted === undefined ? null : input.extracted,
      lineItems: input.lineItems === undefined ? null : input.lineItems,
    };
    const values = validId === undefined ? baseValues : { id: validId, ...baseValues };
    const [created] = await tx.insert(attachments).values(values).returning();
    if (created === undefined) {
      throw new Error("attachments query: expected inserted attachment row");
    }
    const snapshot = toAttachmentSnapshot(created);
    const event = buildTransactionUpdatedEvent({
      transactionId: validTransactionId,
      diff: [{ field: "attachments", old: null, new: snapshot }],
      lockedFields: parent.lockedFields,
      undo:
        created.inboxItemId !== null
          ? null
          : {
              transactionId: validTransactionId,
              attachments: { remove: [snapshot] },
            },
    });
    return { attachment: created, events: [event] };
  });
}

type DeleteAttachmentAttemptResult =
  | { readonly outcome: "retry" }
  | { readonly outcome: "done"; readonly result: DeleteAttachmentResult | null };

async function deleteScopedAttachmentInTx(
  tx: Db,
  spaceId: string,
  attachmentId: string,
  transactionId: string,
  inboxItemId: string | null,
): Promise<DeleteAttachmentResult | null> {
  const [parent] = await tx
    .select({ id: transactions.id, lockedFields: transactions.lockedFields })
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.spaceId, spaceId),
        eq(transactions.id, transactionId),
        visibleTransactionsWhere(),
      ]),
    )
    .for("share")
    .limit(1);
  if (parent === undefined) {
    return null;
  }

  const predicate = combineAnd([
    eq(attachments.spaceId, spaceId),
    eq(attachments.id, attachmentId),
    eq(attachments.transactionId, transactionId),
    inboxItemId === null
      ? isNull(attachments.inboxItemId)
      : eq(attachments.inboxItemId, inboxItemId),
  ]);
  const [existing] = await tx.select().from(attachments).where(predicate).for("update").limit(1);
  if (existing === undefined) {
    return null;
  }

  const [deleted] = await tx.delete(attachments).where(predicate).returning();
  if (deleted === undefined) {
    throw new Error("attachments query: expected deleted attachment row");
  }
  const snapshot = toAttachmentSnapshot(deleted);
  const event = buildTransactionUpdatedEvent({
    transactionId,
    diff: [{ field: "attachments", old: snapshot, new: null }],
    lockedFields: parent.lockedFields,
    undo: null,
  });
  return { attachment: deleted, events: [event] };
}

/** Deletes one Attachment of a visible Transaction in a Space, returning its `transaction.updated` event (undo null). */
export async function deleteAttachment(
  db: Db,
  spaceId: string,
  attachmentId: string,
  options: DeleteAttachmentOptions = {},
): Promise<DeleteAttachmentResult | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAttachmentId = assertUuid(attachmentId, "invalid_attachment_id", "attachmentId");
  if (!isRecord(options)) {
    throw new AttachmentsQueryError(
      "invalid_input",
      "attachments query: options must be an object",
    );
  }
  const validTransactionId =
    options.transactionId === undefined
      ? undefined
      : assertUuid(options.transactionId, "invalid_transaction_id", "transactionId");

  const inboxItemId =
    options.inboxItemId === undefined
      ? null
      : assertUuid(options.inboxItemId, "invalid_input", "inboxItemId");
  if (validTransactionId !== undefined) {
    return db.transaction((tx) =>
      deleteScopedAttachmentInTx(
        tx,
        validSpaceId,
        validAttachmentId,
        validTransactionId,
        inboxItemId,
      ),
    );
  }

  for (let attempt = 0; attempt < MAX_DELETE_ATTACHMENT_ATTEMPTS; attempt += 1) {
    const attemptResult: DeleteAttachmentAttemptResult = await db.transaction(async (tx) => {
      const [found] = await tx
        .select({ transactionId: attachments.transactionId })
        .from(attachments)
        .where(
          combineAnd([
            eq(attachments.spaceId, validSpaceId),
            eq(attachments.id, validAttachmentId),
          ]),
        )
        .limit(1);
      if (found === undefined) {
        return { outcome: "done", result: null };
      }

      const deleted = await deleteScopedAttachmentInTx(
        tx,
        validSpaceId,
        validAttachmentId,
        found.transactionId,
        inboxItemId,
      );
      if (deleted !== null) {
        return { outcome: "done", result: deleted };
      }

      const [rechecked] = await tx
        .select({ transactionId: attachments.transactionId })
        .from(attachments)
        .where(
          combineAnd([
            eq(attachments.spaceId, validSpaceId),
            eq(attachments.id, validAttachmentId),
          ]),
        )
        .limit(1);
      if (rechecked !== undefined && rechecked.transactionId !== found.transactionId) {
        return { outcome: "retry" };
      }
      return { outcome: "done", result: null };
    });

    switch (attemptResult.outcome) {
      case "done":
        return attemptResult.result;
      case "retry":
        break;
      default: {
        const exhaustive: never = attemptResult;
        return exhaustive;
      }
    }
  }

  throw new Error(
    "attachments query: attachment moved across concurrent merges on every delete retry",
  );
}
