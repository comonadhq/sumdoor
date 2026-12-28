// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/19_import_presets.sql

import { sql } from "drizzle-orm";
import { pgTable, text } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import {
  IMPORT_BATCH_SIGNAGES,
  IMPORT_PRESET_DATE_FORMATS,
  IMPORT_PRESET_DECIMAL_SEPARATORS,
  IMPORT_PRESET_TARGETS,
} from "../vocabularies";

export const importPresets = pgTable("import_presets", {
  slug: text("slug").primaryKey(),
  mapping: jsonbValue("mapping").notNull(),
  signage: text("signage", { enum: IMPORT_BATCH_SIGNAGES }).notNull(),
  dateFormat: text("date_format", { enum: IMPORT_PRESET_DATE_FORMATS }).notNull(),
  decimalSeparator: text("decimal_separator", { enum: IMPORT_PRESET_DECIMAL_SEPARATORS }).notNull(),
  target: text("target", { enum: IMPORT_PRESET_TARGETS })
    .notNull()
    .default(sql`'transactions'::text`),
});
