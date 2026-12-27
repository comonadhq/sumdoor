import type { Db } from "@sumdoor/db/queries/db";
import {
  listTags,
  type TagRow,
  TAGS_LIST_MAX_LIMIT,
  TAGS_SEARCH_MAX_LENGTH,
  TagsQueryError,
} from "@sumdoor/db/queries/tags";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { isStorableText, type Refused, refused } from "./accounts";

export const TAG = z.object({
  id: z.guid(),
  name: z.string(),
});

export type Tag = z.output<typeof TAG>;

export const TAGS_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: z.array(TAG) }),
  z.object({ state: z.literal("empty") }),
]) satisfies z.ZodType<Read<readonly Tag[]>>;

export type TagsRead = z.output<typeof TAGS_READ>;

export const TAGS_LIST_INPUT = z.strictObject({
  search: z
    .string()
    .trim()
    .min(1)
    .max(TAGS_SEARCH_MAX_LENGTH)
    .refine(isStorableText, {
      error: "search is valid text with at least one visible character",
    })
    .optional(),
  afterId: z.guid().optional(),
  limit: z.int().min(1).max(TAGS_LIST_MAX_LIMIT).optional(),
});

export type TagsListInput = z.output<typeof TAGS_LIST_INPUT>;

const tagOf = ({ id, name }: TagRow): Tag => ({ id, name });

export async function readTags(
  db: Db,
  spaceId: string,
  input: TagsListInput = {},
): Promise<{ readonly ok: true; readonly read: TagsRead } | Refused> {
  try {
    const rows = await listTags(db, spaceId, input);
    return {
      ok: true,
      read: rows.length === 0 ? { state: "empty" } : { state: "ready", data: rows.map(tagOf) },
    };
  } catch (error) {
    if (error instanceof TagsQueryError && error.code === "invalid_after_id") {
      return refused({
        code: "BAD_REQUEST",
        reason: "afterId: no Tag of this Space has this id",
      });
    }
    throw error;
  }
}
