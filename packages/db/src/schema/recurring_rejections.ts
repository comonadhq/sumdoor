// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/43_recurring_rejections.sql

import { sql } from "drizzle-orm";
import { char, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { SERIES_DIRECTIONS } from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const recurringRejections = pgTable("recurring_rejections", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  merchantId: uuid("merchant_id"),
  direction: text("direction", { enum: SERIES_DIRECTIONS }).notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  matchRule: jsonbValue("match_rule").notNull(),
  targetAccountId: uuid("target_account_id").generatedAlwaysAs(
    sql`((match_rule ->> 'target_account_id'::text))::uuid`,
  ),
  accountId: uuid("account_id").generatedAlwaysAs(sql`((match_rule ->> 'account_id'::text))::uuid`),
  rejectionKey: jsonbValue("rejection_key").generatedAlwaysAs(sql`
CASE
    WHEN (match_rule ? 'target_account_id'::text) THEN (match_rule - 'account_id'::text)
    ELSE match_rule
END`),
  evidenceIds: uuid("evidence_ids").array().notNull(),
  memberTransactionIds: uuid("member_transaction_ids").array().notNull(),
  at: timestamp("at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
