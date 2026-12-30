import { createHash, randomBytes } from "node:crypto";

import {
  expandScopes,
  GRANTABLE_GRANULAR_SCOPES,
  type Scope,
  SCOPE_ALIASES,
  type ScopeAlias,
} from "@sumdoor/permissions/scopes";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import {
  afterMutation,
  afterPrivilegedMutation,
  type PrivilegedMutationContext,
} from "../../api/after-mutation";
import type { SpacePrincipal } from "../../api/resolve-principal";
import type { Transaction } from "../../trpc/context";
import type { DomainEvent } from "../emission";
import { lockClientGrant, oauthTokenRevoked, REVOKED_GRANT_ROW } from "./oauth";

// Source: ADR 0006 D5; ADR 0011 D4; B05 Contracts › API keys.
const API_KEY_PREFIX = "sumdoor_pat_";
const KEY_RANDOM_BYTES = 32;
const HINT_LENGTH = 4;
const MAX_KEY_NAME_LENGTH = 100;

export const GRANTABLE_API_KEY_SCOPES: readonly (Scope | ScopeAlias)[] = [
  ...SCOPE_ALIASES,
  ...GRANTABLE_GRANULAR_SCOPES,
];

const GRANTABLE_SCOPE_BY_NAME: ReadonlyMap<string, Scope | ScopeAlias> = new Map(
  GRANTABLE_API_KEY_SCOPES.map((scope) => [scope, scope]),
);

const ISO_TIMESTAMP = z.string().min(1);

export const API_KEY_SUMMARY = z.object({
  id: z.guid(),
  name: z.string(),
  prefix: z.string(),
  hint: z.string(),
  scopes: z.array(z.string()),
  disabledTools: z.array(z.string()),
  lastUsedAt: ISO_TIMESTAMP.nullable(),
  expiresAt: ISO_TIMESTAMP.nullable(),
  revokedAt: ISO_TIMESTAMP.nullable(),
  createdAt: ISO_TIMESTAMP,
});

export type ApiKeySummary = z.output<typeof API_KEY_SUMMARY>;

const DISABLED_TOOLS = z.array(z.string().trim().min(1)).max(200);

export const API_KEY_UPDATE_DISABLED_TOOLS_INPUT = z.strictObject({
  id: z.guid(),
  disabledTools: DISABLED_TOOLS,
});

export const API_KEY_CREATE_INPUT = z.object({
  name: z.string().trim().min(1).max(MAX_KEY_NAME_LENGTH),
  scopes: z.array(z.string().trim().min(1)).min(1).max(100),
  disabledTools: DISABLED_TOOLS.optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
});

export type ApiKeyCreateInput = z.output<typeof API_KEY_CREATE_INPUT>;

export const API_KEY_CREATE_RESULT = z.object({
  key: API_KEY_SUMMARY,
  secret: z.string(),
});

export type ApiKeyCreateResult = z.output<typeof API_KEY_CREATE_RESULT>;

export const API_KEY_REVOKE_INPUT = z.object({
  id: z.guid(),
});

export const API_KEY_REVOKE_RESULT = z.object({
  id: z.guid(),
  revokedAt: ISO_TIMESTAMP,
});

export type ApiKeyRevokeResult = z.output<typeof API_KEY_REVOKE_RESULT>;

export const OAUTH_CLIENT_GRANT_SUMMARY = z.object({
  clientId: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  lastUsedAt: ISO_TIMESTAMP.nullable(),
  expiresAt: ISO_TIMESTAMP,
  activeTokenCount: z.number().int().positive(),
});

export type OAuthClientGrantSummary = z.output<typeof OAUTH_CLIENT_GRANT_SUMMARY>;

export const OAUTH_CLIENT_REVOKE_INPUT = z.object({
  clientId: z.string().trim().min(1),
});

export const OAUTH_CLIENT_REVOKE_RESULT = z.object({
  clientId: z.string(),
  revokedCount: z.number().int().nonnegative(),
});

export type OAuthClientRevokeResult = z.output<typeof OAUTH_CLIENT_REVOKE_RESULT>;

export const DEVELOPER_TOOL_DESCRIPTOR = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  scope: z.string(),
});

export type DeveloperToolDescriptor = z.output<typeof DEVELOPER_TOOL_DESCRIPTOR>;

const API_KEY_DB_ROW = z.object({
  id: z.guid(),
  name: z.string(),
  prefix: z.string(),
  hint: z.string(),
  scopes: z.array(z.string()),
  disabled_tools: z.array(z.string()),
  last_used_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  created_at: z.string(),
});

