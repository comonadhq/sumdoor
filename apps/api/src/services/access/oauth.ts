import { createHash, randomBytes } from "node:crypto";

import type { Database } from "@sumdoor/db";
import {
  expandScopes,
  type Scope,
  SCOPE_ALIASES,
  type ScopeAlias,
  SCOPES,
} from "@sumdoor/permissions/scopes";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import { emitCommitted } from "../../api/emit-committed";
import { sqlstateOf } from "../../api/errors";
import type { UserPrincipal } from "../../api/resolve-principal";
import { asService, serviceContextStatement } from "../../api/roles";
import { captureUnhandledException } from "../../instrument";
import { isValidCodeChallenge, verifyPkceS256 } from "../../utils/pkce";
import { assertEmittable, type DomainEvent, type EnvelopedEvents } from "../emission";

// Source: ADR 0011 D3–D4; DZ-78; DZ-81; B05 Contracts › OAuth AS.
const NON_GRANTABLE_SCOPES: ReadonlySet<string> = new Set([
  "merchants.admin",
  "markets.admin",
  "profile.delete",
]);

const GRANTABLE_SCOPE_VALUES: readonly (Scope | ScopeAlias)[] = [
  ...SCOPE_ALIASES,
  ...SCOPES.filter((scope) => !NON_GRANTABLE_SCOPES.has(scope)),
];

export const GRANTABLE_OAUTH_SCOPES: readonly string[] = GRANTABLE_SCOPE_VALUES;

const GRANTABLE_SCOPE_BY_NAME: ReadonlyMap<string, Scope | ScopeAlias> = new Map(
  GRANTABLE_SCOPE_VALUES.map((scope) => [scope, scope]),
);

const ACCESS_TOKEN_TTL_SECONDS = 2 * 60 * 60;
const CODE_TTL_MINUTES = 5;
const REFRESH_TOKEN_TTL_DAYS = 30;
const MAX_REDIRECT_URIS = 10;

const CLIENT_PREFIX = "sumdoor_client_";
const CODE_PREFIX = "sumdoor_code_";
const ACCESS_TOKEN_PREFIX = "sumdoor_at_";
const REFRESH_TOKEN_PREFIX = "sumdoor_rt_";

const CONNECTOR_ORIGINS = ["https://claude.ai", "https://chatgpt.com"] as const;
const PRODUCTION_DASHBOARD_ORIGIN = "https://app.sumdoor.com";
const LOCAL_DASHBOARD_ORIGINS = ["http://localhost:3501", "https://app.sumdoor.localhost"] as const;

const CLAUDE_CALLBACK_PATH = "/api/mcp/auth_callback";
const CHATGPT_PLATFORM_PATH = "/connector_platform_oauth_redirect";
const CHATGPT_OAUTH_PATH = /^\/connector\/oauth\/[A-Za-z0-9._~/-]+$/;
const LOOPBACK_CALLBACK_PATH = "/callback";

const CLIENT_ROW = z.object({
  client_id: z.string(),
  name: z.string(),
  redirect_uris: z.array(z.string()),
  scopes: z.array(z.string()),
});

const CODE_ROW = z.object({
  code_hash: z.string(),
  client_id: z.string(),
  user_id: z.guid(),
  space_id: z.guid(),
  scopes: z.array(z.string()),
  code_challenge: z.string(),
  redirect_uri: z.string(),
  resource: z.string().nullable(),
  used_at: z.unknown().nullable(),
  expired: z.boolean(),
});

const REFRESH_ROW = z.object({
  token_hash: z.string(),
  client_id: z.string(),
  user_id: z.guid(),
  space_id: z.guid(),
  scopes: z.array(z.string()),
  resource: z.string().nullable(),
  revoked_at: z.unknown().nullable(),
  refresh_expired: z.boolean(),
});

export const REVOKED_GRANT_ROW = z.object({
  scopes: z.array(z.string()),
  resource: z.string().nullable(),
});
const REVOKED_TOKEN_ROW = REVOKED_GRANT_ROW.extend({
  token_hash: z.string(),
  client_id: z.string(),
  client_name: z.string(),
});
const GRANT_SCOPE_ROW = z.object({
  client_id: z.string(),
  user_id: z.guid(),
  space_id: z.guid(),
});
const ONBOARDED_ROW = z.object({ onboarded: z.boolean() });

const DCR_INPUT = z.object({
  client_name: z.unknown().optional(),
  redirect_uris: z.unknown().optional(),
  token_endpoint_auth_method: z.unknown().optional(),
  grant_types: z.unknown().optional(),
  response_types: z.unknown().optional(),
  scope: z.unknown().optional(),
});

