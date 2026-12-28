// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/16_transfer_suggestions.sql

import { sql } from "drizzle-orm";
import { numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { TRANSFER_KINDS, TRANSFER_SUGGESTION_STATUSES } from "../vocabularies";

export const transferSuggestions = pgTable("transfer_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  aId: uuid("a_id").notNull(),
  bId: uuid("b_id").notNull(),
  kind: text("kind", { enum: TRANSFER_KINDS }).notNull(),
  score: numeric("score", { precision: 5, scale: 4 }).notNull(),
  evidence: jsonbValue("evidence")
    .notNull()
    .default(sql`'{}'::jsonb`),
  status: text("status", { enum: TRANSFER_SUGGESTION_STATUSES }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const rejectedTransfers = pgTable("rejected_transfers", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  aId: uuid("a_id").notNull(),
  bId: uuid("b_id").notNull(),
  reason: text("reason"),
  at: timestamp("at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
