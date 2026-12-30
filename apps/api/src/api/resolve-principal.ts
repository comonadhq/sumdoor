import { createHash } from "node:crypto";

import { type Cache, createLruCache, LOOKUP_MAX_ENTRIES, LOOKUP_TTL_MS } from "@sumdoor/cache";
import type { Database } from "@sumdoor/db";
import { sql } from "drizzle-orm";
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

import { asService } from "./roles";

type SpaceScoped = { readonly userId: string; readonly spaceId: string };

const AAL = z.enum(["aal1", "aal2"]);

export type Aal = z.output<typeof AAL>;

export type UserPrincipal = SpaceScoped & { readonly kind: "user"; readonly aal: Aal };

export type OAuthPrincipal = SpaceScoped & {
  readonly kind: "oauth";
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly resource: string | null;
};

export type ApiKeyPrincipal = SpaceScoped & {
  readonly kind: "api_key";
  readonly keyId: string;
  readonly scopes: readonly string[];
  readonly disabledTools: readonly string[];
};

export type SpacePrincipal = UserPrincipal | OAuthPrincipal | ApiKeyPrincipal;

export type InternalPrincipal = { readonly kind: "internal" };

export type Principal = SpacePrincipal | InternalPrincipal;

export type PrincipalResolver = (bearer: string) => Promise<SpacePrincipal | null>;

export type PrincipalLookups = {
  readonly resolve: PrincipalResolver;
  readonly resolveForMcp: PrincipalResolver;
  readonly evict: (credentialHash: string) => void;
};

type Credential = {
  readonly principal: OAuthPrincipal | ApiKeyPrincipal;
  readonly expiresAtMs: number | null;
};

type ApiKeyCache = Cache<string, Credential>;
type UserCache = Cache<string, string>;

// Source: B05 Contracts › Principal + bearer dispatch; ADR 0006 D5; ADR 0011 D4; DS-3.
const JWT_PREFIX = "eyJ";
const OAUTH_TOKEN_PREFIX = "sumdoor_at_";
const API_KEY_PREFIX = "sumdoor_pat_";
const SUPABASE_AUDIENCE = "authenticated";
const LAST_USED_EVERY_MS = 60_000;

const TOKEN_FAULTS: ReadonlySet<string> = new Set([
  errors.JWTExpired.code,
  errors.JWTClaimValidationFailed.code,
  errors.JWTInvalid.code,
  errors.JWSInvalid.code,
  errors.JWSSignatureVerificationFailed.code,
  errors.JOSEAlgNotAllowed.code,
  errors.JOSENotSupported.code,
  errors.JWKSNoMatchingKey.code,
  errors.JWKSMultipleMatchingKeys.code,
]);

const SUPABASE_CLAIMS = z.object({ sub: z.guid(), aal: AAL });
const SPACE_ROW = z.object({ id: z.guid() });
const API_KEY_ROW = z.object({
  id: z.guid(),
  user_id: z.guid(),
  space_id: z.guid(),
  scopes: z.array(z.string()),
  disabled_tools: z.array(z.string()),
  expires_at_ms: z.number().nullable(),
});
const OAUTH_TOKEN_ROW = z.object({
  client_id: z.string(),
  user_id: z.guid(),
  space_id: z.guid(),
  scopes: z.array(z.string()),
  resource: z.string().nullable(),
  expires_at_ms: z.number(),
});

type JwksEnv = Readonly<{
  SUPABASE_URL?: string | undefined;
  SUPABASE_JWKS_URL?: string | undefined;
}>;

function urlOf(variable: keyof JwksEnv, value: string): URL | null {
  const url = URL.parse(value);
  if (url === null)
    console.error(JSON.stringify({ level: "error", event: "invalid_env", variable }));
  return url;
}

// Source: docs/DEPLOYMENT.md §1.2 and §5.1.
export function jwksFrom(env: JwksEnv): JWTVerifyGetKey | null {
  const explicit = env.SUPABASE_JWKS_URL?.trim() ?? "";
  const base = env.SUPABASE_URL?.trim().replace(/\/+$/, "") ?? "";
  const url =
    explicit !== ""
      ? urlOf("SUPABASE_JWKS_URL", explicit)
      : base !== ""
        ? urlOf("SUPABASE_URL", `${base}/auth/v1/.well-known/jwks.json`)
        : null;
  return url === null ? null : createRemoteJWKSet(url);
}

