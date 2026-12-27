// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/02_currencies.sql

import { boolean, char, pgTable, smallint, text } from "drizzle-orm/pg-core";

export const currencies = pgTable("currencies", {
  code: char("code", { length: 3 }).primaryKey(),
  exponent: smallint("exponent").notNull(),
  isIso: boolean("is_iso").notNull(),
  name: text("name").notNull(),
  symbol: text("symbol"),
});

export const countries = pgTable("countries", {
  code: char("code", { length: 2 }).primaryKey(),
});
