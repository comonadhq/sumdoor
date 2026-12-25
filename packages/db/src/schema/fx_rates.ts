// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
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
