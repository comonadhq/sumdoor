import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { z } from "zod";

import { buildRegistry } from "../api/registry";
import { createPrincipalResolver, jwksFrom } from "../api/resolve-principal";
import { createApp } from "../app";
import type { AuthVariables } from "../rest/middleware/auth";
import { restRouter } from "../rest/router";
import { mcpRouter } from "../rest/routers/mcp";
import { oauthRouter } from "../rest/routers/oauth";
import { appRouter } from "../trpc/routers/_app";
import { computeS256Challenge } from "../utils/pkce";
import { asServiceRole, openDatabase, OWNER_ID, serveJwks, type TestJwks } from "./harness";

const database = openDatabase();
const doors = buildRegistry(appRouter);

const REGISTERED = z.object({
  client_id: z.string(),
  client_name: z.string(),
  redirect_uris: z.array(z.string()),
  grant_types: z.array(z.string()),
  response_types: z.array(z.string()),
  token_endpoint_auth_method: z.literal("none"),
  scope: z.string(),
});

const createdClients: string[] = [];

let jwks: TestJwks;
let ownerJwt: string;

function timedRouter(now: () => number, maxDcrRateKeys?: number) {
  const { resolve, evict } = createPrincipalResolver({
    database,
    jwks: jwksFrom({ SUPABASE_URL: jwks.supabaseUrl }),
  });
  const deps = {
    database,
    resolve,
    router: appRouter,
    doors,
    env: {},
    serverUrl: "https://api.sumdoor.com",
    appUrl: "https://app.sumdoor.com",
  };
  return new Hono<{ Variables: AuthVariables }>()
    .use(requestId())
    .route("/", oauthRouter({ ...deps, evict, now, maxDcrRateKeys }))
    .route("/", restRouter(deps))
    .route("/", mcpRouter(deps));
}

beforeAll(async () => {
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
  await asServiceRole(database, sql`delete from private.oauth_clients where name like 'DCR Test%'`);
});

afterAll(async () => {
  for (const clientId of createdClients) {
    await asServiceRole(
      database,
      sql`delete from private.oauth_clients where client_id = ${clientId}`,
    );
  }
  await jwks.stop();
  await database.$client.end();
});

