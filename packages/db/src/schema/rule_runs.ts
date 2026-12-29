// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/34_rule_runs.sql

import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { RULE_FAILURE_CODES, RULE_RUN_STATUSES } from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const ruleRuns = pgTable("rule_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  ruleId: uuid("rule_id").notNull(),
  mutationId: uuid("mutation_id").notNull(),
  requestHash: text("request_hash").notNull(),
  previewRevision: text("preview_revision").notNull(),
  targetIds: uuid("target_ids").array().notNull(),
  status: text("status", { enum: RULE_RUN_STATUSES }).notNull(),
  failureCode: text("failure_code", { enum: RULE_FAILURE_CODES }),
  at: timestamp("at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  affectedCount: integer("affected_count")
    .notNull()
    .default(sql`0`),
  appliedIds: uuid("applied_ids")
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`),
  actionCodes: text("action_codes")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  skipped: jsonbValue("skipped")
    .notNull()
    .default(sql`'[]'::jsonb`),
  undo: jsonbValue("undo"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
