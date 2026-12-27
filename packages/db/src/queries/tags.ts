import { asc, eq, inArray, type SQL, sql } from "drizzle-orm";

import { tags, transactions, transactionTags } from "../schema";
import type { Db } from "./db";
import { buildTransactionUpdatedEvent, type DomainEvent } from "./events";
import { visibleTransactionsWhere } from "./transactions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TAG_FIND_OR_CREATE_ATTEMPTS = 3;
export const TAGS_LIST_MAX_LIMIT = 500;
export const TAGS_SEARCH_MAX_LENGTH = 200;
// Source: postgres 3.4.9 refuses 65,534 bind parameters; each transaction_tags row binds 3.
export const TRANSACTION_TAGS_INSERT_ROWS_PER_STATEMENT = 5_000;
const TAGS_IN_BATCH_SIZE = 10_000;

export type TagsQueryErrorCode =
  | "invalid_space_id"
  | "invalid_transaction_id"
  | "invalid_tag_id"
  | "invalid_after_id"
  | "invalid_limit"
  | "invalid_input";

export class TagsQueryError extends RangeError {
  override readonly name = "TagsQueryError";

  constructor(
    readonly code: TagsQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type TagRow = typeof tags.$inferSelect;

export type FindOrCreateTagResult =
  | {
      readonly tag: TagRow;
      readonly created: true;
      readonly events: readonly [DomainEvent];
    }
  | {
      readonly tag: TagRow;
      readonly created: false;
      readonly events: readonly [];
    };

export type SetTransactionTagsResult = {
  readonly tags: readonly TagRow[];
  readonly events: readonly [] | readonly [DomainEvent];
};

export type TransactionTagLink = {
  readonly transactionId: string;
  readonly tagId: string;
};

export type AddTransactionTagsResult =
  | {
      readonly ok: true;
      readonly updatedTransactionIds: readonly string[];
      readonly missingTransactionIds: readonly [];
      readonly addedPairs: readonly TransactionTagLink[];
      readonly addedCount: number;
      readonly events: readonly DomainEvent[];
    }
  | {
      readonly ok: false;
      readonly updatedTransactionIds: readonly [];
      readonly missingTransactionIds: readonly [string, ...string[]];
      readonly addedPairs: readonly [];
      readonly addedCount: 0;
      readonly events: readonly [];
    };

export type RemoveTransactionTagsResult =
  | {
      readonly ok: true;
      readonly updatedTransactionIds: readonly string[];
      readonly missingTransactionIds: readonly [];
      readonly removedPairs: readonly TransactionTagLink[];
      readonly removedCount: number;
      readonly events: readonly DomainEvent[];
    }
  | {
      readonly ok: false;
      readonly updatedTransactionIds: readonly [];
      readonly missingTransactionIds: readonly [string, ...string[]];
      readonly removedPairs: readonly [];
      readonly removedCount: 0;
      readonly events: readonly [];
    };

function compareTagLinks(a: TransactionTagLink, b: TransactionTagLink): number {
  if (a.transactionId < b.transactionId) return -1;
  if (a.transactionId > b.transactionId) return 1;
  if (a.tagId < b.tagId) return -1;
  if (a.tagId > b.tagId) return 1;
  return 0;
}

function assertUuid(value: unknown, code: TagsQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new TagsQueryError(code, `tags query: ${label} must be a UUID`);
  }
  return value.toLowerCase();
}

function normalizeUniqueUuids(
  values: readonly string[],
  code: TagsQueryErrorCode,
  label: string,
): readonly string[] {
  if (!Array.isArray(values)) {
    throw new TagsQueryError("invalid_input", `tags query: ${label} must be an array`);
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of values) {
    const valid = assertUuid(item, code, label);
    if (!seen.has(valid)) {
      seen.add(valid);
      normalized.push(valid);
    }
  }
  return normalized;
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

async function assertTagsInSpace(
  tx: Db,
  spaceId: string,
  tagIds: readonly string[],
): Promise<void> {
  if (tagIds.length === 0) return;
  const orderedTagIds = [...tagIds].sort();
  let foundCount = 0;
  for (let at = 0; at < orderedTagIds.length; at += TAGS_IN_BATCH_SIZE) {
    const batch = orderedTagIds.slice(at, at + TAGS_IN_BATCH_SIZE);
    const rows = await tx
      .select({ id: tags.id })
      .from(tags)
      .where(combineAnd([eq(tags.spaceId, spaceId), inArray(tags.id, batch)]))
      .orderBy(asc(tags.id))
      .for("share");
    foundCount += rows.length;
  }
  if (foundCount !== tagIds.length) {
    throw new TagsQueryError("invalid_tag_id", "tags query: every tagId must belong to this Space");
  }
}

async function lockVisibleTransactions(
  tx: Db,
  spaceId: string,
  transactionIds: readonly string[],
): Promise<{
  readonly missingIds: readonly string[];
  readonly lockedFieldsById: ReadonlyMap<string, readonly string[]>;
}> {
  const orderedTxnIds = [...transactionIds].sort();
  const lockedFieldsById = new Map<string, readonly string[]>();
  for (let at = 0; at < orderedTxnIds.length; at += TAGS_IN_BATCH_SIZE) {
    const batch = orderedTxnIds.slice(at, at + TAGS_IN_BATCH_SIZE);
    const locked = await tx
      .select({ id: transactions.id, lockedFields: transactions.lockedFields })
      .from(transactions)
      .where(
        combineAnd([
          eq(transactions.spaceId, spaceId),
          inArray(transactions.id, batch),
          visibleTransactionsWhere(),
        ]),
      )
      .orderBy(asc(transactions.id))
      .for("update");
    for (const row of locked) {
      lockedFieldsById.set(row.id, row.lockedFields);
    }
  }
  return {
    missingIds: transactionIds.filter((id) => !lockedFieldsById.has(id)),
    lockedFieldsById,
  };
}

async function loadExistingTransactionTags(
  tx: Db,
  spaceId: string,
  transactionIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const beforeByTxn = new Map<string, Set<string>>();
  for (let at = 0; at < transactionIds.length; at += TAGS_IN_BATCH_SIZE) {
    const batch = transactionIds.slice(at, at + TAGS_IN_BATCH_SIZE);
    const existingRows = await tx
      .select({
        transactionId: transactionTags.transactionId,
        tagId: transactionTags.tagId,
      })
      .from(transactionTags)
      .where(
        combineAnd([
          eq(transactionTags.spaceId, spaceId),
          inArray(transactionTags.transactionId, batch),
        ]),
      );
    for (const row of existingRows) {
      const set = beforeByTxn.get(row.transactionId) ?? new Set<string>();
      set.add(row.tagId);
      beforeByTxn.set(row.transactionId, set);
    }
  }
  return beforeByTxn;
}

export type ListTagsOptions = {
  readonly search?: string;
  readonly afterId?: string;
  readonly limit?: number;
};

function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

function normalizeSearchOption(search: unknown): string {
  if (typeof search !== "string") {
    throw new TagsQueryError("invalid_input", "tags query: search must be a string");
  }
  if (search.includes("\u0000") || hasUnpairedSurrogate(search)) {
    throw new TagsQueryError(
      "invalid_input",
      "tags query: search must not contain NUL characters or unpaired UTF-16 surrogates",
    );
  }
  const trimmed = search.trim();
  if (trimmed.length === 0 || trimmed.length > TAGS_SEARCH_MAX_LENGTH) {
    throw new TagsQueryError(
      "invalid_input",
      `tags query: search must be a non-blank string up to ${TAGS_SEARCH_MAX_LENGTH} characters`,
    );
  }
  return trimmed;
}

function normalizeLimitOption(limit: unknown): number {
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > TAGS_LIST_MAX_LIMIT
  ) {
    throw new TagsQueryError(
      "invalid_limit",
      `tags query: limit must be an integer between 1 and ${TAGS_LIST_MAX_LIMIT}`,
    );
  }
  return limit;
}

/** Lists Tags of one Space ordered by name case-insensitively and then by id, with optional search, afterId, and limit. */
export async function listTags(
  db: Db,
  spaceId: string,
  options: ListTagsOptions = {},
): Promise<readonly TagRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validLimit = options.limit === undefined ? undefined : normalizeLimitOption(options.limit);
  const validSearch =
    options.search === undefined ? undefined : normalizeSearchOption(options.search);
  const validAfterId =
    options.afterId === undefined
      ? undefined
      : assertUuid(options.afterId, "invalid_after_id", "afterId");

