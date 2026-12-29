// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/65_inbox_items.sql

import { sql } from "drizzle-orm";
import { char, date, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue, minorUnits } from "../types";
import { INBOX_SOURCES, INBOX_STATUSES, INBOX_TYPES } from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const inboxItems = pgTable("inbox_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  source: text("source", { enum: INBOX_SOURCES }).notNull(),
  messageId: text("message_id"),
  sender: text("sender"),
  subject: text("subject"),
  authVerdict: jsonbValue("auth_verdict"),
  receivedAt: timestamp("received_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
  filePaths: text("file_paths").array().notNull(),
  type: text("type", { enum: INBOX_TYPES }),
  extracted: jsonbValue("extracted"),
  lineItems: jsonbValue("line_items"),
  amountMinor: minorUnits("amount_minor"),
  currency: char("currency", { length: 3 }),
  date: date("date"),
  dueDate: date("due_date"),
  merchantGuess: text("merchant_guess"),
  productNames: text("product_names"),
  status: text("status", { enum: INBOX_STATUSES })
    .notNull()
    .default(sql`'processing'::text`),
});