export type OAuthProtocolError =
  | "invalid_request"
  | "invalid_client_metadata"
  | "invalid_redirect_uri"
  | "invalid_scope"
  | "invalid_grant"
  | "unsupported_grant_type";

export type OAuthFailure = {
  readonly ok: false;
  readonly error: OAuthProtocolError;
  readonly description: string;
};

export type RegisteredClient = {
  readonly client_id: string;
  readonly client_name: string;
  readonly redirect_uris: readonly string[];
  readonly grant_types: readonly ["authorization_code", "refresh_token"];
  readonly response_types: readonly ["code"];
  readonly token_endpoint_auth_method: "none";
  readonly scope: string;
};

export type DcrResult = { readonly ok: true; readonly client: RegisteredClient } | OAuthFailure;

export type AuthorizationPreview = {
  readonly client: {
    readonly clientId: string;
    readonly name: string;
    readonly redirectUri: string;
  };
  readonly requestedScopes: readonly string[];
  readonly state: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
  readonly resource: string | null;
};

export type AuthorizationPreviewResult =
  { readonly ok: true; readonly preview: AuthorizationPreview } | OAuthFailure;

export type AuthorizationDecisionResult =
  | { readonly ok: true; readonly redirectUrl: string }
  | { readonly ok: false; readonly kind: "onboarding_incomplete" }
  | OAuthFailure;

export type TokenPayload = {
  readonly access_token: string;
  readonly token_type: "Bearer";
  readonly expires_in: number;
  readonly refresh_token: string;
  readonly scope: string;
};

export type TokenExchangeResult =
  { readonly ok: true; readonly token: TokenPayload } | OAuthFailure;

type RevokedGrant = z.output<typeof REVOKED_GRANT_ROW>;

export function oauthTokenRevoked(
  client: { readonly clientId: string; readonly clientName: string },
  grants: readonly RevokedGrant[],
): DomainEvent {
  const resources = [...new Set(grants.map((grant) => grant.resource))];
  return {
    event: "oauth.token_revoked",
    keyParts: [client.clientId, "oauth.token_revoked"],
    payload: {
      ...client,
      scopes: [...new Set(grants.flatMap((grant) => grant.scopes))].sort(),
      resource: resources.length === 1 ? (resources[0] ?? null) : null,
    },
  };
}

export type EvictCredential = (credentialHash: string) => void;

type OriginEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SUMDOOR_CORS_ORIGINS?: string | undefined;
}>;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`array[]::text[]`;
  return sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

function mintToken(prefix: string, byteLength = 32): string {
  return `${prefix}${randomBytes(byteLength).toString("base64url")}`;
}

function isLoopbackCallbackUrl(url: URL): boolean {
  if (url.protocol !== "http:") return false;
  if (url.hostname !== "127.0.0.1") return false;
  if (url.pathname !== LOOPBACK_CALLBACK_PATH) return false;
  if (url.port === "") return false;
  const port = Number(url.port);
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

export function isAllowedRedirectUri(uri: string): boolean {
  if (
    uri !== uri.trim() ||
    /[\r\n\t]/.test(uri) ||
    uri.includes("?") ||
    uri.includes("#") ||
    uri.includes("..") ||
    uri.includes("\\") ||
    /%2e/i.test(uri)
  ) {
    return false;
  }
  const url = URL.parse(uri);
  if (url === null) return false;
  if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return false;
  }
  if (isLoopbackCallbackUrl(url)) return true;
  if (url.protocol !== "https:" || url.port !== "") return false;
  if (url.hostname === "claude.ai" && url.pathname === CLAUDE_CALLBACK_PATH) return true;
  if (url.hostname === "chatgpt.com") {
    if (url.pathname === CHATGPT_PLATFORM_PATH) return true;
    if (CHATGPT_OAUTH_PATH.test(url.pathname) && !url.pathname.includes("//")) {
      return true;
    }
  }
  return false;
}

export function matchesRegisteredRedirect(
  registeredUris: readonly string[],
  requestedUri: string,
): boolean {
  if (!isAllowedRedirectUri(requestedUri)) return false;
  if (registeredUris.includes(requestedUri)) return true;
  const requestedUrl = URL.parse(requestedUri);
  if (requestedUrl === null || !isLoopbackCallbackUrl(requestedUrl)) return false;
  return registeredUris.some((registered) => {
    const parsed = URL.parse(registered);
    return parsed !== null && isLoopbackCallbackUrl(parsed);
  });
}