describe("POST /oauth/register (RFC 7591 DCR)", () => {
  const app = createApp({ database, env: {}, router: appRouter });

  test("registers a public client with an allowlisted redirect URI and persists it as dcr [control:OA-dcr]", async () => {
    const res = await app.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "DCR Test Claude",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
        scope: "read",
      }),
    });

    expect(res.status).toBe(201);
    const body = REGISTERED.parse(await res.json());
    createdClients.push(body.client_id);
    expect(body.client_name).toBe("DCR Test Claude");
    expect(body.redirect_uris).toEqual(["https://claude.ai/api/mcp/auth_callback"]);
    expect(body.grant_types).toEqual(["authorization_code", "refresh_token"]);
    expect(body.response_types).toEqual(["code"]);

    const [row] = await asServiceRole(
      database,
      sql`select registration_kind, client_secret_hash, redirect_uris, scopes
        from private.oauth_clients where client_id = ${body.client_id}`,
    );
    expect(row).toEqual({
      registration_kind: "dcr",
      client_secret_hash: null,
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      scopes: ["read"],
    });
  });

  test.each([
    ["missing auth method", { token_endpoint_auth_method: undefined }],
    ["confidential client", { token_endpoint_auth_method: "client_secret_basic" }],
    ["unknown method", { token_endpoint_auth_method: "other" }],
    ["null method", { token_endpoint_auth_method: null }],
    ["blank name", { client_name: "  " }],
    ["non-string name", { client_name: 1 }],
    ["long name", { client_name: "x".repeat(121) }],
    ["invalid text", { client_name: "DCR Test\0" }],
    ["missing code grant", { grant_types: ["refresh_token"] }],
    ["duplicate code grant", { grant_types: ["authorization_code", "authorization_code"] }],
    ["unsupported grant", { grant_types: ["authorization_code", "password"] }],
    ["non-list grants", { grant_types: "authorization_code" }],
    ["extra response type", { response_types: ["code", "token"] }],
    ["non-list responses", { response_types: "code" }],
    ["non-string scope", { scope: ["read"] }],
    ["merchant administration", { scope: "profile.read merchants.admin" }],
    ["market administration", { scope: "markets.admin" }],
    ["profile deletion", { scope: "profile.delete" }],
  ])("refuses %s before registration [control:DCR-metadata]", async (label, fields) => {
    const client = timedRouter(Date.now);
    const res = await client.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: `DCR Test Metadata ${label}`,
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
        ...fields,
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_client_metadata",
      error_description: expect.any(String),
    });
    const rows = await asServiceRole(
      database,
      sql`select client_id from private.oauth_clients where name = ${`DCR Test Metadata ${label}`}`,
    );
    expect(rows).toHaveLength(0);
  });

  test.each([
    { uris: ["https://evil.example/callback"] },
    { uris: [" https://claude.ai/api/mcp/auth_callback"] },
    { uris: ["https://claude.ai/api/mcp/auth_callback", "https://evil.example/callback"] },
    { uris: ["https://chatgpt.com/connector/oauth/client", 7] },
    { uris: [] },
  ])("refuses the whole redirect list %j without a write [control:DCR-list]", async ({ uris }) => {
    const res = await app.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "DCR Test Redirects",
        redirect_uris: uris,
        token_endpoint_auth_method: "none",
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_redirect_uri",
      error_description: expect.any(String),
    });
    const rows = await asServiceRole(
      database,
      sql`select client_id from private.oauth_clients where name = 'DCR Test Redirects'`,
    );
    expect(rows).toHaveLength(0);
  });

  test("at capacity, new IPs wait and tracked IPs keep their counts [control:DCR-capacity]", async () => {
    let time = Date.parse("2026-01-01T12:00:42.250Z");
    const limited = timedRouter(() => time, 2);
    const invalidRegistration = (ip: string) =>
      limited.request("/oauth/register", {
        method: "POST",
        headers: { "fly-client-ip": ip, "x-request-id": "req-dcr-capacity" },
        body: "{}",
      });
    const blocked = "203.0.113.10";
    const known = "203.0.113.11";
    const unseen = "203.0.113.12";
    for (let i = 0; i < 10; i += 1) expect((await invalidRegistration(blocked)).status).toBe(400);
    expect((await invalidRegistration(blocked)).status).toBe(429);
    expect((await invalidRegistration(known)).status).toBe(400);
    const overflow = await invalidRegistration(unseen);
    expect(overflow.status).toBe(429);
    expect(overflow.headers.get("retry-after")).toBe("18");
    expect(await overflow.json()).toEqual({
      error: "Too many requests",
      code: "RATE_LIMITED",
      requestId: "req-dcr-capacity",
    });
    expect((await invalidRegistration(blocked)).status).toBe(429);
    expect((await invalidRegistration(known)).status).toBe(400);
    time = Date.parse("2026-01-01T12:01:00.000Z");
    expect((await invalidRegistration(unseen)).status).toBe(400);
    expect((await invalidRegistration(blocked)).status).toBe(400);
    expect((await invalidRegistration(known)).status).toBe(429);
  });

  test("the eleventh call waits for a new minute on its IP [control:DCR-window]", async () => {
    let time = Date.parse("2026-01-01T12:00:42.250Z");
    const limited = timedRouter(() => time);
    async function call(ip: string) {
      const response = await limited.request("/oauth/register", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "fly-client-ip": ip,
          "x-request-id": "req-dcr-limit",
        },
        body: JSON.stringify({
          client_name: "DCR Test Burst",
          token_endpoint_auth_method: "none",
          redirect_uris: ["http://127.0.0.1:41234/callback"],
        }),
      });
      if (response.status === 201) {
        createdClients.push(REGISTERED.parse(await response.json()).client_id);
      }
      return response;
    }

    const ip = "203.0.113.10";
    for (let i = 1; i <= 10; i += 1) expect((await call(ip)).status).toBe(201);
    const eleventh = await call(ip);
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get("retry-after")).toBe("18");
    expect(await eleventh.json()).toEqual({
      error: "Too many requests",
      code: "RATE_LIMITED",
      requestId: "req-dcr-limit",
    });
    expect((await call("203.0.113.11")).status).toBe(201);
    time = Date.parse("2026-01-01T12:00:59.999Z");
    expect((await call(ip)).headers.get("retry-after")).toBe("1");
    time += 1;
    const recovered = await call(ip);
    expect(recovered.status).toBe(201);
    expect(recovered.headers.get("retry-after")).toBeNull();
    const [row] = await asServiceRole(
      database,
      sql`select count(*)::int as total from private.oauth_clients where name = 'DCR Test Burst'`,
    );
    expect(row).toEqual({ total: 12 });
  });
});

const REGISTERED_AT = Date.parse("2026-01-01T00:00:00.000Z");
const EXPIRES_AT = Date.parse("2026-04-01T00:00:00.000Z");
const CALLBACK = "https://chatgpt.com/connector/oauth/v1/callback";
const VERIFIER = "dcr_expiry_verifier_abcdefghijklmnopqrstuvwxyz_0123456";

