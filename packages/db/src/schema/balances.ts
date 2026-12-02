// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Source: packages/supabase/supabase/schemas/11_balances.sql

import { char, date, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";

import { minorUnits } from "../types";
import { ACCOUNT_BALANCE_SOURCES, VALUATION_KINDS } from "../vocabularies";

export const accountBalancesDaily = pgTable(
  "account_balances_daily",
  {
    spaceId: uuid("space_id").notNull(),
    accountId: uuid("account_id").notNull(),
    date: date("date").notNull(),
    balanceMinor: minorUnits("balance_minor").notNull(),
    holdingsMinor: minorUnits("holdings_minor"),
    currency: char("currency", { length: 3 }).notNull(),
    source: text("source", { enum: ACCOUNT_BALANCE_SOURCES }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "account_balances_daily_pkey",
      columns: [table.spaceId, table.accountId, table.date],
    }),
  ],
);

export const valuations = pgTable(
  "valuations",
  {
    spaceId: uuid("space_id").notNull(),
    accountId: uuid("account_id").notNull(),
    date: date("date").notNull(),
    valueMinor: minorUnits("value_minor").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    kind: text("kind", { enum: VALUATION_KINDS }).notNull(),
    note: text("note"),
  },
  (table) => [
    primaryKey({ name: "valuations_pkey", columns: [table.spaceId, table.accountId, table.date] }),
  ],
);
