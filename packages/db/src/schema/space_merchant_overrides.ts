// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/38_space_merchant_overrides.sql

import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const spaceMerchantOverrides = pgTable(
  "space_merchant_overrides",
  {
    spaceId: uuid("space_id").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    displayName: text("display_name"),
    logoPath: text("logo_path"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "space_merchant_overrides_pkey",
      columns: [table.spaceId, table.merchantId],
    }),
  ],
);
