// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change
// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and
// queries only: policies, constraints, indexes and foreign keys live in SQL.
// Source: packages/supabase/supabase/schemas/03_users.sql

import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { ANALYTICS_CONSENTS } from "../vocabularies";

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email"),
  fullName: text("full_name"),
  locale: text("locale"),
  timezone: text("timezone"),
  dateFormat: text("date_format"),
  numberFormat: text("number_format"),
  onboardedAt: timestamp("onboarded_at", { withTimezone: true, mode: "string" }),
  checklistDismissedAt: timestamp("checklist_dismissed_at", { withTimezone: true, mode: "string" }),
  analyticsConsent: text("analytics_consent", { enum: ANALYTICS_CONSENTS }),
  analyticsConsentAt: timestamp("analytics_consent_at", { withTimezone: true, mode: "string" }),
  termsVersion: text("terms_version"),
  termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});
