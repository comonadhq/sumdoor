// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/67_inbox_blocklist.sql

import { pgTable, text, uuid } from "drizzle-orm/pg-core";

export const inboxBlocklist = pgTable("inbox_blocklist", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  senderPattern: text("sender_pattern").notNull(),
  reason: text("reason"),
});
