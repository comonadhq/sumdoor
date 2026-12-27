// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/85_activities.sql

import { sql } from "drizzle-orm";
import { pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import {
  ACTIVITY_ACTOR_KINDS,
  ACTIVITY_BANDS,
  ACTIVITY_DOORS,
  ACTIVITY_STATUSES,
} from "../vocabularies";

export const activities = pgTable("activities", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  type: text("type").notNull(),
  band: text("band", { enum: ACTIVITY_BANDS }).notNull(),
  priority: smallint("priority").notNull(),
  actorKind: text("actor_kind", { enum: ACTIVITY_ACTOR_KINDS }).notNull(),
  actorId: uuid("actor_id"),
  door: text("door", { enum: ACTIVITY_DOORS }),
  payload: jsonbValue("payload")
    .notNull()
    .default(sql`'{}'::jsonb`),
  undo: jsonbValue("undo"),
  status: text("status", { enum: ACTIVITY_STATUSES }),
  groupId: text("group_id"),
  dedupKey: text("dedup_key").notNull(),
  correlationId: text("correlation_id").notNull(),
  userId: uuid("user_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
