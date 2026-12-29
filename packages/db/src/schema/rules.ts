// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/33_rules.sql

import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";

export const rules = pgTable(
  "rules",
  {
    id: uuid("id").notNull().defaultRandom(),
    spaceId: uuid("space_id").notNull(),
    name: text("name").notNull(),
    priority: integer("priority").notNull(),
    active: boolean("active")
      .notNull()
      .default(sql`true`),
    effectiveFrom: date("effective_from").notNull(),
    conditions: jsonbValue("conditions").notNull(),
    actions: jsonbValue("actions").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ name: "rules_pkey", columns: [table.id, table.spaceId] })],
);