  const conditions: [SQL, ...SQL[]] = [eq(tags.spaceId, validSpaceId)];

  if (validSearch !== undefined) {
    const pattern = `%${escapeLikePattern(validSearch)}%`;
    conditions.push(sql`lower(${tags.name}) like lower(${pattern}::text) escape ${"\\"}`);
  }

  if (validAfterId !== undefined) {
    const [anchor] = await db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(combineAnd([eq(tags.spaceId, validSpaceId), eq(tags.id, validAfterId)]))
      .limit(1);
    if (anchor === undefined) {
      throw new TagsQueryError("invalid_after_id", "tags query: afterId must belong to this Space");
    }
    conditions.push(
      sql`(lower(${tags.name}), ${tags.id}) > (lower(${anchor.name}::text), ${anchor.id}::uuid)`,
    );
  }

  const baseQuery = db
    .select()
    .from(tags)
    .where(combineAnd(conditions))
    .orderBy(sql`lower(${tags.name}) asc`, asc(tags.id));

  return validLimit === undefined ? baseQuery : baseQuery.limit(validLimit);
}

function parseReturnedTagRow(row: unknown): TagRow {
  if (
    typeof row === "object" &&
    row !== null &&
    "id" in row &&
    "space_id" in row &&
    "name" in row &&
    typeof row.id === "string" &&
    typeof row.space_id === "string" &&
    typeof row.name === "string"
  ) {
    return { id: row.id, spaceId: row.space_id, name: row.name };
  }
  throw new Error("tags query: unexpected row shape returned by tag insert");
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

/** Finds an existing Tag of a Space by trimmed case-insensitive name or creates it race-safely, returning `tag.created` (undo null) when created. */
export async function findOrCreateTagByName(
  db: Db,
  spaceId: string,
  name: string,
): Promise<FindOrCreateTagResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (typeof name !== "string") {
    throw new TagsQueryError("invalid_input", "tags query: name must be a string");
  }
  if (name.includes("\u0000") || hasUnpairedSurrogate(name)) {
    throw new TagsQueryError(
      "invalid_input",
      "tags query: name must not contain NUL characters or unpaired UTF-16 surrogates",
    );
  }
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new TagsQueryError("invalid_input", "tags query: name must be a non-blank string");
  }

  for (let attempt = 0; attempt < MAX_TAG_FIND_OR_CREATE_ATTEMPTS; attempt += 1) {
    const insertedRows = await db.execute(
      sql`insert into ${tags} (space_id, name)
          values (${validSpaceId}, ${trimmed})
          on conflict (space_id, lower(btrim(name))) do nothing
          returning id, space_id, name`,
    );
    const insertedRaw = insertedRows[0];
    if (insertedRaw !== undefined) {
      const created = parseReturnedTagRow(insertedRaw);
      const event: DomainEvent = {
        event: "tag.created",
        keyParts: [created.id],
        payload: { tagId: created.id },
        undo: null,
      };
      return { tag: created, created: true, events: [event] };
    }

    const [existing] = await db
      .select()
      .from(tags)
      .where(
        combineAnd([
          eq(tags.spaceId, validSpaceId),
          sql`lower(btrim(${tags.name})) = lower(btrim(${trimmed}))`,
        ]),
      )
      .limit(1);
    if (existing !== undefined) {
      return { tag: existing, created: false, events: [] };
    }
  }

  throw new Error(
    "tags query: tag could not be found or created after unique-name conflict retries",
  );
}

