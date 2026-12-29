// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/60_rollups.sql

import { char, date, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { minorUnits } from "../types";
import { FLOW_TYPES, ROLLUP_BASES } from "../vocabularies";

export const rollupsMonthly = pgTable("rollups_monthly", {
  spaceId: uuid("space_id").notNull(),
  month: date("month").notNull(),
  basis: text("basis", { enum: ROLLUP_BASES }).notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  categoryId: uuid("category_id"),
  flowType: text("flow_type", { enum: FLOW_TYPES }).notNull(),
  merchantId: uuid("merchant_id"),
  incomeMinor: minorUnits("income_minor").notNull(),
  expenseMinor: minorUnits("expense_minor").notNull(),
  count: integer("count").notNull(),
  sourceRevision: text("source_revision").notNull(),
  importBatchId: uuid("import_batch_id"),
});
