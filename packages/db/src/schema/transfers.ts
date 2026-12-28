// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/15_transfers.sql

import { sql } from "drizzle-orm";
import { char, date, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue, minorUnits } from "../types";
import { TRANSFER_KINDS, TRANSFER_STATUSES } from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const transfers = pgTable("transfers", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  outflowTxnId: uuid("outflow_txn_id").notNull(),
  inflowTxnId: uuid("inflow_txn_id").notNull(),
  kind: text("kind", { enum: TRANSFER_KINDS }).notNull(),
  status: text("status", { enum: TRANSFER_STATUSES }).notNull(),
  score: numeric("score", { precision: 5, scale: 4 }).notNull(),
  evidence: jsonbValue("evidence")
    .notNull()
    .default(sql`'{}'::jsonb`),
  feeTxnIds: uuid("fee_txn_ids")
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`),
  fxRateDate: date("fx_rate_date"),
  fxSpreadMinor: minorUnits("fx_spread_minor"),
  fxSpreadCurrency: char("fx_spread_currency", { length: 3 }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
