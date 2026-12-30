// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/40_recurring_series.sql

import { sql } from "drizzle-orm";
import { boolean, char, date, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { jsonbValue, minorUnits } from "../types";
import {
  FLOW_TYPES,
  IMPORTANCES,
  SERIES_CADENCES,
  SERIES_DIRECTIONS,
  SERIES_SOURCES,
  SERIES_STATUSES,
} from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const recurringSeries = pgTable("recurring_series", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  merchantId: uuid("merchant_id"),
  nameKey: text("name_key"),
  targetAccountId: uuid("target_account_id").generatedAlwaysAs(
    sql`((match_rule ->> 'target_account_id'::text))::uuid`,
  ),
  direction: text("direction", { enum: SERIES_DIRECTIONS }).notNull(),
  amountClusterId: uuid("amount_cluster_id").notNull(),
  matchRule: jsonbValue("match_rule").notNull(),
  accountId: uuid("account_id").generatedAlwaysAs(sql`((match_rule ->> 'account_id'::text))::uuid`),
  evidenceIds: uuid("evidence_ids").array().notNull(),
  memberTransactionIds: uuid("member_transaction_ids").array().notNull(),
  primaryAccountId: uuid("primary_account_id").notNull(),
  cadence: text("cadence", { enum: SERIES_CADENCES }).notNull(),
  dayRule: jsonbValue("day_rule").notNull(),
  expectedMinor: minorUnits("expected_minor").notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  membershipTolerancePct: integer("membership_tolerance_pct")
    .notNull()
    .default(sql`25`),
  expectedTolerancePct: integer("expected_tolerance_pct").notNull(),
  amountAgnostic: boolean("amount_agnostic")
    .notNull()
    .default(sql`false`),
  nextExpected: date("next_expected"),
  lastSeen: date("last_seen").notNull(),
  status: text("status", { enum: SERIES_STATUSES }).notNull(),
  userConfirmed: boolean("user_confirmed")
    .notNull()
    .default(sql`false`),
  importance: text("importance", { enum: IMPORTANCES })
    .notNull()
    .default(sql`'other'::text`),
  flowTypeOverride: text("flow_type_override", { enum: FLOW_TYPES }),
  source: text("source", { enum: SERIES_SOURCES })
    .notNull()
    .default(sql`'own'::text`),
  providerStreamId: text("provider_stream_id"),
});