function sha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createPrincipalResolver(deps: {
  readonly database: Database;
  readonly jwks: JWTVerifyGetKey | null;
  readonly now?: () => number;
  readonly cacheTtlMs?: number;
}): PrincipalLookups {
  const { database, jwks } = deps;
  const now = deps.now ?? Date.now;
  const ttlMs = deps.cacheTtlMs ?? LOOKUP_TTL_MS;
  const lookups = { max: LOOKUP_MAX_ENTRIES, ttlMs, now };
  const credentials: ApiKeyCache = createLruCache(lookups);
  const users: UserCache = createLruCache(lookups);
  const stamped = createLruCache<string, true>({ ...lookups, ttlMs: LAST_USED_EVERY_MS });
  let evictions = 0;

  async function spaceOwnedBy(userId: string): Promise<string | null> {
    const cached = users.get(userId);
    if (cached !== undefined) return cached;
    const [row] = await asService(database, "read only", (service) =>
      service.execute(sql`select id from public.spaces where owner_id = ${userId}`),
    );
    if (row === undefined) return null;
    const spaceId = SPACE_ROW.parse(row).id;
    users.set(userId, spaceId);
    return spaceId;
  }

  async function fromJwt(token: string): Promise<UserPrincipal | null> {
    if (jwks === null) return null;
    const verified = await jwtVerify(token, jwks, {
      algorithms: ["ES256"],
      audience: SUPABASE_AUDIENCE,
      requiredClaims: ["exp"],
    }).catch((error: unknown) => {
      if (error instanceof errors.JOSEError && TOKEN_FAULTS.has(error.code)) return null;
      throw error;
    });
    const claims = SUPABASE_CLAIMS.safeParse(verified?.payload);
    if (!claims.success) return null;
    const spaceId = await spaceOwnedBy(claims.data.sub);
    if (spaceId === null) return null;
    return { kind: "user", userId: claims.data.sub, spaceId, aal: claims.data.aal };
  }

  async function lookUpApiKey(hash: string): Promise<Credential | null> {
    const [row] = await asService(database, "read only", (service) =>
      service.execute(sql`select id, user_id, space_id, scopes, disabled_tools,
          (extract(epoch from expires_at) * 1000)::float8 as expires_at_ms
        from private.api_keys
        where hash = ${hash} and revoked_at is null and (expires_at is null or expires_at > now())`),
    );
    if (row === undefined) return null;
    const key = API_KEY_ROW.parse(row);
    return {
      principal: {
        kind: "api_key",
        keyId: key.id,
        userId: key.user_id,
        spaceId: key.space_id,
        scopes: key.scopes,
        disabledTools: key.disabled_tools,
      },
      expiresAtMs: key.expires_at_ms,
    };
  }

  async function lookUpOAuthToken(hash: string): Promise<Credential | null> {
    const [row] = await asService(database, "read only", (service) =>
      service.execute(sql`select client_id, user_id, space_id, scopes, resource,
          (extract(epoch from expires_at) * 1000)::float8 as expires_at_ms
        from private.oauth_tokens
        where token_hash = ${hash} and revoked_at is null and expires_at > now()`),
    );
    if (row === undefined) return null;
    const token = OAUTH_TOKEN_ROW.parse(row);
    return {
      principal: {
        kind: "oauth",
        clientId: token.client_id,
        userId: token.user_id,
        spaceId: token.space_id,
        scopes: token.scopes,
        resource: token.resource,
      },
      expiresAtMs: token.expires_at_ms,
    };
  }

  async function stampLastUsed(keyId: string): Promise<void> {
    if (stamped.get(keyId) !== undefined) return;
    stamped.set(keyId, true);
    await asService(database, "read write", (service) =>
      service.execute(sql`update private.api_keys set last_used_at = now() where id = ${keyId}`),
    );
  }

  async function fromOpaque(
    token: string,
    lookUp: (hash: string) => Promise<Credential | null>,
    policy: "cached" | "fresh" = "cached",
  ): Promise<OAuthPrincipal | ApiKeyPrincipal | null> {
    const hash = sha256(token);
    const evictionsBefore = evictions;
    const cached = policy === "cached" ? credentials.get(hash) : undefined;
    const credential = cached ?? (await lookUp(hash));
    if (
      credential === null ||
      (credential.expiresAtMs !== null && credential.expiresAtMs <= now())
    ) {
      credentials.delete(hash);
      return null;
    }
    if (cached === undefined && evictions === evictionsBefore) credentials.set(hash, credential);
    if (credential.principal.kind === "api_key") await stampLastUsed(credential.principal.keyId);
    return credential.principal;
  }

  function resolve(bearer: string, keyPolicy: "cached" | "fresh" = "cached") {
    if (bearer.startsWith(JWT_PREFIX)) return fromJwt(bearer);
    if (bearer.startsWith(OAUTH_TOKEN_PREFIX)) return fromOpaque(bearer, lookUpOAuthToken);
    if (bearer.startsWith(API_KEY_PREFIX)) return fromOpaque(bearer, lookUpApiKey, keyPolicy);
    return Promise.resolve(null);
  }

  return {
    resolve,
    resolveForMcp: (bearer) => resolve(bearer, "fresh"),
    evict: (credentialHash) => {
      evictions += 1;
      credentials.delete(credentialHash);
    },
  };
}
