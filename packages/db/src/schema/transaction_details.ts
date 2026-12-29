// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/13_transaction_details.sql

import { char, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";

import { jsonbValue, minorUnits } from "../types";
import { ATTACHMENT_KINDS, FLOW_TYPES } from "../vocabularies";

export const transactionSplits = pgTable("transaction_splits", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  transactionId: uuid("transaction_id").notNull(),
  amountMinor: minorUnits("amount_minor").notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  categoryId: uuid("category_id"),
  flowType: text("flow_type", { enum: FLOW_TYPES }),
  note: text("note"),
});

export const tags = pgTable("tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  name: text("name").notNull(),
});

export const transactionTags = pgTable(
  "transaction_tags",
  {
    spaceId: uuid("space_id").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    tagId: uuid("tag_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "transaction_tags_pkey",
      columns: [table.spaceId, table.transactionId, table.tagId],
    }),
  ],
);

export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  transactionId: uuid("transaction_id").notNull(),
  path: text("path").notNull(),
  kind: text("kind", { enum: ATTACHMENT_KINDS }).notNull(),
  extracted: jsonbValue("extracted"),
  lineItems: jsonbValue("line_items"),
  inboxItemId: uuid("inbox_item_id"),
});
