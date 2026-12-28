// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/35_merchants.sql

import { sql } from "drizzle-orm";
import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { MERCHANT_LOGO_SOURCES, MERCHANT_STATUSES } from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const merchants = pgTable("merchants", {
  id: uuid("id").primaryKey().defaultRandom(),
  canonicalName: text("canonical_name").notNull(),
  slug: text("slug").notNull(),
  domain: text("domain"),
  wikidataId: text("wikidata_id"),
  nsiId: text("nsi_id"),
  countryCodes: text("country_codes")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  mcc: text("mcc")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  defaultCategoryId: uuid("default_category_id"),
  logoPath: text("logo_path"),
  logoSource: text("logo_source", { enum: MERCHANT_LOGO_SOURCES }),
  logoEtag: text("logo_etag"),
  takedown: boolean("takedown")
    .notNull()
    .default(sql`false`),
  status: text("status", { enum: MERCHANT_STATUSES }).notNull(),
  mergedInto: uuid("merged_into"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
