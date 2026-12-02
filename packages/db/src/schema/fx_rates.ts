// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Source: packages/supabase/supabase/schemas/25_fx_rates.sql

import { char, date, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

import { fxRate } from "../types";
import { FX_RATE_PROVIDERS } from "../vocabularies";

export const fxRates = pgTable(
  "fx_rates",
  {
    date: date("date").notNull(),
    base: char("base", { length: 3 }).notNull(),
    quote: char("quote", { length: 3 }).notNull(),
    rate: fxRate("rate").notNull(),
    provider: text("provider", { enum: FX_RATE_PROVIDERS }).notNull(),
  },
  (table) => [
    primaryKey({ name: "fx_rates_pkey", columns: [table.date, table.base, table.quote] }),
  ],
);
