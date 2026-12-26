import type { Db } from "@sumdoor/db/queries/db";
import { listTags, type TagRow } from "@sumdoor/db/queries/tags";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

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

const tagOf = ({ id, name }: TagRow): Tag => ({ id, name });

export async function readTags(db: Db, spaceId: string): Promise<TagsRead> {
  const rows = await listTags(db, spaceId);
  return rows.length === 0 ? { state: "empty" } : { state: "ready", data: rows.map(tagOf) };
}
