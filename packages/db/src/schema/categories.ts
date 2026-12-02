// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
// NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
// a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
// as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
// read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
// back with each inner array as one comma-joined string (round-trip.test.ts).
// Source: packages/supabase/supabase/schemas/30_categories.sql

import { sql } from "drizzle-orm";
import { boolean, char, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import {
  CATEGORY_COLOURS,
  CATEGORY_FLOW_TYPE_DEFAULTS,
  CATEGORY_MAPPING_MATCHES,
  CATEGORY_MAPPING_PROVIDERS,
} from "../vocabularies";

export const categories = pgTable("categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id"),
  parentId: uuid("parent_id"),
  slug: text("slug").notNull(),
  name: text("name"),
  labels: jsonbValue("labels"),
  icon: text("icon"),
  colour: text("colour", { enum: CATEGORY_COLOURS }),
  flowTypeDefault: text("flow_type_default", { enum: CATEGORY_FLOW_TYPE_DEFAULTS }),
  system: boolean("system")
    .notNull()
    .default(sql`false`),
  countryCodes: text("country_codes")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  cadenceHint: jsonbValue("cadence_hint"),
  amountAgnostic: boolean("amount_agnostic")
    .notNull()
    .default(sql`false`),
  payeeHints: text("payee_hints")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
});

export const categoryMappings = pgTable("category_mappings", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider", { enum: CATEGORY_MAPPING_PROVIDERS }).notNull(),
  providerCode: text("provider_code").notNull(),
  country: char("country", { length: 2 }),
  categoryId: uuid("category_id").notNull(),
  match: text("match", { enum: CATEGORY_MAPPING_MATCHES }).notNull(),
});
