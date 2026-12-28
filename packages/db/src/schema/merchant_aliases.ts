// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/36_merchant_aliases.sql

import { sql } from "drizzle-orm";
import { char, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";

import {
  MERCHANT_ALIAS_KINDS,
  MERCHANT_ALIAS_PROVIDERS,
  MERCHANT_ALIAS_SCOPES,
  MERCHANT_ALIAS_STATUSES,
} from "../vocabularies";

export const merchantAliases = pgTable("merchant_aliases", {
  id: uuid("id").primaryKey().defaultRandom(),
  merchantId: uuid("merchant_id").notNull(),
  kind: text("kind", { enum: MERCHANT_ALIAS_KINDS }).notNull(),
  pattern: text("pattern").notNull(),
  weight: integer("weight").notNull(),
  spaceId: uuid("space_id"),
  provider: text("provider", { enum: MERCHANT_ALIAS_PROVIDERS }),
  country: char("country", { length: 2 }),
  scope: text("scope", { enum: MERCHANT_ALIAS_SCOPES }).notNull(),
  status: text("status", { enum: MERCHANT_ALIAS_STATUSES })
    .notNull()
    .default(sql`'active'::text`),
});
