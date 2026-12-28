// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/12_transactions.sql

import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  date,
  doublePrecision,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { fxRate, minorUnits } from "../types";
import {
  FLOW_TYPES,
  TRANSACTION_COUNTRY_SOURCES,
  TRANSACTION_KINDS,
  TRANSACTION_MERCHANT_SOURCES,
  TRANSACTION_METHODS,
  TRANSACTION_PROVIDER_MODES,
  TRANSACTION_STATUSES,
} from "../vocabularies";

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const transactions = pgTable("transactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  accountId: uuid("account_id").notNull(),
  providerTxnId: text("provider_txn_id"),
  providerBankRef: text("provider_bank_ref"),
  pendingProviderId: text("pending_provider_id"),
  fingerprint: text("fingerprint"),
  bookedDate: date("booked_date"),
  authorizedDate: date("authorized_date"),
  effectiveDate: date("effective_date")
    .notNull()
    .generatedAlwaysAs(sql`COALESCE(authorized_date, booked_date)`),
  amountMinor: minorUnits("amount_minor"),
  currency: char("currency", { length: 3 }).notNull(),
  baseAmountMinor: minorUnits("base_amount_minor"),
  baseCurrency: char("base_currency", { length: 3 }),
  fxRate: fxRate("fx_rate"),
  fxRateDate: date("fx_rate_date"),
  originalAmountMinor: minorUnits("original_amount_minor"),
  originalCurrency: char("original_currency", { length: 3 }),
  status: text("status", { enum: TRANSACTION_STATUSES }).notNull(),
  kind: text("kind", { enum: TRANSACTION_KINDS })
    .notNull()
    .default(sql`'standard'::text`),
  flowType: text("flow_type", { enum: FLOW_TYPES })
    .notNull()
    .default(sql`'uncategorised'::text`),
  flowTypeOverride: text("flow_type_override", { enum: FLOW_TYPES }),
  categoryId: uuid("category_id"),
  rawDescription: text("raw_description"),
  displayName: text("display_name"),
  counterpartyName: text("counterparty_name"),
  method: text("method", { enum: TRANSACTION_METHODS }),
  mcc: text("mcc"),
  paymentChannel: text("payment_channel"),
  providerCategory: text("provider_category"),
  providerMode: text("provider_mode", { enum: TRANSACTION_PROVIDER_MODES }),
  providerMerchantId: text("provider_merchant_id"),
  countryCode: char("country_code", { length: 2 }),
  countrySource: text("country_source", { enum: TRANSACTION_COUNTRY_SOURCES }),
  countryConfidence: smallint("country_confidence"),
  lat: doublePrecision("lat"),
  lon: doublePrecision("lon"),
  recurringSeriesId: uuid("recurring_series_id"),
  reconciledAt: timestamp("reconciled_at", { withTimezone: true, mode: "string" }),
  mergedIntoId: uuid("merged_into_id"),
  supersededById: uuid("superseded_by_id"),
  removedAt: timestamp("removed_at", { withTimezone: true, mode: "string" }),
  lockedFields: text("locked_fields")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  splitsStale: boolean("splits_stale")
    .notNull()
    .default(sql`false`),
  synthetic: boolean("synthetic")
    .notNull()
    .default(sql`false`),
  notes: text("notes"),
  manual: boolean("manual")
    .notNull()
    .default(sql`false`),
  importBatchId: uuid("import_batch_id"),
  merchantId: uuid("merchant_id"),
  merchantSource: text("merchant_source", { enum: TRANSACTION_MERCHANT_SOURCES }),
  merchantConfidence: smallint("merchant_confidence"),
  transferId: uuid("transfer_id"),
});
