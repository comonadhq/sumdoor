// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Source: packages/supabase/supabase/schemas/31_markets.sql

import { sql } from "drizzle-orm";
import { char, date, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

import { jsonbValue, minorUnits } from "../types";
import { TAX_RULE_KINDS, WRAPPER_LIQUIDITIES } from "../vocabularies";

export const countryProfiles = pgTable("country_profiles", {
  code: char("code", { length: 2 }).primaryKey(),
  currencyDefault: char("currency_default", { length: 3 }).notNull(),
  localeDefault: text("locale_default").notNull(),
  timezoneDefault: text("timezone_default").notNull(),
  taxYearStart: jsonbValue("tax_year_start").notNull(),
});

export const accountKindLabels = pgTable(
  "account_kind_labels",
  {
    countryCode: char("country_code", { length: 2 }).notNull(),
    kind: text("kind").notNull(),
    labels: jsonbValue("labels").notNull(),
  },
  (table) => [
    primaryKey({ name: "account_kind_labels_pkey", columns: [table.countryCode, table.kind] }),
  ],
);

export const accountWrappers = pgTable("account_wrappers", {
  code: text("code").primaryKey(),
  countryCode: char("country_code", { length: 2 }).notNull(),
  kind: text("kind").notNull(),
  netWorthGroup: text("net_worth_group").notNull(),
  liquidity: text("liquidity", { enum: WRAPPER_LIQUIDITIES }).notNull(),
  tax: jsonbValue("tax").notNull(),
  allowanceGroup: text("allowance_group"),
  availableFrom: date("available_from"),
  availableTo: date("available_to"),
  providerSubtypes: jsonbValue("provider_subtypes")
    .notNull()
    .default(sql`'{}'::jsonb`),
  labels: jsonbValue("labels").notNull(),
});

export const taxRules = pgTable(
  "tax_rules",
  {
    code: text("code").notNull(),
    countryCode: char("country_code", { length: 2 }).notNull(),
    kind: text("kind", { enum: TAX_RULE_KINDS }).notNull(),
    group: text("group").notNull(),
    limitMinor: minorUnits("limit_minor"),
    currency: char("currency", { length: 3 }),
    condition: jsonbValue("condition")
      .notNull()
      .default(sql`'{}'::jsonb`),
    attribution: jsonbValue("attribution"),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    sourceUrl: text("source_url").notNull(),
  },
  (table) => [primaryKey({ name: "tax_rules_pkey", columns: [table.code, table.effectiveFrom] })],
);
