// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Source: packages/supabase/supabase/schemas/18_import_batches.sql

import { sql } from "drizzle-orm";
import { date, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import {
  IMPORT_BATCH_SIGNAGES,
  IMPORT_BATCH_SOURCES,
  IMPORT_BATCH_STATUSES,
} from "../vocabularies";

export const importBatches = pgTable("import_batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  accountId: uuid("account_id").notNull(),
  source: text("source", { enum: IMPORT_BATCH_SOURCES }).notNull(),
  filePath: text("file_path"),
  fileSha256: text("file_sha256").notNull(),
  mapping: jsonbValue("mapping")
    .notNull()
    .default(sql`'{}'::jsonb`),
  signage: text("signage", { enum: IMPORT_BATCH_SIGNAGES }).notNull(),
  rowCount: integer("row_count")
    .notNull()
    .default(sql`0`),
  invalidRows: jsonbValue("invalid_rows")
    .notNull()
    .default(sql`'[]'::jsonb`),
  status: text("status", { enum: IMPORT_BATCH_STATUSES }).notNull(),
  undoneAt: timestamp("undone_at", { withTimezone: true, mode: "string" }),
  supersededFromDate: date("superseded_from_date"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