/** Finds existing Tags of a Space by trimmed case-insensitive names without creating any Tag. */
export async function findTagsByNames(
  db: Db,
  spaceId: string,
  names: readonly string[],
): Promise<readonly TagRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!Array.isArray(names)) {
    throw new TagsQueryError("invalid_input", "tags query: names must be an array");
  }
  const normalizedSet = new Set<string>();
  for (const name of names) {
    if (typeof name !== "string") {
      throw new TagsQueryError("invalid_input", "tags query: name must be a string");
    }
    if (name.includes("\u0000") || hasUnpairedSurrogate(name)) {
      throw new TagsQueryError(
        "invalid_input",
        "tags query: name must not contain NUL characters or unpaired UTF-16 surrogates",
      );
    }
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      throw new TagsQueryError("invalid_input", "tags query: name must be a non-blank string");
    }
    normalizedSet.add(trimmed.toLowerCase());
  }
  const lowered = [...normalizedSet];
  if (lowered.length === 0) return [];
  if (lowered.length <= TAGS_IN_BATCH_SIZE) {
    return db
      .select()
      .from(tags)
      .where(
        combineAnd([
          eq(tags.spaceId, validSpaceId),
          inArray(sql`lower(btrim(${tags.name}))`, lowered),
        ]),
      )
      .orderBy(sql`lower(${tags.name}) asc`, asc(tags.id));
  }
  const found: TagRow[] = [];
  for (let at = 0; at < lowered.length; at += TAGS_IN_BATCH_SIZE) {
    const batch = lowered.slice(at, at + TAGS_IN_BATCH_SIZE);
    const rows = await db
      .select()
      .from(tags)
      .where(
        combineAnd([
          eq(tags.spaceId, validSpaceId),
          inArray(sql`lower(btrim(${tags.name}))`, batch),
        ]),
      );
    found.push(...rows);
  }
  return found.sort((left, right) => {
    const leftName = left.name.toLowerCase();
    const rightName = right.name.toLowerCase();
    if (leftName < rightName) return -1;
    if (leftName > rightName) return 1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

/** Lists the Tags attached to one visible Transaction within a Space ordered by name case-insensitively and then by id. */
export async function listTagsForTransaction(
  db: Db,
  spaceId: string,
  transactionId: string,
): Promise<readonly TagRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");
  return db
    .select({
      id: tags.id,
      spaceId: tags.spaceId,
      name: tags.name,
    })
    .from(transactionTags)
    .innerJoin(
      transactions,
      combineAnd([
        eq(transactions.spaceId, transactionTags.spaceId),
        eq(transactions.id, transactionTags.transactionId),
      ]),
    )
    .innerJoin(
      tags,
      combineAnd([eq(tags.id, transactionTags.tagId), eq(tags.spaceId, transactionTags.spaceId)]),
    )
    .where(
      combineAnd([
        eq(transactionTags.spaceId, validSpaceId),
        eq(transactionTags.transactionId, validTransactionId),
        visibleTransactionsWhere(),
      ]),
    )
    .orderBy(sql`lower(${tags.name}) asc`, asc(tags.id));
}

function requireLockedFields(
  lockedFieldsById: ReadonlyMap<string, readonly string[]>,
  transactionId: string,
): readonly string[] {
  const locked = lockedFieldsById.get(transactionId);
  if (locked === undefined) {
    throw new Error(`tags query: missing locked_fields for locked transaction ${transactionId}`);
  }
  return locked;
}

/** Replaces a visible Transaction's complete Tag set atomically, returning its reversible `transaction.updated` event when tags change or `events: []` on a no-op (null when hidden or absent). */
export async function setTransactionTags(
  db: Db,
  spaceId: string,
  transactionId: string,
  tagIds: readonly string[],
): Promise<SetTransactionTagsResult | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");
  const uniqueTagIds = normalizeUniqueUuids(tagIds, "invalid_tag_id", "tagIds");

  return db.transaction(async (tx) => {
    const { missingIds, lockedFieldsById } = await lockVisibleTransactions(tx, validSpaceId, [
      validTransactionId,
    ]);
    if (missingIds.length > 0) {
      return null;
    }

    await assertTagsInSpace(tx, validSpaceId, uniqueTagIds);

    const existingLinks = await tx
      .select({ tagId: transactionTags.tagId })
      .from(transactionTags)
      .where(
        combineAnd([
          eq(transactionTags.spaceId, validSpaceId),
          eq(transactionTags.transactionId, validTransactionId),
        ]),
      );
    const existingSet = new Set(existingLinks.map((row) => row.tagId));
    const desiredSet = new Set(uniqueTagIds);

    const toRemove = [...existingSet].filter((id) => !desiredSet.has(id));
    const toAdd = uniqueTagIds.filter((id) => !existingSet.has(id));

    const actuallyRemoved: string[] = [];
    for (let at = 0; at < toRemove.length; at += TAGS_IN_BATCH_SIZE) {
      const batch = toRemove.slice(at, at + TAGS_IN_BATCH_SIZE);
      const deletedRows = await tx
        .delete(transactionTags)
        .where(
          combineAnd([
            eq(transactionTags.spaceId, validSpaceId),
            eq(transactionTags.transactionId, validTransactionId),
            inArray(transactionTags.tagId, batch),
          ]),
        )
        .returning({ tagId: transactionTags.tagId });
      for (const row of deletedRows) actuallyRemoved.push(row.tagId);
    }

    const actuallyAdded: string[] = [];
    for (let at = 0; at < toAdd.length; at += TRANSACTION_TAGS_INSERT_ROWS_PER_STATEMENT) {
      const batch = toAdd.slice(at, at + TRANSACTION_TAGS_INSERT_ROWS_PER_STATEMENT);
      const insertedRows = await tx
        .insert(transactionTags)
        .values(
          batch.map((tagId) => ({
            spaceId: validSpaceId,
            transactionId: validTransactionId,
            tagId,
          })),
        )
        .onConflictDoNothing({
          target: [transactionTags.spaceId, transactionTags.transactionId, transactionTags.tagId],
        })
        .returning({ tagId: transactionTags.tagId });
      for (const row of insertedRows) actuallyAdded.push(row.tagId);
    }

    const listed = await listTagsForTransaction(tx, validSpaceId, validTransactionId);
    if (actuallyRemoved.length === 0 && actuallyAdded.length === 0) {
      return { tags: listed, events: [] };
    }

    const afterTagIds = listed.map((row) => row.id).sort();
    const addedSet = new Set(actuallyAdded);
    const beforeSet = new Set(afterTagIds.filter((id) => !addedSet.has(id)));
    for (const id of actuallyRemoved) {
      beforeSet.add(id);
    }
    const beforeTagIds = [...beforeSet].sort();
    const event = buildTransactionUpdatedEvent({
      transactionId: validTransactionId,
      diff: [{ field: "tags", old: beforeTagIds, new: afterTagIds }],
      lockedFields: requireLockedFields(lockedFieldsById, validTransactionId),
      undo: {
        transactionId: validTransactionId,
        tags: { op: "set", before: beforeTagIds, after: afterTagIds },
      },
    });
    return { tags: listed, events: [event] };
  });
}

