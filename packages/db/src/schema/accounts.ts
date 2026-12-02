// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Source: packages/supabase/supabase/schemas/10_accounts.sql

import { sql } from "drizzle-orm";
import { boolean, char, date, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { minorUnits } from "../types";
import { ACCOUNT_CLASSIFICATIONS, ACCOUNT_KINDS, COST_BASIS_METHODS } from "../vocabularies";

export const wallets = pgTable("wallets", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  name: text("name").notNull(),
  institutionId: uuid("institution_id"),
});

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  connectionId: uuid("connection_id"),
  walletId: uuid("wallet_id"),
  providerAccountId: text("provider_account_id"),
  persistentAccountId: text("persistent_account_id"),
  mask: text("mask"),
  name: text("name").notNull(),
  kind: text("kind", { enum: ACCOUNT_KINDS }).notNull(),
  classification: text("classification", { enum: ACCOUNT_CLASSIFICATIONS }).notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  currentMinor: minorUnits("current_minor"),
  availableMinor: minorUnits("available_minor"),
  creditLimitMinor: minorUnits("credit_limit_minor"),
  costBasisMethod: text("cost_basis_method", { enum: COST_BASIS_METHODS }),
  enabled: boolean("enabled")
    .notNull()
    .default(sql`true`),
  manual: boolean("manual")
    .notNull()
    .default(sql`false`),
  openedAt: date("opened_at"),
  syncFromDate: date("sync_from_date"),
  historyCompleteFrom: date("history_complete_from"),
});
