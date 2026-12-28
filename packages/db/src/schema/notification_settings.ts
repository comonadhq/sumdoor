// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/87_notification_settings.sql

import { boolean, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";

import { NOTIFICATION_CHANNELS } from "../vocabularies";

export const notificationSettings = pgTable(
  "notification_settings",
  {
    spaceId: uuid("space_id").notNull(),
    type: text("type").notNull(),
    channel: text("channel", { enum: NOTIFICATION_CHANNELS }).notNull(),
    enabled: boolean("enabled").notNull(),
  },
  (table) => [
    primaryKey({
      name: "notification_settings_pkey",
      columns: [table.spaceId, table.type, table.channel],
    }),
  ],
);