const REVOKED_KEY_DB_ROW = z.object({
  id: z.guid(),
  hash: z.string(),
  prefix: z.string(),
  hint: z.string(),
  scopes: z.array(z.string()),
  disabled_tools: z.array(z.string()),
  revoked_at: z.string(),
});

const EXISTING_KEY_DB_ROW = z.object({
  id: z.guid(),
  revoked_at: z.string().nullable(),
});

const OAUTH_CLIENT_DB_ROW = z.object({
  client_id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  last_used_at: z.string().nullable(),
  expires_at: z.string(),
  active_token_count: z.number().int().positive(),
});

const REVOKED_TOKEN_ROW = REVOKED_GRANT_ROW.extend({ token_hash: z.string() });
const CLIENT_NAME_ROW = z.object({ name: z.string() });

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

function toSummary(row: z.output<typeof API_KEY_DB_ROW>): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    hint: row.hint,
    scopes: row.scopes,
    disabledTools: row.disabled_tools,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

type CredentialChangeContext = PrivilegedMutationContext & {
  readonly evictCredential: (credentialHash: string) => void;
};

function evictAfterCommit(ctx: CredentialChangeContext, hashes: readonly string[]): void {
  ctx.onAfterCommit(() => {
    for (const hash of hashes) ctx.evictCredential(hash);
  });
}

type ApiKeyFacts = {
  readonly id: string;
  readonly prefix: string;
  readonly scopes: readonly string[];
  readonly disabledTools: readonly string[];
};

function apiKeyEvent(event: "api_key.created" | "api_key.revoked", key: ApiKeyFacts): DomainEvent {
  return {
    event,
    keyParts: [key.id, event],
    payload: {
      keyId: key.id,
      prefix: key.prefix,
      scopes: key.scopes,
      disabledTools: key.disabledTools,
    },
  };
}

export type CreateApiKeyRefusal = "invalid_scope" | "unknown_tool" | "expired_timestamp";

export type CreateApiKeyOutcome =
  | { readonly ok: true; readonly result: ApiKeyCreateResult }
  | { readonly ok: false; readonly refusal: CreateApiKeyRefusal; readonly detail: string };

const SUMMARY_COLUMNS = sql`
      id,
      name,
      prefix,
      hint,
      scopes,
      disabled_tools,
      to_char(last_used_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_used_at,
      to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at,
      to_char(revoked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as revoked_at,
      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at`;

export function validateDisabledTools(tools: readonly string[], allowed: ReadonlySet<string>) {
  const unique = [...new Set(tools)];
  const unknown = unique.find((tool) => !allowed.has(tool));
  if (unknown !== undefined) {
    return {
      ok: false,
      refusal: "unknown_tool",
      detail: `disabledTools: unknown tool "${unknown}"`,
    } as const;
  }
  return { ok: true, tools: unique } as const;
}

export async function listApiKeys(
  db: Transaction,
  principal: SpacePrincipal,
): Promise<ApiKeySummary[]> {
  const rows = await db.execute(sql`select
      ${SUMMARY_COLUMNS}
    from private.api_keys
    where space_id = ${principal.spaceId}::uuid
      and user_id = ${principal.userId}::uuid
    order by created_at desc, id desc`);
  return rows.map((row) => toSummary(API_KEY_DB_ROW.parse(row)));
}