/** Attaches Tags to visible Transactions atomically and returns one reversible `transaction.updated` event per modified Transaction. */
export async function addTransactionTags(
  db: Db,
  spaceId: string,
  transactionIds: readonly [string, ...string[]],
  tagIds: readonly string[],
): Promise<AddTransactionTagsResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const uniqueTransactionIds = normalizeUniqueUuids(
    transactionIds,
    "invalid_transaction_id",
    "transactionIds",
  );
  if (uniqueTransactionIds.length === 0) {
    throw new TagsQueryError("invalid_input", "tags query: transactionIds must not be empty");
  }
  const uniqueTagIds = normalizeUniqueUuids(tagIds, "invalid_tag_id", "tagIds");

  return db.transaction(async (tx) => {
    const { missingIds, lockedFieldsById } = await lockVisibleTransactions(
      tx,
      validSpaceId,
      uniqueTransactionIds,
    );
    const [firstMissing, ...restMissing] = missingIds;
    if (firstMissing !== undefined) {
      return {
        ok: false,
        updatedTransactionIds: [],
        missingTransactionIds: [firstMissing, ...restMissing],
        addedPairs: [],
        addedCount: 0,
        events: [],
      };
    }

    await assertTagsInSpace(tx, validSpaceId, uniqueTagIds);
    if (uniqueTagIds.length === 0) {
      return {
        ok: true,
        updatedTransactionIds: [],
        missingTransactionIds: [],
        addedPairs: [],
        addedCount: 0,
        events: [],
      };
    }

    const beforeByTxn = await loadExistingTransactionTags(tx, validSpaceId, uniqueTransactionIds);

    const pairs: Array<{ spaceId: string; transactionId: string; tagId: string }> = [];
    for (const transactionId of uniqueTransactionIds) {
      for (const tagId of uniqueTagIds) {
        pairs.push({ spaceId: validSpaceId, transactionId, tagId });
      }
    }

    const inserted: TransactionTagLink[] = [];
    for (let at = 0; at < pairs.length; at += TRANSACTION_TAGS_INSERT_ROWS_PER_STATEMENT) {
      const batchInserted = await tx
        .insert(transactionTags)
        .values(pairs.slice(at, at + TRANSACTION_TAGS_INSERT_ROWS_PER_STATEMENT))
        .onConflictDoNothing({
          target: [transactionTags.spaceId, transactionTags.transactionId, transactionTags.tagId],
        })
        .returning({
          transactionId: transactionTags.transactionId,
          tagId: transactionTags.tagId,
        });
      inserted.push(...batchInserted);
    }

    const addedByTxn = new Map<string, string[]>();
    for (const row of inserted) {
      const list = addedByTxn.get(row.transactionId) ?? [];
      list.push(row.tagId);
      addedByTxn.set(row.transactionId, list);
    }

    const addedPairs = [...inserted].sort(compareTagLinks);
    const updatedTransactionIds: string[] = [];
    const events: DomainEvent[] = [];
    for (const txnId of uniqueTransactionIds) {
      const addedList = addedByTxn.get(txnId);
      if (addedList === undefined || addedList.length === 0) continue;
      const sortedAdded = [...addedList].sort();
      const [firstAdded, ...restAdded] = sortedAdded;
      if (firstAdded === undefined) continue;
      updatedTransactionIds.push(txnId);
      const beforeSet = beforeByTxn.get(txnId) ?? new Set<string>();
      const beforeTagIds = [...beforeSet].sort();
      const afterTagIds = [...new Set([...beforeSet, firstAdded, ...restAdded])].sort();
      events.push(
        buildTransactionUpdatedEvent({
          transactionId: txnId,
          diff: [{ field: "tags", old: beforeTagIds, new: afterTagIds }],
          lockedFields: requireLockedFields(lockedFieldsById, txnId),
          undo: {
            transactionId: txnId,
            tags: { op: "detach", tagIds: [firstAdded, ...restAdded] },
          },
        }),
      );
    }

    return {
      ok: true,
      updatedTransactionIds,
      missingTransactionIds: [],
      addedPairs,
      addedCount: addedPairs.length,
      events,
    };
  });
}

