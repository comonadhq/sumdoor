// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/45_duplicate_candidates.sql

import { sql } from "drizzle-orm";
import { doublePrecision, pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { DUPLICATE_CANDIDATE_STATUSES } from "../vocabularies";

export const duplicateCandidates = pgTable("duplicate_candidates", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  aId: uuid("a_id").notNull(),
  bId: uuid("b_id").notNull(),
  tier: smallint("tier").notNull(),
  score: doublePrecision("score").notNull(),
  evidence: jsonbValue("evidence").notNull(),
  status: text("status", { enum: DUPLICATE_CANDIDATE_STATUSES })
    .notNull()
    .default(sql`'open'::text`),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