function originOf(value: string): string | null {
  const url = URL.parse(value);
  return url === null ? null : url.origin;
}

export function allowedOAuthOrigins(
  serverUrl: string,
  appUrl: string,
  env: OriginEnv,
): ReadonlySet<string> {
  const raw = [
    originOf(serverUrl) ?? "",
    originOf(appUrl) ?? "",
    PRODUCTION_DASHBOARD_ORIGIN,
    ...CONNECTOR_ORIGINS,
    ...(env.SUMDOOR_CORS_ORIGINS ?? "").split(","),
    ...(env.NODE_ENV === "production" ? [] : LOCAL_DASHBOARD_ORIGINS),
  ];
  return new Set(raw.map((entry) => entry.trim()).filter((entry) => entry !== ""));
}

export function isAllowedOAuthOrigin(
  origin: string | undefined,
  allowed: ReadonlySet<string>,
): boolean {
  return origin === undefined || allowed.has(origin);
}

function toGrantableTokens(values: readonly string[]): readonly (Scope | ScopeAlias)[] | null {
  const seen = new Set<Scope | ScopeAlias>();
  const resolved: (Scope | ScopeAlias)[] = [];
  for (const raw of values) {
    const token = GRANTABLE_SCOPE_BY_NAME.get(raw);
    if (token === undefined) return null;
    if (!seen.has(token)) {
      seen.add(token);
      resolved.push(token);
    }
  }
  return resolved;
}

function parseGrantableScopeString(raw: string): readonly (Scope | ScopeAlias)[] | null {
  const parts = raw
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  if (parts.length === 0) return null;
  return toGrantableTokens(parts);
}

function expandGrantable(tokens: readonly (Scope | ScopeAlias)[]): Scope[] {
  return expandScopes(tokens).filter((scope) => !NON_GRANTABLE_SCOPES.has(scope));
}

function isSubsetOfGranted(
  candidate: readonly (Scope | ScopeAlias)[],
  allowed: readonly string[],
): boolean {
  const allowedTokens = toGrantableTokens(allowed);
  if (allowedTokens === null) return false;
  const allowedExpanded = new Set(expandGrantable(allowedTokens));
  const candidateExpanded = expandGrantable(candidate);
  return candidateExpanded.every((scope) => allowedExpanded.has(scope));
}

function parseOptionalResource(
  value: unknown,
): { ok: true; resource: string | null } | OAuthFailure {
  if (value === undefined || value === null || value === "") {
    return { ok: true, resource: null };
  }
  if (typeof value !== "string" || URL.parse(value) === null) {
    return {
      ok: false,
      error: "invalid_request",
      description: "resource must be a valid URI",
    };
  }
  return { ok: true, resource: value };
}

function stringListOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    items.push(item);
  }
  return items;
}

