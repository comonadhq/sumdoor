// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/66_match_suggestions.sql

import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { MATCH_SUGGESTION_STATUSES, MATCH_TYPES } from "../vocabularies";

export const matchSuggestions = pgTable("match_suggestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  inboxItemId: uuid("inbox_item_id").notNull(),
  transactionId: uuid("transaction_id").notNull(),
  nameScore: integer("name_score").notNull(),
  amountScore: integer("amount_score").notNull(),
  dateScore: integer("date_score").notNull(),
  currencyScore: integer("currency_score").notNull(),
  confidence: integer("confidence").notNull(),
  matchType: text("match_type", { enum: MATCH_TYPES }).notNull(),
  evidence: jsonbValue("evidence").notNull(),
  status: text("status", { enum: MATCH_SUGGESTION_STATUSES })
    .notNull()
    .default(sql`'open'::text`),
  decidedAt: timestamp("decided_at", { withTimezone: true, mode: "string" }),
});
