import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { API_KEY_CREATE_RESULT } from "../services/access/api-keys";
import { appRouter } from "../trpc/routers/_app";
import {
  ADMIN_ID,
  asServiceRole,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  serveJwks,
  spaceIdOf,
  type TestJwks,
} from "./harness";

const database = openDatabase();
let jwks: TestJwks;
let ownerSpaceId: string;
let otherSpaceId: string;
let adminSpaceId: string;

const createdKeyIds: string[] = [];
const createdClientIds: string[] = [];

const TRPC_OK = z.object({ result: z.object({ data: z.object({ json: z.unknown() }) }) });
const TRPC_ERR = z.object({
  error: z.object({
    json: z.object({
      data: z.object({
        error: z.string(),
        code: z.string(),
        reason: z.string().optional(),
        requiredScope: z.string().nullable().optional(),
        requestId: z.string(),
      }),
    }),
  }),
});

async function callTrpc(
  app: ReturnType<typeof createApp>,
  procedure: string,
  method: "GET" | "POST",
  bearer: string,
  input?: unknown,
  requestId = "req-dev-test",
) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${bearer}`,
    "x-request-id": requestId,
  };
  const res =
    method === "GET"
      ? await app.request(`/trpc/${procedure}`, { headers })
      : await app.request(`/trpc/${procedure}`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ json: input }),
        });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  jwks = await serveJwks();
  ownerSpaceId = await spaceIdOf(database, OWNER_ID);
  otherSpaceId = await spaceIdOf(database, OTHER_ID);
  adminSpaceId = await spaceIdOf(database, ADMIN_ID);
});

afterAll(async () => {
  for (const id of createdKeyIds) {
    await asServiceRole(database, sql`delete from private.api_keys where id = ${id}::uuid`);
  }
  for (const clientId of createdClientIds) {
    await asServiceRole(
      database,
      sql`delete from private.oauth_clients where client_id = ${clientId}`,
    );
  }
  try {
    await jwks.stop();
  } finally {
    await database.$client.end();
  }
});

describe("developer.* Doors, API keys, OAuth client revocation, and persona isolation [control:B05-S6]", () => {
  test("mints a show-once read-only key, stores only hash/prefix/hint, serves /v1/profile, blocks write with 403, and revokes immediately (cache eviction and TTL 0)", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: appRouter,
    });
    const appNoCache = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: appRouter,
      cacheTtlMs: 0,
    });

    const ownerAal2Jwt = await jwks.sign(OWNER_ID, "aal2");
    const createRequestId = crypto.randomUUID();
    const created = await callTrpc(
      app,
      "developer.apiKeys.create",
      "POST",
      ownerAal2Jwt,
      {
        name: "B05/S6 read key",
        scopes: ["read"],
        disabledTools: ["profile_options"],
      },
      createRequestId,
    );
    expect(created.status).toBe(200);

    const parsed = z
      .object({
        secret: z.string(),
        key: z.object({
          id: z.guid(),
          name: z.string(),
          prefix: z.string(),
          hint: z.string(),
          scopes: z.array(z.string()),
          disabledTools: z.array(z.string()),
          revokedAt: z.string().nullable(),
        }),
      })
      .parse(TRPC_OK.parse(created.body).result.data.json);

    createdKeyIds.push(parsed.key.id);

    expect(parsed.secret.startsWith("sumdoor_pat_")).toBe(true);
    expect(parsed.key.prefix).toBe("sumdoor_pat_");
    expect(parsed.key.hint).toBe(parsed.secret.slice(-4));
    expect(parsed.key.scopes).toContain("profile.read");
    expect(parsed.key.scopes).not.toContain("profile.write");
    expect(parsed.key.scopes).not.toContain("merchants.admin");
    expect(parsed.key.disabledTools).toEqual(["profile_options"]);

    const expectedHash = createHash("sha256").update(parsed.secret).digest("hex");
    const [dbRow] = await asServiceRole(
      database,
      sql`select hash, prefix, hint, name, disabled_tools from private.api_keys where id = ${parsed.key.id}::uuid`,
    );
    expect(dbRow).toEqual({
      hash: expectedHash,
      prefix: "sumdoor_pat_",
      hint: parsed.secret.slice(-4),
      name: "B05/S6 read key",
      disabled_tools: ["profile_options"],
    });

    const [auditRow] = await asServiceRole(
      database,
      sql`select door, target_kind, target_id, space_id, after::text as after
        from private.platform_audit where request_id = ${createRequestId}`,
    );
    expect(auditRow?.door).toBe("developer.apiKeys.create");
    expect(auditRow?.target_kind).toBe("api_key");
    expect(auditRow?.target_id).toBe(parsed.key.id);
    expect(auditRow?.space_id).toBe(ownerSpaceId);
    expect(String(auditRow?.after)).not.toContain(parsed.secret);
    expect(String(auditRow?.after)).not.toContain(expectedHash);

    const profileRes = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${parsed.secret}` },
    });
    expect(profileRes.status).toBe(200);
    const profileJson = z
      .object({
        id: z.guid(),
        space: z.object({ id: z.guid() }),
      })
      .parse(await profileRes.json());
    expect(profileJson.id).toBe(OWNER_ID);
    expect(profileJson.space.id).toBe(ownerSpaceId);

    const profileNoCache = await appNoCache.request("/v1/profile", {
      headers: { authorization: `Bearer ${parsed.secret}` },
    });
    expect(profileNoCache.status).toBe(200);

    const patchRes = await app.request("/v1/profile", {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${parsed.secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ fullName: "Blocked Write" }),
    });
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope: "profile.write",
    });

    const listed = await callTrpc(app, "developer.apiKeys.list", "GET", ownerAal2Jwt);
    expect(listed.status).toBe(200);
    const serializedList = JSON.stringify(listed.body);
    expect(serializedList).toContain(parsed.key.id);
    expect(serializedList).not.toContain(parsed.secret);
    expect(serializedList).not.toContain(expectedHash);

    const revokeRequestId = crypto.randomUUID();
    const revoked = await callTrpc(
      app,
      "developer.apiKeys.revoke",
      "POST",
      ownerAal2Jwt,
      { id: parsed.key.id },
      revokeRequestId,
    );
    expect(revoked.status).toBe(200);

    const afterRevokeCached = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${parsed.secret}` },
    });
    expect(afterRevokeCached.status).toBe(401);

    const afterRevokeTtl0 = await appNoCache.request("/v1/profile", {
      headers: { authorization: `Bearer ${parsed.secret}` },
    });
    expect(afterRevokeTtl0.status).toBe(401);

    const revokedAgain = await callTrpc(app, "developer.apiKeys.revoke", "POST", ownerAal2Jwt, {
      id: parsed.key.id,
    });
    expect(revokedAgain.status).toBe(200);
  });

  test("rejects non-grantable scopes, unknown disabled tools, and past expiry timestamps", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: appRouter,
    });
    const ownerAal2Jwt = await jwks.sign(OWNER_ID, "aal2");

    const badScope = await callTrpc(app, "developer.apiKeys.create", "POST", ownerAal2Jwt, {
      name: "Bad scope",
      scopes: ["merchants.admin"],
    });
    expect(badScope.status).toBe(400);

    const badTool = await callTrpc(app, "developer.apiKeys.create", "POST", ownerAal2Jwt, {
      name: "Bad tool",
      scopes: ["read"],
      disabledTools: ["nonexistent_tool"],
    });
    expect(badTool.status).toBe(400);

    const pastExpiry = await callTrpc(app, "developer.apiKeys.create", "POST", ownerAal2Jwt, {
      name: "Past expiry",
      scopes: ["read"],
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    expect(pastExpiry.status).toBe(400);
  });

  test("enforces persona isolation across AAL1, API key, other User, and Platform Admin", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: appRouter,
    });

    const ownerAal1Jwt = await jwks.sign(OWNER_ID, "aal1");
    const ownerAal2Jwt = await jwks.sign(OWNER_ID, "aal2");
    const otherAal2Jwt = await jwks.sign(OTHER_ID, "aal2");
    const adminAal2Jwt = await jwks.sign(ADMIN_ID, "aal2");

    const listAal1 = await callTrpc(app, "developer.apiKeys.list", "GET", ownerAal1Jwt);
    expect(listAal1.status).toBe(200);

    const createAal1 = await callTrpc(app, "developer.apiKeys.create", "POST", ownerAal1Jwt, {
      name: "AAL1 blocked",
      scopes: ["read"],
    });
    expect(createAal1.status).toBe(403);
    expect(TRPC_ERR.parse(createAal1.body).error.json.data.code).toBe("CAPABILITY_REQUIRED");

    const created = await callTrpc(app, "developer.apiKeys.create", "POST", ownerAal2Jwt, {
      name: "Owner isolation key",
      scopes: ["all"],
    });
    const minted = z
      .object({
        secret: z.string(),
        key: z.object({ id: z.guid() }),
      })
      .parse(TRPC_OK.parse(created.body).result.data.json);
    createdKeyIds.push(minted.key.id);

    for (const bearer of [ownerAal1Jwt, otherAal2Jwt, adminAal2Jwt, minted.secret]) {
      const response = await callTrpc(
        app,
        "developer.apiKeys.updateDisabledTools",
        "POST",
        bearer,
        {
          id: minted.key.id,
          disabledTools: ["profile_get"],
        },
      );
      expect(response.status).toBe(403);
      expect(JSON.stringify(response.body)).not.toContain(minted.key.id);
    }

    const keyListAttempt = await callTrpc(app, "developer.apiKeys.list", "GET", minted.secret);
    expect(keyListAttempt.status).toBe(403);
    expect(TRPC_ERR.parse(keyListAttempt.body).error.json.data.code).toBe("SCOPE_REQUIRED");

    const keyCreateAttempt = await callTrpc(
      app,
      "developer.apiKeys.create",
      "POST",
      minted.secret,
      {
        name: "Self-mint attempt",
        scopes: ["all"],
      },
    );
    expect(keyCreateAttempt.status).toBe(403);

    const otherList = await callTrpc(app, "developer.apiKeys.list", "GET", otherAal2Jwt);
    expect(otherList.status).toBe(200);
    expect(JSON.stringify(otherList.body)).not.toContain(minted.key.id);

    const adminList = await callTrpc(app, "developer.apiKeys.list", "GET", adminAal2Jwt);
    expect(adminList.status).toBe(200);
    expect(JSON.stringify(adminList.body)).not.toContain(minted.key.id);

    const adminRevokeForeign = await callTrpc(
      app,
      "developer.apiKeys.revoke",
      "POST",
      adminAal2Jwt,
      { id: minted.key.id },
      "req-same",
    );
    const adminRevokeMissing = await callTrpc(
      app,
      "developer.apiKeys.revoke",
      "POST",
      adminAal2Jwt,
      { id: crypto.randomUUID() },
      "req-same",
    );
    expect(adminRevokeForeign.status).toBe(403);
    expect(adminRevokeMissing.status).toBe(403);
    expect(adminRevokeForeign.body).toEqual(adminRevokeMissing.body);

    expect(otherSpaceId).not.toBe(ownerSpaceId);
    expect(adminSpaceId).not.toBe(ownerSpaceId);
  });

  test("lists and revokes authorised OAuth clients and immediately evicts access tokens", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: appRouter,
    });
    const ownerAal2Jwt = await jwks.sign(OWNER_ID, "aal2");
    const adminAal2Jwt = await jwks.sign(ADMIN_ID, "aal2");

    const clientId = `sumdoor_client_s6_${crypto.randomUUID().slice(0, 8)}`;
    createdClientIds.push(clientId);
    const rawAccess = `sumdoor_at_s6_${crypto.randomUUID().replace(/-/g, "")}`;
    const rawRefresh = `sumdoor_rt_s6_${crypto.randomUUID().replace(/-/g, "")}`;
    const tokenHash = createHash("sha256").update(rawAccess).digest("hex");
    const refreshHash = createHash("sha256").update(rawRefresh).digest("hex");

    await asServiceRole(
      database,
      sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
        values (${clientId}, 'S6 Test Connector', array['http://127.0.0.1:4321/callback']::text[], array['profile.read']::text[], 'dcr')`,
    );
    await asServiceRole(
      database,
      sql`insert into private.oauth_tokens (
          token_hash, refresh_token_hash, client_id, user_id, space_id, scopes, expires_at, refresh_expires_at
        ) values (
          ${tokenHash}, ${refreshHash}, ${clientId}, ${OWNER_ID}::uuid, ${ownerSpaceId}::uuid,
          array['profile.read']::text[], now() + interval '1 hour', now() + interval '30 days'
        )`,
    );

    const beforeRevoke = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${rawAccess}` },
    });
    expect(beforeRevoke.status).toBe(200);

    const created = await callTrpc(app, "developer.apiKeys.create", "POST", ownerAal2Jwt, {
      name: "Owner only",
      scopes: ["read"],
    });
    const { key } = API_KEY_CREATE_RESULT.parse(TRPC_OK.parse(created.body).result.data.json);
    createdKeyIds.push(key.id);
    const edit = await callTrpc(app, "developer.apiKeys.updateDisabledTools", "POST", rawAccess, {
      id: key.id,
      disabledTools: ["profile_get"],
    });
    expect(edit.status).toBe(403);
    expect(TRPC_ERR.parse(edit.body).error.json.data.code).toBe("SCOPE_REQUIRED");
    expect((await callTrpc(app, "developer.apiKeys.list", "GET", rawAccess)).status).toBe(403);

    const ownerClients = await callTrpc(app, "developer.oauthClients.list", "GET", ownerAal2Jwt);
    expect(ownerClients.status).toBe(200);
    expect(JSON.stringify(ownerClients.body)).toContain(clientId);

    const adminClients = await callTrpc(app, "developer.oauthClients.list", "GET", adminAal2Jwt);
    expect(adminClients.status).toBe(200);
    expect(JSON.stringify(adminClients.body)).not.toContain(clientId);

    const toolsRes = await callTrpc(app, "developer.tools.list", "GET", ownerAal2Jwt);
    expect(toolsRes.status).toBe(200);
    expect(JSON.stringify(toolsRes.body)).toContain("profile_get");

    const revokeRes = await callTrpc(app, "developer.oauthClients.revoke", "POST", ownerAal2Jwt, {
      clientId,
    });
    expect(revokeRes.status).toBe(200);
    expect(TRPC_OK.parse(revokeRes.body).result.data.json).toEqual({
      clientId,
      revokedCount: 1,
    });

    const afterRevoke = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${rawAccess}` },
    });
    expect(afterRevoke.status).toBe(401);

    const ownerClientsAfter = await callTrpc(
      app,
      "developer.oauthClients.list",
      "GET",
      ownerAal2Jwt,
    );
    expect(JSON.stringify(ownerClientsAfter.body)).not.toContain(clientId);
  });
});
