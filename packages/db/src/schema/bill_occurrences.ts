// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/42_bill_occurrences.sql

import { sql } from "drizzle-orm";
import { char, date, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { minorUnits } from "../types";
import { BILL_SOURCES, BILL_STATUSES, SERIES_CADENCES } from "../vocabularies";

export const billOccurrences = pgTable("bill_occurrences", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  source: text("source", { enum: BILL_SOURCES }).notNull(),
  seriesId: uuid("series_id"),
  inboxItemId: uuid("inbox_item_id"),
  expectedDate: date("expected_date").notNull(),
  targetAccountId: uuid("target_account_id"),
  cadence: text("cadence", { enum: SERIES_CADENCES }),
  expectedMinor: minorUnits("expected_minor"),
  overrideAmountMinor: minorUnits("override_amount_minor"),
  currency: char("currency", { length: 3 }),
  transactionId: uuid("transaction_id"),
  status: text("status", { enum: BILL_STATUSES })
    .notNull()
    .default(sql`'expected'::text`),
});
