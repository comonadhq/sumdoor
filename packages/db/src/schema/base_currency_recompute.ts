// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/27_base_currency_recompute.sql

import { sql } from "drizzle-orm";
import { char, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { BASE_CURRENCY_RUN_STATUSES } from "../vocabularies";

export const baseCurrencyRuns = pgTable("base_currency_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  fromCurrency: char("from_currency", { length: 3 }).notNull(),
  toCurrency: char("to_currency", { length: 3 }).notNull(),
  status: text("status", { enum: BASE_CURRENCY_RUN_STATUSES })
    .notNull()
    .default(sql`'running'::text`),
  rowsTotal: integer("rows_total")
    .notNull()
    .default(sql`0`),
  rowsRecomputed: integer("rows_recomputed")
    .notNull()
    .default(sql`0`),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
  progressedAt: timestamp("progressed_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});
