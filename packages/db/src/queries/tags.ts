import { asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { tags, transactions, transactionTags } from "../schema";
import type { Db } from "./db";
import { visibleTransactionsWhere } from "./transactions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TAG_FIND_OR_CREATE_ATTEMPTS = 3;

export type TagsQueryErrorCode =
  | "invalid_space_id"
  | "invalid_transaction_id"
  | "invalid_tag_id"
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
    }
  | {
      readonly ok: false;
      readonly updatedTransactionIds: readonly [];
      readonly missingTransactionIds: readonly [string, ...string[]];
      readonly addedPairs: readonly [];
      readonly addedCount: 0;
    };

export type RemoveTransactionTagsResult =
  | {
      readonly ok: true;
      readonly updatedTransactionIds: readonly string[];
      readonly missingTransactionIds: readonly [];
      readonly removedPairs: readonly TransactionTagLink[];
      readonly removedCount: number;
    }
  | {
      readonly ok: false;
      readonly updatedTransactionIds: readonly [];
      readonly missingTransactionIds: readonly [string, ...string[]];
      readonly removedPairs: readonly [];
      readonly removedCount: 0;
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
  const rows = await tx
    .select({ id: tags.id })
    .from(tags)
    .where(combineAnd([eq(tags.spaceId, spaceId), inArray(tags.id, [...tagIds])]))
    .orderBy(asc(tags.id))
    .for("share");
  if (rows.length !== tagIds.length) {
    throw new TagsQueryError("invalid_tag_id", "tags query: every tagId must belong to this Space");
  }
}

async function lockVisibleTransactions(
  tx: Db,
  spaceId: string,
  transactionIds: readonly string[],
): Promise<readonly string[]> {
  const locked = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.spaceId, spaceId),
        inArray(transactions.id, [...transactionIds]),
        visibleTransactionsWhere(),
      ]),
    )
    .orderBy(asc(transactions.id))
    .for("update");
  const found = new Set(locked.map((row) => row.id));
  return transactionIds.filter((id) => !found.has(id));
}

/** Lists all Tags of one Space ordered by name case-insensitively and then by id. */
export async function listTags(db: Db, spaceId: string): Promise<readonly TagRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  return db
    .select()
    .from(tags)
    .where(eq(tags.spaceId, validSpaceId))
    .orderBy(sql`lower(${tags.name}) asc`, asc(tags.id));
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

/** Finds an existing Tag of a Space by trimmed case-insensitive name or creates it race-safely. */
export async function findOrCreateTagByName(
  db: Db,
  spaceId: string,
  name: string,
): Promise<TagRow> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (typeof name !== "string") {
    throw new TagsQueryError("invalid_input", "tags query: name must be a string");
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
      return parseReturnedTagRow(insertedRaw);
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
      return existing;
    }
  }

  throw new Error(
    "tags query: tag could not be found or created after unique-name conflict retries",
  );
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

/** Replaces a visible Transaction's complete Tag set atomically, returning null when the Transaction is absent, foreign, or hidden. */
export async function setTransactionTags(
  db: Db,
  spaceId: string,
  transactionId: string,
  tagIds: readonly string[],
): Promise<readonly TagRow[] | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");
  const uniqueTagIds = normalizeUniqueUuids(tagIds, "invalid_tag_id", "tagIds");

  return db.transaction(async (tx) => {
    const missing = await lockVisibleTransactions(tx, validSpaceId, [validTransactionId]);
    if (missing.length > 0) {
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

    if (toRemove.length > 0) {
      await tx
        .delete(transactionTags)
        .where(
          combineAnd([
            eq(transactionTags.spaceId, validSpaceId),
            eq(transactionTags.transactionId, validTransactionId),
            inArray(transactionTags.tagId, toRemove),
          ]),
        );
    }

    if (toAdd.length > 0) {
      await tx
        .insert(transactionTags)
        .values(
          toAdd.map((tagId) => ({
            spaceId: validSpaceId,
            transactionId: validTransactionId,
            tagId,
          })),
        )
        .onConflictDoNothing({
          target: [transactionTags.spaceId, transactionTags.transactionId, transactionTags.tagId],
        });
    }

    return listTagsForTransaction(tx, validSpaceId, validTransactionId);
  });
}

/** Attaches a set of Tags to one or more visible Transactions of a Space atomically (all-or-nothing on missing, foreign, or hidden ids). */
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
    const [firstMissing, ...restMissing] = await lockVisibleTransactions(
      tx,
      validSpaceId,
      uniqueTransactionIds,
    );
    if (firstMissing !== undefined) {
      return {
        ok: false,
        updatedTransactionIds: [],
        missingTransactionIds: [firstMissing, ...restMissing],
        addedPairs: [],
        addedCount: 0,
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
      };
    }

    const pairs: Array<{ spaceId: string; transactionId: string; tagId: string }> = [];
    for (const transactionId of uniqueTransactionIds) {
      for (const tagId of uniqueTagIds) {
        pairs.push({ spaceId: validSpaceId, transactionId, tagId });
      }
    }

    const inserted = await tx
      .insert(transactionTags)
      .values(pairs)
      .onConflictDoNothing({
        target: [transactionTags.spaceId, transactionTags.transactionId, transactionTags.tagId],
      })
      .returning({
        transactionId: transactionTags.transactionId,
        tagId: transactionTags.tagId,
      });

    const touchedIds = new Set(inserted.map((row) => row.transactionId));
    const addedPairs = [...inserted].sort(compareTagLinks);

    return {
      ok: true,
      updatedTransactionIds: uniqueTransactionIds.filter((id) => touchedIds.has(id)),
      missingTransactionIds: [],
      addedPairs,
      addedCount: addedPairs.length,
    };
  });
}

/** Detaches a set of Tags from one or more visible Transactions of a Space atomically (all-or-nothing on missing, foreign, or hidden ids). */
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
    const [firstMissing, ...restMissing] = await lockVisibleTransactions(
      tx,
      validSpaceId,
      uniqueTransactionIds,
    );
    if (firstMissing !== undefined) {
      return {
        ok: false,
        updatedTransactionIds: [],
        missingTransactionIds: [firstMissing, ...restMissing],
        removedPairs: [],
        removedCount: 0,
      };
    }

    if (uniqueTagIds.length === 0) {
      return {
        ok: true,
        updatedTransactionIds: [],
        missingTransactionIds: [],
        removedPairs: [],
        removedCount: 0,
      };
    }

    const deleted = await tx
      .delete(transactionTags)
      .where(
        combineAnd([
          eq(transactionTags.spaceId, validSpaceId),
          inArray(transactionTags.transactionId, [...uniqueTransactionIds]),
          inArray(transactionTags.tagId, [...uniqueTagIds]),
        ]),
      )
      .returning({
        transactionId: transactionTags.transactionId,
        tagId: transactionTags.tagId,
      });

    const touchedIds = new Set(deleted.map((row) => row.transactionId));
    const removedPairs = [...deleted].sort(compareTagLinks);

    return {
      ok: true,
      updatedTransactionIds: uniqueTransactionIds.filter((id) => touchedIds.has(id)),
      missingTransactionIds: [],
      removedPairs,
      removedCount: removedPairs.length,
    };
  });
}
