// Derived by `bun run schema:derive` (ADR 0003 D5): change the SQL, never this file.
// Source: packages/supabase/supabase/schemas/06_private_platform.sql, packages/supabase/supabase/schemas/07_private_credentials.sql, packages/supabase/supabase/schemas/10_accounts.sql, packages/supabase/supabase/schemas/22_provider_webhooks.sql, packages/supabase/supabase/schemas/94_inbox_address_reservations.sql

import { sql } from "drizzle-orm";
import { integer, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { bytea, jsonbValue } from "../types";
import {
  CREDENTIAL_PROVIDERS,
  OAUTH_CODE_CHALLENGE_METHODS,
  OAUTH_REGISTRATION_KINDS,
  PLATFORM_CAPABILITIES,
  PROVIDER_WEBHOOK_SENDERS,
} from "../vocabularies";

export const privateSchema = pgSchema("private");

/**
 * Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor
 * NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or
 * a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,
 * as NaN among numbers and as false among booleans; a nested array arrives nested, except that the
 * read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes
 * back with each inner array as one comma-joined string (round-trip.test.ts).
 */
export const platformAdminInPrivate = privateSchema.table("platform_admin", {
  userId: uuid("user_id").primaryKey(),
  capabilities: text("capabilities", { enum: PLATFORM_CAPABILITIES }).array().notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  grantedBy: uuid("granted_by"),
});

export const platformAuditInPrivate = privateSchema.table("platform_audit", {
  id: uuid("id").primaryKey().defaultRandom(),
  adminId: uuid("admin_id"),
  capability: text("capability", { enum: PLATFORM_CAPABILITIES }),
  door: text("door").notNull(),
  targetKind: text("target_kind").notNull(),
  targetId: text("target_id").notNull(),
  spaceId: uuid("space_id"),
  before: jsonbValue("before"),
  after: jsonbValue("after"),
  requestId: text("request_id").notNull(),
  at: timestamp("at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const platformSettingsInPrivate = privateSchema.table("platform_settings", {
  key: text("key").primaryKey(),
  value: jsonbValue("value").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const apiKeysInPrivate = privateSchema.table("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  spaceId: uuid("space_id").notNull(),
  userId: uuid("user_id").notNull(),
  name: text("name").notNull(),
  hash: text("hash").notNull(),
  prefix: text("prefix")
    .notNull()
    .default(sql`'sumdoor_pat_'::text`),
  hint: text("hint").notNull(),
  scopes: text("scopes").array().notNull(),
  disabledTools: text("disabled_tools")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const oauthClientsInPrivate = privateSchema.table("oauth_clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: text("client_id").notNull(),
  clientSecretHash: text("client_secret_hash"),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  scopes: text("scopes").array().notNull(),
  registrationKind: text("registration_kind", { enum: OAUTH_REGISTRATION_KINDS }).notNull(),
  clientMetadataUrl: text("client_metadata_url"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const oauthCodesInPrivate = privateSchema.table("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: uuid("user_id").notNull(),
  spaceId: uuid("space_id").notNull(),
  scopes: text("scopes").array().notNull(),
  codeChallenge: text("code_challenge").notNull(),
  codeChallengeMethod: text("code_challenge_method", {
    enum: OAUTH_CODE_CHALLENGE_METHODS,
  }).notNull(),
  redirectUri: text("redirect_uri").notNull(),
  resource: text("resource"),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
});

export const oauthTokensInPrivate = privateSchema.table("oauth_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  refreshTokenHash: text("refresh_token_hash").notNull(),
  clientId: text("client_id").notNull(),
  userId: uuid("user_id").notNull(),
  spaceId: uuid("space_id").notNull(),
  scopes: text("scopes").array().notNull(),
  resource: text("resource"),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  refreshExpiresAt: timestamp("refresh_expires_at", {
    withTimezone: true,
    mode: "string",
  }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
});

export const providerCredentialsInPrivate = privateSchema.table("provider_credentials", {
  connectionId: uuid("connection_id").primaryKey(),
  provider: text("provider", { enum: CREDENTIAL_PROVIDERS }).notNull(),
  accessTokenEnc: bytea("access_token_enc").notNull(),
  refreshTokenEnc: bytea("refresh_token_enc"),
  keyVersion: integer("key_version").notNull(),
  rotatedAt: timestamp("rotated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const saltedgeCustomersInPrivate = privateSchema.table("saltedge_customers", {
  spaceId: uuid("space_id").primaryKey(),
  customerId: text("customer_id").notNull(),
  eulaAcceptedAt: timestamp("eula_accepted_at", { withTimezone: true, mode: "string" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const accountIdentifiersInPrivate = privateSchema.table("account_identifiers", {
  accountId: uuid("account_id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  ibanEnc: bytea("iban_enc"),
  sortCodeEnc: bytea("sort_code_enc"),
  keyVersion: integer("key_version").notNull(),
});

export const providerWebhooksInPrivate = privateSchema.table("provider_webhooks", {
  provider: text("provider", { enum: PROVIDER_WEBHOOK_SENDERS }).notNull(),
  eventType: text("event_type").notNull(),
  subjectRef: text("subject_ref"),
  payload: jsonbValue("payload").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
  idempotencyKey: text("idempotency_key").primaryKey(),
});

export const inboxAddressReservationsInPrivate = privateSchema.table("inbox_address_reservations", {
  slugHash: bytea("slug_hash").primaryKey(),
});
