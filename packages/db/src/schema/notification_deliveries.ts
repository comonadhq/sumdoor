// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/88_notification_deliveries.sql

import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import {
  DELIVERY_DETAILS,
  DELIVERY_REASONS,
  DELIVERY_STATUSES,
  NOTIFICATION_CHANNELS,
} from "../vocabularies";

export const notificationDeliveries = pgTable("notification_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  activityId: uuid("activity_id"),
  channel: text("channel", { enum: NOTIFICATION_CHANNELS }).notNull(),
  combineKey: text("combine_key"),
  combinedIntoId: uuid("combined_into_id"),
  status: text("status", { enum: DELIVERY_STATUSES }).notNull(),
  reason: text("reason", { enum: DELIVERY_REASONS }),
  detail: text("detail", { enum: DELIVERY_DETAILS })
    .notNull()
    .default(sql`'minimal'::text`),
  scheduledFor: timestamp("scheduled_for", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
  attempts: integer("attempts")
    .notNull()
    .default(sql`0`),
  firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true, mode: "string" }),
  providerMessageId: text("provider_message_id"),
  sentAt: timestamp("sent_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
  linkKeyVersion: integer("link_key_version"),
});