export async function registerDcrClient(database: Database, rawBody: unknown): Promise<DcrResult> {
  const parsed = DCR_INPUT.safeParse(rawBody);
  if (!parsed.success) {
    return {
      ok: false,
      error: "invalid_client_metadata",
      description: "registration payload must be a JSON object",
    };
  }
  const input = parsed.data;
  if (typeof input.client_name !== "string" || input.client_name.trim() === "") {
    return {
      ok: false,
      error: "invalid_client_metadata",
      description: "client_name must be a non-empty string",
    };
  }
  const clientName = input.client_name.trim();
  if (clientName.length > 120) {
    return {
      ok: false,
      error: "invalid_client_metadata",
      description: "client_name exceeds 120 characters",
    };
  }

  const redirectUris = stringListOf(input.redirect_uris);
  if (
    redirectUris === null ||
    redirectUris.length === 0 ||
    redirectUris.length > MAX_REDIRECT_URIS
  ) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: "redirect_uris must be a non-empty list of allowlisted URIs",
    };
  }
  const uniqueRedirects = [...new Set(redirectUris)];
  if (!uniqueRedirects.every(isAllowedRedirectUri)) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: "redirect_uri is not on the allowlist",
    };
  }

  if (
    input.token_endpoint_auth_method !== undefined &&
    input.token_endpoint_auth_method !== "none"
  ) {
    return {
      ok: false,
      error: "invalid_client_metadata",
      description: "only public clients (token_endpoint_auth_method=none) are supported",
    };
  }

  if (input.grant_types !== undefined) {
    const grants = stringListOf(input.grant_types);
    const validGrants = new Set(["authorization_code", "refresh_token"]);
    if (
      grants === null ||
      grants.length === 0 ||
      !grants.includes("authorization_code") ||
      !grants.every((grant) => validGrants.has(grant))
    ) {
      return {
        ok: false,
        error: "invalid_client_metadata",
        description: "grant_types must be authorization_code and optionally refresh_token",
      };
    }
  }

  if (input.response_types !== undefined) {
    const responses = stringListOf(input.response_types);
    if (responses === null || responses.length !== 1 || responses[0] !== "code") {
      return {
        ok: false,
        error: "invalid_client_metadata",
        description: "response_types must be ['code']",
      };
    }
  }

  let scopes: readonly (Scope | ScopeAlias)[] = ["read"];
  if (input.scope !== undefined) {
    if (typeof input.scope !== "string") {
      return {
        ok: false,
        error: "invalid_client_metadata",
        description: "scope must be a space-separated string",
      };
    }
    const parsedScopes = parseGrantableScopeString(input.scope);
    if (parsedScopes === null) {
      return {
        ok: false,
        error: "invalid_client_metadata",
        description: "one or more requested scopes cannot be granted",
      };
    }
    scopes = parsedScopes;
  }

  const clientId = mintToken(CLIENT_PREFIX, 16);
  const scopeList = [...scopes];
  await asService(database, "read write", (service) =>
    service.execute(sql`insert into private.oauth_clients
      (client_id, client_secret_hash, name, redirect_uris, scopes, registration_kind)
      values (${clientId}, null, ${clientName}, ${textArray(uniqueRedirects)}, ${textArray(scopeList)}, 'dcr')`),
  );

  return {
    ok: true,
    client: {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: uniqueRedirects,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: scopeList.join(" "),
    },
  };
}

type AuthorizationQuery = {
  readonly client_id?: string | undefined;
  readonly redirect_uri?: string | undefined;
  readonly response_type?: string | undefined;
  readonly scope?: string | undefined;
  readonly state?: string | undefined;
  readonly code_challenge?: string | undefined;
  readonly code_challenge_method?: string | undefined;
  readonly resource?: string | null | undefined;
};

async function validateAuthorizationInput(
  database: Database,
  query: AuthorizationQuery,
  requireResponseType: boolean,
): Promise<AuthorizationPreviewResult> {
  if (requireResponseType && query.response_type !== "code") {
    return {
      ok: false,
      error: "invalid_request",
      description: "response_type must be code",
    };
  }
  if (!requireResponseType && query.response_type !== undefined && query.response_type !== "code") {
    return {
      ok: false,
      error: "invalid_request",
      description: "response_type must be code",
    };
  }
  if (query.client_id === undefined || query.client_id.trim() === "") {
    return { ok: false, error: "invalid_request", description: "client_id is required" };
  }
  if (query.redirect_uri === undefined || query.redirect_uri.trim() === "") {
    return { ok: false, error: "invalid_request", description: "redirect_uri is required" };
  }
  if (query.state === undefined || query.state.trim() === "") {
    return { ok: false, error: "invalid_request", description: "state is required" };
  }
  if (query.code_challenge_method !== "S256") {
    return {
      ok: false,
      error: "invalid_request",
      description: "code_challenge_method must be S256",
    };
  }
  if (query.code_challenge === undefined || !isValidCodeChallenge(query.code_challenge)) {
    return {
      ok: false,
      error: "invalid_request",
      description: "code_challenge must be a valid 43-character S256 digest",
    };
  }
  const resource = parseOptionalResource(query.resource);
  if (!resource.ok) return resource;

  const [row] = await asService(database, "read only", (service) =>
    service.execute(sql`select client_id, name, redirect_uris, scopes
      from private.oauth_clients where client_id = ${query.client_id}`),
  );
  if (row === undefined) {
    return { ok: false, error: "invalid_request", description: "unknown client_id" };
  }
  const client = CLIENT_ROW.parse(row);
  if (!matchesRegisteredRedirect(client.redirect_uris, query.redirect_uri)) {
    return {
      ok: false,
      error: "invalid_request",
      description: "redirect_uri does not match a registered allowlisted URI",
    };
  }

  const requestedScopes =
    query.scope === undefined || query.scope.trim() === ""
      ? toGrantableTokens(client.scopes)
      : parseGrantableScopeString(query.scope);
  if (requestedScopes === null || requestedScopes.length === 0) {
    return {
      ok: false,
      error: "invalid_scope",
      description: "one or more requested scopes are invalid or non-grantable",
    };
  }
  if (!isSubsetOfGranted(requestedScopes, client.scopes)) {
    return {
      ok: false,
      error: "invalid_scope",
      description: "requested scopes exceed the client's registered scopes",
    };
  }

  return {
    ok: true,
    preview: {
      client: {
        clientId: client.client_id,
        name: client.name,
        redirectUri: query.redirect_uri,
      },
      requestedScopes,
      state: query.state,
      codeChallenge: query.code_challenge,
      codeChallengeMethod: "S256",
      resource: resource.resource,
    },
  };
}

