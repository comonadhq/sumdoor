// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/37_merchant_submissions.sql

import { sql } from "drizzle-orm";
import { char, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { jsonbValue } from "../types";
import { MERCHANT_SUBMISSION_KINDS, MERCHANT_SUBMISSION_STATUSES } from "../vocabularies";

export const merchantSubmissions = pgTable("merchant_submissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  kind: text("kind", { enum: MERCHANT_SUBMISSION_KINDS }).notNull(),
  merchantId: uuid("merchant_id"),
  descriptor: text("descriptor"),
  proposedName: text("proposed_name").notNull(),
  domain: text("domain"),
  country: char("country", { length: 2 }),
  evidence: text("evidence"),
  dedupHits: jsonbValue("dedup_hits"),
  status: text("status", { enum: MERCHANT_SUBMISSION_STATUSES })
    .notNull()
    .default(sql`'open'::text`),
  decisionNote: text("decision_note"),
  decidedAt: timestamp("decided_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
