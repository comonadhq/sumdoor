// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
// NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
// a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
// as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
// read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
// back with each inner array as one comma-joined string (round-trip.test.ts).
// Source: packages/supabase/supabase/schemas/14_exports.sql

import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { EXPORT_DELIMITERS, EXPORT_KINDS, IMPORT_BATCH_STATUSES } from "../vocabularies";

export const exports = pgTable("exports", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  kind: text("kind", { enum: EXPORT_KINDS }).notNull(),
  status: text("status", { enum: IMPORT_BATCH_STATUSES })
    .notNull()
    .default(sql`'pending'::text`),
  path: text("path").generatedAlwaysAs(
    sql`((((space_id)::text || '/exports/'::text) || (id)::text) || '.zip'::text)`,
  ),
  rowCount: integer("row_count"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }),
  delimiter: text("delimiter", { enum: EXPORT_DELIMITERS }).notNull(),
  transactionIds: uuid("transaction_ids").array(),
});