export function readAuthorizationRequest(
  database: Database,
  query: AuthorizationQuery,
): Promise<AuthorizationPreviewResult> {
  return validateAuthorizationInput(database, query, true);
}

const DECISION_BODY = z.object({
  client_id: z.string().optional(),
  redirect_uri: z.string().optional(),
  response_type: z.string().optional(),
  scope: z.string().optional(),
  state: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  resource: z.string().nullish(),
  decision: z.enum(["allow", "deny"]),
  granted_scopes: z.array(z.string()).optional(),
});

async function recordClientAuthorised(
  database: Database,
  input: {
    readonly clientId: string;
    readonly clientName: string;
    readonly userId: string;
    readonly spaceId: string;
    readonly scopes: readonly string[];
    readonly resource: string | null;
    readonly requestId: string;
  },
): Promise<void> {
  const grant = {
    clientId: input.clientId,
    clientName: input.clientName,
    scopes: input.scopes,
    resource: input.resource,
  };
  const recorded = await asService(database, "read write", async (service) => {
    await lockClientGrant(service, input.clientId, input.userId, input.spaceId);
    const existing = await service.execute(sql`select 1 as found
      from private.platform_audit
      where door = 'oauth.authorize'
        and target_kind = 'oauth_client'
        and target_id = ${input.clientId}
        and space_id = ${input.spaceId}::uuid
      limit 1`);
    if (existing.length > 0) return false;
    const payload = JSON.stringify({ event: "oauth.client_authorised", ...grant });
    await service.execute(sql`select private.record_platform_operation(
      null,
      'oauth.authorize',
      'oauth_client',
      ${input.clientId},
      ${input.spaceId}::uuid,
      null,
      ${payload}::jsonb,
      ${input.requestId}
    )`);
    return true;
  });
  if (!recorded) return;
  await emitCommitted(database, serviceContextStatement(null), {
    envelope: {
      actorKind: "user",
      actorId: input.userId,
      spaceId: input.spaceId,
      door: null,
      correlationId: input.requestId,
    },
    events: [
      {
        event: "oauth.client_authorised",
        keyParts: [input.clientId, "oauth.client_authorised"],
        payload: grant,
      },
    ],
  });
}

export async function decideAuthorization(
  database: Database,
  principal: UserPrincipal,
  issuer: string,
  rawBody: unknown,
  requestId = "unknown",
): Promise<AuthorizationDecisionResult> {
  const parsed = DECISION_BODY.safeParse(rawBody);
  if (!parsed.success) {
    return {
      ok: false,
      error: "invalid_request",
      description: "authorization decision payload is malformed",
    };
  }
  const input = parsed.data;
  const validated = await validateAuthorizationInput(database, input, false);
  if (!validated.ok) return validated;
  const { preview } = validated;
  const normalizedIssuer = issuer.replace(/\/+$/, "");

  if (input.decision === "deny") {
    const redirect = new URL(preview.client.redirectUri);
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("state", preview.state);
    redirect.searchParams.set("iss", normalizedIssuer);
    return { ok: true, redirectUrl: redirect.toString() };
  }

  const grantedRaw = input.granted_scopes ?? [...preview.requestedScopes];
  const granted = toGrantableTokens(grantedRaw);
  if (granted === null || granted.length === 0) {
    return {
      ok: false,
      error: "invalid_scope",
      description: "granted_scopes must contain at least one grantable scope",
    };
  }
  if (!isSubsetOfGranted(granted, preview.requestedScopes)) {
    return {
      ok: false,
      error: "invalid_scope",
      description: "granted_scopes cannot exceed requested scopes",
    };
  }

  const code = mintToken(CODE_PREFIX);
  const codeHash = sha256(code);
  const grantedList = expandGrantable(granted);

  const issued = await asService(database, "read write", async (service) => {
    const [userRow] = await service.execute(sql`select onboarded_at is not null as onboarded
      from public.users where id = ${principal.userId}`);
    const onboarded = userRow !== undefined && ONBOARDED_ROW.parse(userRow).onboarded;
    if (!onboarded) return false;
    await service.execute(sql`insert into private.oauth_codes
      (code_hash, client_id, user_id, space_id, scopes, code_challenge, code_challenge_method, redirect_uri, resource, expires_at)
      values (
        ${codeHash},
        ${preview.client.clientId},
        ${principal.userId},
        ${principal.spaceId},
        ${textArray(grantedList)},
        ${preview.codeChallenge},
        'S256',
        ${preview.client.redirectUri},
        ${preview.resource},
        now() + (${CODE_TTL_MINUTES} * interval '1 minute')
      )`);
    return true;
  });

  if (!issued) return { ok: false, kind: "onboarding_incomplete" };

  const safeRequestId = requestId.trim() || "unknown";
  try {
    await recordClientAuthorised(database, {
      clientId: preview.client.clientId,
      clientName: preview.client.name,
      userId: principal.userId,
      spaceId: principal.spaceId,
      scopes: grantedList,
      resource: preview.resource,
      requestId: safeRequestId,
    });
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    console.error(
      JSON.stringify({
        level: "error",
        event: "oauth_audit_emit_failed",
        requestId: safeRequestId,
        clientId: preview.client.clientId,
        sqlstate,
      }),
    );
    captureUnhandledException(error, { requestId: safeRequestId, sqlstate });
  }

  const redirect = new URL(preview.client.redirectUri);
  redirect.searchParams.set("code", code);
  redirect.searchParams.set("state", preview.state);
  redirect.searchParams.set("iss", normalizedIssuer);
  return { ok: true, redirectUrl: redirect.toString() };
}