async function registration(callback = CALLBACK) {
  let time = REGISTERED_AT;
  const app = timedRouter(() => time);
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(path === "/oauth/authorize" ? { authorization: `Bearer ${ownerJwt}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const response = await post("/oauth/register", {
    client_name: "DCR Test Connector",
    token_endpoint_auth_method: "none",
    redirect_uris: [callback],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: "profile.read",
  });
  expect(response.status).toBe(201);
  const { client_id } = REGISTERED.parse(await response.json());
  createdClients.push(client_id);
  const params = {
    client_id,
    response_type: "code",
    state: "dcr-consent",
    code_challenge_method: "S256",
    code_challenge: computeS256Challenge(VERIFIER),
  };
  return {
    clientId: client_id,
    setTime(ms: number) {
      time = ms;
    },
    async accessStatus(token: string) {
      const authorization = `Bearer ${token}`;
      const profile = await app.request("/v1/profile", { headers: { authorization } });
      const mcp = await app.request("/mcp", {
        method: "POST",
        headers: {
          authorization,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      return { profile: profile.status, mcp: mcp.status };
    },
    preview: (redirect_uri = callback) =>
      app.request(`/oauth/authorize?${new URLSearchParams({ ...params, redirect_uri })}`),
    consent: (redirect_uri = callback) =>
      post("/oauth/authorize", { ...params, redirect_uri, decision: "allow" }),
    exchange: (code: string, redirect_uri = callback) =>
      post("/oauth/token", {
        client_id,
        grant_type: "authorization_code",
        code,
        code_verifier: VERIFIER,
        redirect_uri,
      }),
    refresh: (refresh_token: string) =>
      post("/oauth/token", {
        client_id,
        grant_type: "refresh_token",
        refresh_token,
      }),
    revoke: (token: string, id = client_id) => post("/oauth/revoke", { client_id: id, token }),
    revokeByToken: (token: string) => post("/oauth/revoke", { token }),
  };
}

async function grantState(clientId: string) {
  const [row] = await asServiceRole(
    database,
    sql`select
    (select count(*)::int from private.platform_audit
      where door = 'oauth.authorize' and target_id = ${clientId}) as grants,
    (select count(*)::int from private.oauth_codes where client_id = ${clientId}) as codes,
    (select count(*)::int from private.oauth_codes where client_id = ${clientId} and used_at is null) as unused,
    (select count(*)::int from private.oauth_tokens where client_id = ${clientId}) as tokens,
    (select count(*)::int from private.oauth_tokens where client_id = ${clientId} and revoked_at is null) as active`,
  );
  return row;
}

async function codeFrom(response: Response, callback = CALLBACK): Promise<string> {
  expect(response.status).toBe(200);
  const { redirectUrl } = z.object({ redirectUrl: z.string() }).parse(await response.json());
  expect(redirectUrl.split("?")[0]).toBe(callback);
  return z.string().min(1).parse(new URL(redirectUrl).searchParams.get("code"));
}

async function tokensFrom(response: Response) {
  expect(response.status).toBe(200);
  return z
    .object({ access_token: z.string(), refresh_token: z.string() })
    .parse(await response.json());
}

const PLATFORM = "https://chatgpt.com/connector_platform_oauth_redirect";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

test.each([
  { registered: CLAUDE, allowed: CLAUDE, refused: PLATFORM },
  { registered: PLATFORM, allowed: PLATFORM, refused: CALLBACK },
  { registered: CALLBACK, allowed: CALLBACK, refused: "https://chatgpt.com/connector/oauth/other" },
  {
    registered: "http://127.0.0.1:49152/callback",
    allowed: "http://127.0.0.1:80/callback",
    refused: "http://127.0.0.1:49152/other",
  },
])(
  "binds consent and exchange to %j [control:DCR-callback]",
  async ({ registered, allowed, refused }) => {
    const client = await registration(registered);
    for (const response of [await client.preview(refused), await client.consent(refused)]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_request" });
    }
    expect((await client.preview(allowed)).status).toBe(200);
    const code = await codeFrom(await client.consent(allowed), allowed);
    const wrong = await client.exchange(code, registered === allowed ? refused : registered);
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: "invalid_grant" });
    expect((await client.exchange(code, allowed)).status).toBe(200);
    expect(await grantState(client.clientId)).toEqual({
      grants: 1,
      codes: 1,
      unused: 0,
      tokens: 1,
      active: 1,
    });
  },
);

describe("DCR registration lifetime", () => {
  test("expiry between preview and Allow creates no grant [control:DCR-consent]", async () => {
    const client = await registration();
    client.setTime(EXPIRES_AT - 1);
    expect((await client.preview()).status).toBe(200);
    client.setTime(EXPIRES_AT);
    for (const response of [await client.preview(), await client.consent()]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "invalid_request",
        error_description: "unknown client_id",
      });
    }
    expect(await grantState(client.clientId)).toEqual({
      grants: 0,
      codes: 0,
      unused: 0,
      tokens: 0,
      active: 0,
    });
  });

  test("expiry preserves unused codes and cannot rotate a grant [control:DCR-tokens]", async () => {
    const client = await registration();
    client.setTime(EXPIRES_AT - 1);
    const first = await codeFrom(await client.consent());
    const initial = await tokensFrom(await client.exchange(first));
    const rotated = await tokensFrom(await client.refresh(initial.refresh_token));
    const unused = await codeFrom(await client.consent());
    const before = await grantState(client.clientId);
    expect(before).toEqual({ grants: 1, codes: 2, unused: 1, tokens: 2, active: 1 });
    client.setTime(EXPIRES_AT);
    const exchange = await client.exchange(unused);
    expect(exchange.status).toBe(400);
    expect(await exchange.json()).toEqual({
      error: "invalid_grant",
      error_description: "authorization code is invalid, expired, or already used",
    });
    const rotation = await client.refresh(rotated.refresh_token);
    expect(rotation.status).toBe(400);
    expect(await rotation.json()).toEqual({
      error: "invalid_grant",
      error_description: "refresh token is invalid, expired, or revoked",
    });
    expect(await grantState(client.clientId)).toEqual(before);
  });

  test.each(["code replay", "refresh reuse"])(
    "%s after registration expiry revokes the live grant [control:DCR-replay]",
    async (scenario) => {
      const client = await registration();
      client.setTime(EXPIRES_AT - 1);
      const code = await codeFrom(await client.consent());
      const first = await tokensFrom(await client.exchange(code));
      const live =
        scenario === "code replay"
          ? first
          : await tokensFrom(await client.refresh(first.refresh_token));

      client.setTime(EXPIRES_AT + 1000);
      expect(await client.accessStatus(live.access_token)).toEqual({ profile: 200, mcp: 200 });
      const replay =
        scenario === "code replay"
          ? await client.exchange(code)
          : await client.refresh(first.refresh_token);
      expect(replay.status).toBe(400);
      expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
      expect(await client.accessStatus(live.access_token)).toEqual({ profile: 401, mcp: 401 });
      expect(await grantState(client.clientId)).toMatchObject({ active: 0 });
      const events = await asServiceRole(
        database,
        sql`select type, band from public.activities
          where dedup_key = ${`${client.clientId}:oauth.token_revoked`}`,
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ type: "oauth_token_revoked", band: "audit" });
    },
  );

  test.each(["access_token", "refresh_token"] as const)(
    "an expired client can revoke its own %s only [control:DCR-revoke]",
    async (kind) => {
      const client = await registration();
      const foreign = await registration();
      client.setTime(EXPIRES_AT - 1);
      const code = await codeFrom(await client.consent());
      const tokens = await tokensFrom(await client.exchange(code));
      client.setTime(EXPIRES_AT + 1000);
      const mismatch = await client.revoke(tokens[kind], foreign.clientId);
      expect(mismatch.status).toBe(200);
      expect(await mismatch.text()).toBe("");
      expect(await grantState(client.clientId)).toMatchObject({ tokens: 1, active: 1 });
      expect(await client.accessStatus(tokens.access_token)).toEqual({ profile: 200, mcp: 200 });

      const revoked = await client.revoke(tokens[kind]);
      expect(revoked.status).toBe(200);
      expect(await revoked.text()).toBe("");
      expect(await client.accessStatus(tokens.access_token)).toEqual({ profile: 401, mcp: 401 });
      expect(await grantState(client.clientId)).toMatchObject({ tokens: 1, active: 0 });
    },
  );

  test("the token holder can revoke without a client ID after expiry [control:DCR-holder]", async () => {
    const client = await registration();
    client.setTime(EXPIRES_AT - 1);
    const code = await codeFrom(await client.consent());
    const { refresh_token: refresh } = await tokensFrom(await client.exchange(code));
    client.setTime(EXPIRES_AT + 1);
    expect(await grantState(client.clientId)).toMatchObject({ tokens: 1, active: 1 });
    expect((await client.revokeByToken(refresh)).status).toBe(200);
    expect(await grantState(client.clientId)).toMatchObject({ tokens: 1, active: 0 });
  });

  test("a static client can still consent and rotate after 90 days [control:DCR-static]", async () => {
    const client = await registration();
    await asServiceRole(
      database,
      sql`update private.oauth_clients set registration_kind = 'static'
      where client_id = ${client.clientId}`,
    );
    client.setTime(EXPIRES_AT + 1);
    expect((await client.preview()).status).toBe(200);
    const code = await codeFrom(await client.consent());
    const { refresh_token: refresh } = await tokensFrom(await client.exchange(code));
    expect((await client.refresh(refresh)).status).toBe(200);
    expect(await grantState(client.clientId)).toEqual({
      grants: 1,
      codes: 1,
      unused: 0,
      tokens: 2,
      active: 1,
    });
  });
});
