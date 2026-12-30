// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/46_reconciliations.sql

import { char, date, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { minorUnits } from "../types";
import { RECONCILIATION_REASONS, RECONCILIATION_STATUSES } from "../vocabularies";

export const reconciliations = pgTable("reconciliations", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  accountId: uuid("account_id").notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  statementDate: date("statement_date").notNull(),
  statementBalanceMinor: minorUnits("statement_balance_minor").notNull(),
  ledgerBalanceMinor: minorUnits("ledger_balance_minor"),
  differenceMinor: minorUnits("difference_minor"),
  status: text("status", { enum: RECONCILIATION_STATUSES }).notNull(),
  reason: text("reason", { enum: RECONCILIATION_REASONS }),
  completeFrom: date("complete_from"),
  inboxItemId: uuid("inbox_item_id"),
  requestKey: text("request_key").notNull(),
});