export async function createApiKey(
  ctx: PrivilegedMutationContext,
  input: ApiKeyCreateInput,
  allowedToolNames: ReadonlySet<string>,
  now: () => number = Date.now,
): Promise<CreateApiKeyOutcome> {
  const resolvedTokens: (Scope | ScopeAlias)[] = [];
  for (const rawScope of input.scopes) {
    const matched = GRANTABLE_SCOPE_BY_NAME.get(rawScope);
    if (matched === undefined) {
      return {
        ok: false,
        refusal: "invalid_scope",
        detail: `scopes: "${rawScope}" is not a grantable API key scope`,
      };
    }
    resolvedTokens.push(matched);
  }
  const expandedScopes = expandScopes(resolvedTokens);
  if (expandedScopes.length === 0) {
    return {
      ok: false,
      refusal: "invalid_scope",
      detail: "scopes: at least one grantable scope is required",
    };
  }

  const validated = validateDisabledTools(input.disabledTools ?? [], allowedToolNames);
  if (!validated.ok) return validated;
  const disabledTools = validated.tools;

  const expiresAtIso = input.expiresAt ?? null;
  if (expiresAtIso !== null && Date.parse(expiresAtIso) <= now()) {
    return {
      ok: false,
      refusal: "expired_timestamp",
      detail: "expiresAt: expiry must be in the future",
    };
  }

  const secret = `${API_KEY_PREFIX}${randomBytes(KEY_RANDOM_BYTES).toString("base64url")}`;
  const hash = sha256(secret);
  const hint = secret.slice(-HINT_LENGTH);

  const [inserted] = await ctx.db.execute(sql`insert into private.api_keys (
      space_id, user_id, name, hash, prefix, hint, scopes, disabled_tools, expires_at
    ) values (
      ${ctx.principal.spaceId}::uuid,
      ${ctx.principal.userId}::uuid,
      ${input.name},
      ${hash},
      ${API_KEY_PREFIX},
      ${hint},
      ${textArray(expandedScopes)},
      ${textArray(disabledTools)},
      ${expiresAtIso}::timestamptz
    )
    returning
      ${SUMMARY_COLUMNS}`);

  const summary = toSummary(API_KEY_DB_ROW.parse(inserted));

  await afterPrivilegedMutation(
    ctx,
    {
      targetKind: "api_key",
      targetId: summary.id,
      before: null,
      after: {
        event: "api_key_created",
        name: summary.name,
        prefix: summary.prefix,
        hint: summary.hint,
        scopes: summary.scopes,
        disabledTools: summary.disabledTools,
        expiresAt: summary.expiresAt,
      },
    },
    [apiKeyEvent("api_key.created", summary)],
  );

  return { ok: true, result: { key: summary, secret } };
}

const EDITABLE_KEY_ROW = API_KEY_DB_ROW.extend({ hash: z.string() });

export async function updateDisabledTools(
  ctx: CredentialChangeContext,
  input: z.output<typeof API_KEY_UPDATE_DISABLED_TOOLS_INPUT>,
  allowedToolNames: ReadonlySet<string>,
) {
  const validated = validateDisabledTools(input.disabledTools, allowedToolNames);
  if (!validated.ok) return validated;
  const activeOwnedKey = sql`id = ${input.id}::uuid
    and user_id = ${ctx.principal.userId}::uuid
    and space_id = ${ctx.principal.spaceId}::uuid
    and revoked_at is null
    and (expires_at is null or expires_at > clock_timestamp())`;
  const [current] = await ctx.db.execute(sql`select ${SUMMARY_COLUMNS}, hash
    from private.api_keys where ${activeOwnedKey} for update`);
  if (!current) return { ok: false, refusal: "forbidden" } as const;
  const row = EDITABLE_KEY_ROW.parse(current);
  const disabledTools = validated.tools;
  if (
    row.disabled_tools.length === disabledTools.length &&
    disabledTools.every((tool) => row.disabled_tools.includes(tool))
  ) {
    afterMutation(ctx, []);
    return { ok: true, result: toSummary(row) } as const;
  }

  const [updated] = await ctx.db.execute(sql`update private.api_keys
    set disabled_tools = ${textArray(disabledTools)}
    where ${activeOwnedKey} returning ${SUMMARY_COLUMNS}`);
  if (!updated) return { ok: false, refusal: "forbidden" } as const;
  const summary = toSummary(API_KEY_DB_ROW.parse(updated));
  evictAfterCommit(ctx, [row.hash]);
  await afterPrivilegedMutation(
    ctx,
    {
      targetKind: "api_key",
      targetId: row.id,
      before: { disabledTools: row.disabled_tools },
      after: { event: "api_key_tools_updated", disabledTools },
    },
    [
      {
        event: "api_key.tools_updated",
        keyParts: [row.id],
        payload: { keyId: row.id, disabledTools },
      },
    ],
  );
  return { ok: true, result: summary } as const;
}

export type RevokeApiKeyOutcome =
  | { readonly ok: true; readonly result: ApiKeyRevokeResult }
  | { readonly ok: false; readonly refusal: "forbidden" };

