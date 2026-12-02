// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
// NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
// a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
// as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
// read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
// back with each inner array as one comma-joined string (round-trip.test.ts).
// Source: packages/supabase/supabase/schemas/04_spaces.sql

import { sql } from "drizzle-orm";
import { char, date, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { SPACE_PLANS } from "../vocabularies";

export const spaces = pgTable("spaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  name: text("name"),
  baseCurrency: char("base_currency", { length: 3 }),
  homeCountry: char("home_country", { length: 2 }),
  inboxSlug: text("inbox_slug").notNull(),
  inboxSlugRotatedAt: timestamp("inbox_slug_rotated_at", { withTimezone: true, mode: "string" }),
  plan: text("plan", { enum: SPACE_PLANS })
    .notNull()
    .default(sql`'beta'::text`),
  flags: text("flags")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  settings: jsonbValue("settings")
    .notNull()
    .default(sql`'{}'::jsonb`),
  lastActiveAt: date("last_active_at"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
