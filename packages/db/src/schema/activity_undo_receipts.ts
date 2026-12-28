// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/86_activity_undo_receipts.sql

import { pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";

export const activityUndoReceipts = pgTable(
  "activity_undo_receipts",
  {
    spaceId: uuid("space_id").notNull(),
    activityId: uuid("activity_id").notNull(),
  },
  (table) => [
    primaryKey({ name: "activity_undo_receipts_pkey", columns: [table.spaceId, table.activityId] }),
  ],
);
