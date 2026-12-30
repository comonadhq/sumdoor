// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/41_recurring_events.sql

import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { SERIES_EVENT_KINDS } from "../vocabularies";

export const recurringEvents = pgTable("recurring_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  seriesId: uuid("series_id").notNull(),
  kind: text("kind", { enum: SERIES_EVENT_KINDS }).notNull(),
  at: timestamp("at", { withTimezone: true, mode: "string" }).notNull(),
  payload: jsonbValue("payload").notNull(),
});