export async function revokeApiKey(
  ctx: CredentialChangeContext,
  id: string,
): Promise<RevokeApiKeyOutcome> {
  const [updated] = await ctx.db.execute(sql`update private.api_keys
    set revoked_at = now()
    where id = ${id}::uuid
      and space_id = ${ctx.principal.spaceId}::uuid
      and user_id = ${ctx.principal.userId}::uuid
      and revoked_at is null
    returning
      id,
      hash,
      prefix,
      hint,
      scopes,
      disabled_tools,
      to_char(revoked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as revoked_at`);

  if (updated !== undefined) {
    const row = REVOKED_KEY_DB_ROW.parse(updated);
    evictAfterCommit(ctx, [row.hash]);
    await afterPrivilegedMutation(
      ctx,
      {
        targetKind: "api_key",
        targetId: row.id,
        before: { revokedAt: null },
        after: {
          event: "api_key_revoked",
          hint: row.hint,
          revokedAt: row.revoked_at,
        },
      },
      [apiKeyEvent("api_key.revoked", { ...row, disabledTools: row.disabled_tools })],
    );
    return { ok: true, result: { id: row.id, revokedAt: row.revoked_at } };
  }

  const [existing] = await ctx.db.execute(sql`select
      id,
      to_char(revoked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as revoked_at
    from private.api_keys
    where id = ${id}::uuid
      and space_id = ${ctx.principal.spaceId}::uuid
      and user_id = ${ctx.principal.userId}::uuid`);

  if (existing === undefined) {
    return { ok: false, refusal: "forbidden" };
  }
  const parsed = EXISTING_KEY_DB_ROW.parse(existing);
  if (parsed.revoked_at === null) {
    return { ok: false, refusal: "forbidden" };
  }
  afterMutation(ctx, []);
  return { ok: true, result: { id: parsed.id, revokedAt: parsed.revoked_at } };
}

export async function listAuthorizedOAuthClients(
  db: Transaction,
  principal: SpacePrincipal,
): Promise<OAuthClientGrantSummary[]> {
  const rows = await db.execute(sql`select
      c.client_id,
      c.name,
      array(
        select distinct s
        from private.oauth_tokens t2, unnest(t2.scopes) as s
        where t2.client_id = c.client_id
          and t2.space_id = ${principal.spaceId}::uuid
          and t2.user_id = ${principal.userId}::uuid
          and t2.revoked_at is null
          and t2.refresh_expires_at > now()
        order by s
      ) as scopes,
      to_char(max(t.last_used_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_used_at,
      to_char(max(t.refresh_expires_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at,
      count(*)::int as active_token_count
    from private.oauth_tokens t
    join private.oauth_clients c on c.client_id = t.client_id
    where t.space_id = ${principal.spaceId}::uuid
      and t.user_id = ${principal.userId}::uuid
      and t.revoked_at is null
      and t.refresh_expires_at > now()
    group by c.client_id, c.name
    order by max(t.refresh_expires_at) desc, c.client_id asc`);

  return rows.map((row) => {
    const parsed = OAUTH_CLIENT_DB_ROW.parse(row);
    return {
      clientId: parsed.client_id,
      name: parsed.name,
      scopes: parsed.scopes,
      lastUsedAt: parsed.last_used_at,
      expiresAt: parsed.expires_at,
      activeTokenCount: parsed.active_token_count,
    };
  });
}

export async function revokeOAuthClient(
  ctx: CredentialChangeContext,
  clientId: string,
): Promise<OAuthClientRevokeResult> {
  await lockClientGrant(ctx.db, clientId, ctx.principal.userId, ctx.principal.spaceId);

  const revokedTokens = await ctx.db.execute(sql`update private.oauth_tokens
    set revoked_at = now()
    where client_id = ${clientId}
      and space_id = ${ctx.principal.spaceId}::uuid
      and user_id = ${ctx.principal.userId}::uuid
      and revoked_at is null
    returning token_hash, scopes, resource`);

  const revokedCodes = await ctx.db.execute(sql`update private.oauth_codes
    set used_at = now()
    where client_id = ${clientId}
      and space_id = ${ctx.principal.spaceId}::uuid
      and user_id = ${ctx.principal.userId}::uuid
      and used_at is null
    returning scopes, resource`);

  const tokens = revokedTokens.map((row) => REVOKED_TOKEN_ROW.parse(row));
  const hashes = tokens.map((token) => token.token_hash);
  const grants = [...tokens, ...revokedCodes.map((row) => REVOKED_GRANT_ROW.parse(row))];

  if (grants.length === 0) {
    afterMutation(ctx, []);
  } else {
    evictAfterCommit(ctx, hashes);
    const [client] = await ctx.db.execute(
      sql`select name from private.oauth_clients where client_id = ${clientId}`,
    );
    await afterPrivilegedMutation(
      ctx,
      {
        targetKind: "oauth_client",
        targetId: clientId,
        before: { activeTokens: hashes.length },
        after: {
          event: "oauth_client_revoked",
          revokedTokens: hashes.length,
          revokedCodes: revokedCodes.length,
        },
      },
      [oauthTokenRevoked({ clientId, clientName: CLIENT_NAME_ROW.parse(client).name }, grants)],
    );
  }

  return { clientId, revokedCount: hashes.length };
}