export async function lockClientGrant(
  service: Parameters<Parameters<typeof asService>[2]>[0],
  clientId: string,
  userId: string,
  spaceId: string,
): Promise<void> {
  const key = `oauth:${clientId}:${userId}:${spaceId}`;
  await service.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

type Revocation = {
  readonly revokedHashes: readonly string[];
  readonly emission?: EnvelopedEvents;
};

function tokenRevocation(
  grant: z.output<typeof GRANT_SCOPE_ROW>,
  rows: readonly unknown[],
  requestId: string,
): Revocation {
  const revoked = rows.map((row) => REVOKED_TOKEN_ROW.parse(row));
  const [first] = revoked;
  if (first === undefined) return { revokedHashes: [] };

  const event = oauthTokenRevoked(
    { clientId: first.client_id, clientName: first.client_name },
    revoked,
  );
  const emission: EnvelopedEvents = {
    envelope: {
      actorKind: "agent",
      actorId: grant.user_id,
      spaceId: grant.space_id,
      door: null,
      correlationId: requestId,
    },
    events: [{ ...event, payload: { ...event.payload, credentialId: first.client_id } }],
  };
  assertEmittable(emission.envelope, emission.events);
  return { revokedHashes: revoked.map((row) => row.token_hash), emission };
}

async function revokeAllClientGrantTokens(
  service: Parameters<Parameters<typeof asService>[2]>[0],
  grant: z.output<typeof GRANT_SCOPE_ROW>,
  requestId: string,
): Promise<Revocation> {
  const rows = await service.execute(sql`update private.oauth_tokens t
    set revoked_at = now()
    from private.oauth_clients c
    where c.client_id = t.client_id
      and t.client_id = ${grant.client_id}
      and t.user_id = ${grant.user_id}
      and t.space_id = ${grant.space_id}
      and t.revoked_at is null
    returning t.token_hash, t.client_id, c.name as client_name, t.scopes, t.resource`);
  return tokenRevocation(grant, rows, requestId);
}

function evictAll(evict: EvictCredential, hashes: readonly string[]): void {
  for (const hash of hashes) {
    evict(hash);
  }
}

async function finishRevocation(database: Database, evict: EvictCredential, outcome: Revocation) {
  evictAll(evict, outcome.revokedHashes);
  if (outcome.emission !== undefined) {
    await emitCommitted(database, serviceContextStatement(null), outcome.emission);
  }
}

const NO_REVOKED: readonly string[] = [];

type CodeExchangeTxOutcome =
  { readonly ok: true; readonly token: TokenPayload } | ({ readonly ok: false } & Revocation);

type RefreshExchangeTxOutcome = Revocation &
  (
    | { readonly ok: true; readonly token: TokenPayload }
    | { readonly ok: false; readonly error: "invalid_grant" | "invalid_scope" }
  );

export async function exchangeAuthorizationCode(
  database: Database,
  evict: EvictCredential,
  params: Readonly<Record<string, string | undefined>>,
  requestId: string,
): Promise<TokenExchangeResult> {
  const { code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier } = params;
  if (!code || !redirectUri || !clientId || !verifier) {
    return {
      ok: false,
      error: "invalid_request",
      description: "code, redirect_uri, client_id and code_verifier are required",
    };
  }

  const codeHash = sha256(code);
  const outcome = await asService<CodeExchangeTxOutcome>(
    database,
    "read write",
    async (service) => {
      const [scopeRow] = await service.execute(sql`select client_id, user_id, space_id
        from private.oauth_codes
        where code_hash = ${codeHash}`);
      if (scopeRow === undefined) {
        return { ok: false, revokedHashes: NO_REVOKED };
      }
      const grant = GRANT_SCOPE_ROW.parse(scopeRow);
      await lockClientGrant(service, grant.client_id, grant.user_id, grant.space_id);

      const [row] =
        await service.execute(sql`select code_hash, client_id, user_id, space_id, scopes,
        code_challenge, redirect_uri, resource, used_at, (expires_at <= now()) as expired
      from private.oauth_codes
      where code_hash = ${codeHash}
      for update`);
      if (row === undefined) {
        return { ok: false, revokedHashes: NO_REVOKED };
      }
      const found = CODE_ROW.parse(row);
      if (found.used_at !== null) {
        const revoked = await revokeAllClientGrantTokens(service, found, requestId);
        return { ok: false, ...revoked };
      }
      if (
        found.expired ||
        found.client_id !== clientId ||
        found.redirect_uri !== redirectUri ||
        !verifyPkceS256(verifier, found.code_challenge)
      ) {
        return { ok: false, revokedHashes: NO_REVOKED };
      }

      const codeTokens = toGrantableTokens(found.scopes);
      if (codeTokens === null) {
        return { ok: false, revokedHashes: NO_REVOKED };
      }
      const grantedScopes = expandGrantable(codeTokens);

      await service.execute(
        sql`update private.oauth_codes set used_at = now() where code_hash = ${codeHash}`,
      );

      const accessToken = mintToken(ACCESS_TOKEN_PREFIX);
      const refreshToken = mintToken(REFRESH_TOKEN_PREFIX);
      await service.execute(sql`insert into private.oauth_tokens
      (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes, resource, expires_at, refresh_expires_at)
      values (
        ${sha256(accessToken)},
        ${sha256(refreshToken)},
        ${found.client_id},
        ${found.user_id},
        ${found.space_id},
        ${textArray(grantedScopes)},
        ${found.resource},
        now() + (${ACCESS_TOKEN_TTL_SECONDS} * interval '1 second'),
        now() + (${REFRESH_TOKEN_TTL_DAYS} * interval '1 day')
      )`);

      return {
        ok: true,
        token: {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL_SECONDS,
          refresh_token: refreshToken,
          scope: grantedScopes.join(" "),
        },
      };
    },
  );

  if (!outcome.ok) {
    await finishRevocation(database, evict, outcome);
    return {
      ok: false,
      error: "invalid_grant",
      description: "authorization code is invalid, expired, or already used",
    };
  }
  return outcome;
}

export async function exchangeRefreshToken(
  database: Database,
  evict: EvictCredential,
  params: Readonly<Record<string, string | undefined>>,
  requestId: string,
): Promise<TokenExchangeResult> {
  const { refresh_token: refreshToken, client_id: clientId, scope: requestedScopeRaw } = params;
  if (!refreshToken || !clientId) {
    return {
      ok: false,
      error: "invalid_request",
      description: "refresh_token and client_id are required",
    };
  }

  let requestedScopes: readonly (Scope | ScopeAlias)[] | null = null;
  if (requestedScopeRaw !== undefined && requestedScopeRaw.trim() !== "") {
    requestedScopes = parseGrantableScopeString(requestedScopeRaw);
    if (requestedScopes === null) {
      return {
        ok: false,
        error: "invalid_scope",
        description: "requested refresh scope is invalid or non-grantable",
      };
    }
  }

  const refreshHash = sha256(refreshToken);
  const outcome = await asService<RefreshExchangeTxOutcome>(
    database,
    "read write",
    async (service) => {
      const [scopeRow] = await service.execute(sql`select client_id, user_id, space_id
        from private.oauth_tokens
        where refresh_token_hash = ${refreshHash}`);
      if (scopeRow === undefined) {
        return { ok: false, error: "invalid_grant", revokedHashes: NO_REVOKED };
      }
      const grant = GRANT_SCOPE_ROW.parse(scopeRow);
      await lockClientGrant(service, grant.client_id, grant.user_id, grant.space_id);

      const [row] =
        await service.execute(sql`select token_hash, client_id, user_id, space_id, scopes,
          resource, revoked_at, (refresh_expires_at <= now()) as refresh_expired
        from private.oauth_tokens
        where refresh_token_hash = ${refreshHash}
        for update`);
      if (row === undefined) {
        return { ok: false, error: "invalid_grant", revokedHashes: NO_REVOKED };
      }
      const found = REFRESH_ROW.parse(row);
      if (found.client_id !== clientId) {
        return { ok: false, error: "invalid_grant", revokedHashes: NO_REVOKED };
      }
      if (found.revoked_at !== null) {
        const revoked = await revokeAllClientGrantTokens(service, found, requestId);
        return {
          ok: false,
          error: "invalid_grant",
          ...revoked,
          revokedHashes: [found.token_hash, ...revoked.revokedHashes],
        };
      }
      if (found.refresh_expired) {
        return { ok: false, error: "invalid_grant", revokedHashes: NO_REVOKED };
      }
      if (requestedScopes !== null && !isSubsetOfGranted(requestedScopes, found.scopes)) {
        return { ok: false, error: "invalid_scope", revokedHashes: NO_REVOKED };
      }

      const existingTokens = toGrantableTokens(found.scopes);
      if (existingTokens === null) {
        return { ok: false, error: "invalid_grant", revokedHashes: NO_REVOKED };
      }
      const nextScopes =
        requestedScopes === null
          ? expandGrantable(existingTokens)
          : expandGrantable(requestedScopes);

      await service.execute(
        sql`update private.oauth_tokens set revoked_at = now() where token_hash = ${found.token_hash}`,
      );

      const nextAccess = mintToken(ACCESS_TOKEN_PREFIX);
      const nextRefresh = mintToken(REFRESH_TOKEN_PREFIX);
      await service.execute(sql`insert into private.oauth_tokens
        (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes, resource, expires_at, refresh_expires_at)
        values (
          ${sha256(nextAccess)},
          ${sha256(nextRefresh)},
          ${found.client_id},
          ${found.user_id},
          ${found.space_id},
          ${textArray(nextScopes)},
          ${found.resource},
          now() + (${ACCESS_TOKEN_TTL_SECONDS} * interval '1 second'),
          now() + (${REFRESH_TOKEN_TTL_DAYS} * interval '1 day')
        )`);

      return {
        ok: true,
        revokedHashes: [found.token_hash],
        token: {
          access_token: nextAccess,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL_SECONDS,
          refresh_token: nextRefresh,
          scope: nextScopes.join(" "),
        },
      };
    },
  );

  await finishRevocation(database, evict, outcome);
  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error,
      description:
        outcome.error === "invalid_scope"
          ? "requested refresh scope exceeds the original grant"
          : "refresh token is invalid, expired, or revoked",
    };
  }
  return { ok: true, token: outcome.token };
}