/** Detaches Tags from visible Transactions atomically and returns one reversible `transaction.updated` event per modified Transaction. */
export async function removeTransactionTags(
  db: Db,
  spaceId: string,
  transactionIds: readonly [string, ...string[]],
  tagIds: readonly string[],
): Promise<RemoveTransactionTagsResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const uniqueTransactionIds = normalizeUniqueUuids(
    transactionIds,
    "invalid_transaction_id",
    "transactionIds",
  );
  if (uniqueTransactionIds.length === 0) {
    throw new TagsQueryError("invalid_input", "tags query: transactionIds must not be empty");
  }
  const uniqueTagIds = normalizeUniqueUuids(tagIds, "invalid_tag_id", "tagIds");

  return db.transaction(async (tx) => {
    const { missingIds, lockedFieldsById } = await lockVisibleTransactions(
      tx,
      validSpaceId,
      uniqueTransactionIds,
    );
    const [firstMissing, ...restMissing] = missingIds;
    if (firstMissing !== undefined) {
      return {
        ok: false,
        updatedTransactionIds: [],
        missingTransactionIds: [firstMissing, ...restMissing],
        removedPairs: [],
        removedCount: 0,
        events: [],
      };
    }

    if (uniqueTagIds.length === 0) {
      return {
        ok: true,
        updatedTransactionIds: [],
        missingTransactionIds: [],
        removedPairs: [],
        removedCount: 0,
        events: [],
      };
    }

    const beforeByTxn = await loadExistingTransactionTags(tx, validSpaceId, uniqueTransactionIds);

    const deleted: TransactionTagLink[] = [];
    for (let txnAt = 0; txnAt < uniqueTransactionIds.length; txnAt += TAGS_IN_BATCH_SIZE) {
      const txnBatch = uniqueTransactionIds.slice(txnAt, txnAt + TAGS_IN_BATCH_SIZE);
      for (let tagAt = 0; tagAt < uniqueTagIds.length; tagAt += TAGS_IN_BATCH_SIZE) {
        const tagBatch = uniqueTagIds.slice(tagAt, tagAt + TAGS_IN_BATCH_SIZE);
        const batchDeleted = await tx
          .delete(transactionTags)
          .where(
            combineAnd([
              eq(transactionTags.spaceId, validSpaceId),
              inArray(transactionTags.transactionId, txnBatch),
              inArray(transactionTags.tagId, tagBatch),
            ]),
          )
          .returning({
            transactionId: transactionTags.transactionId,
            tagId: transactionTags.tagId,
          });
        deleted.push(...batchDeleted);
      }
    }

    const removedByTxn = new Map<string, string[]>();
    for (const row of deleted) {
      const list = removedByTxn.get(row.transactionId) ?? [];
      list.push(row.tagId);
      removedByTxn.set(row.transactionId, list);
    }

    const removedPairs = [...deleted].sort(compareTagLinks);
    const updatedTransactionIds: string[] = [];
    const events: DomainEvent[] = [];
    for (const txnId of uniqueTransactionIds) {
      const removedList = removedByTxn.get(txnId);
      if (removedList === undefined || removedList.length === 0) continue;
      const sortedRemoved = [...removedList].sort();
      const [firstRemoved, ...restRemoved] = sortedRemoved;
      if (firstRemoved === undefined) continue;
      updatedTransactionIds.push(txnId);
      const removedSet = new Set(sortedRemoved);
      const beforeSet = new Set([...(beforeByTxn.get(txnId) ?? []), ...sortedRemoved]);
      const beforeTagIds = [...beforeSet].sort();
      const afterTagIds = beforeTagIds.filter((id) => !removedSet.has(id));
      events.push(
        buildTransactionUpdatedEvent({
          transactionId: txnId,
          diff: [{ field: "tags", old: beforeTagIds, new: afterTagIds }],
          lockedFields: requireLockedFields(lockedFieldsById, txnId),
          undo: {
            transactionId: txnId,
            tags: { op: "attach", tagIds: [firstRemoved, ...restRemoved] },
          },
        }),
      );
    }

    return {
      ok: true,
      updatedTransactionIds,
      missingTransactionIds: [],
      removedPairs,
      removedCount: removedPairs.length,
      events,
    };
  });
}
