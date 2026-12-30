import { and, eq, sql } from "drizzle-orm";

import { spaces } from "../schema";
import type { Db } from "./db";

export async function patchNotificationSettings(
  db: Db,
  spaceId: string,
  patch: Readonly<Record<string, unknown>>,
) {
  const current = sql`coalesce(nullif(${spaces.settings}->'notifications','null'::jsonb),'{}'::jsonb)`;
  const merged = sql`jsonb_strip_nulls(${current} || ${JSON.stringify(patch)}::jsonb)`;
  const rows = await db
    .update(spaces)
    .set({ settings: sql`jsonb_set(${spaces.settings},'{notifications}',${merged})` })
    .where(and(eq(spaces.id, spaceId), sql`${current} is distinct from ${merged}`))
    .returning({ id: spaces.id });
  return rows.length === 1;
}