export async function revokeOAuthToken(
  database: Database,
  evict: EvictCredential,
  params: Readonly<Record<string, string | undefined>>,
  requestId: string,
): Promise<void> {
  const { token, client_id: clientId } = params;
  if (!token) return;
  const hash = sha256(token);
  const ofClient =
    clientId !== undefined && clientId !== "" ? sql`and t.client_id = ${clientId}` : sql``;
  const revoked = await asService(database, "read write", async (service) => {
    const [scopeRow] = await service.execute(sql`select client_id, user_id, space_id
      from private.oauth_tokens
      where token_hash = ${hash} or refresh_token_hash = ${hash}`);
    if (scopeRow === undefined) return null;
    const grant = GRANT_SCOPE_ROW.parse(scopeRow);
    await lockClientGrant(service, grant.client_id, grant.user_id, grant.space_id);
    const rows = await service.execute(sql`update private.oauth_tokens t
      set revoked_at = now()
      from private.oauth_clients c
      where (t.token_hash = ${hash} or t.refresh_token_hash = ${hash})
        and c.client_id = t.client_id
        ${ofClient}
        and t.revoked_at is null
      returning t.token_hash, t.client_id, c.name as client_name, t.scopes, t.resource`);
    return tokenRevocation(grant, rows, requestId);
  });
  if (revoked !== null) await finishRevocation(database, evict, revoked);
}
