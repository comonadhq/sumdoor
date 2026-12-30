import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "@sumdoor/api/app";
import { buildRegistry } from "@sumdoor/api/registry";
import { appRouter } from "@sumdoor/api/trpc";
import {
  deriveCodeChallenge,
  discoverAuthorizationServer,
  EXIT_CODES,
  generateCodeVerifier,
  generateState,
  readCliConfig,
  runCli,
  runLoopbackLogin,
} from "@sumdoor/cli";
import { createDatabase, type Database } from "@sumdoor/db";
import { expandScopes, type Scope, type ScopeAlias } from "@sumdoor/permissions/scopes";
import { sql } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";

// Source: ADR 0011 D6, B25/S8, DS-383.
const CI_STACK_URL = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";
const OWNER_ID = "00000000-0000-4000-8000-000000000001";

const PROTECTED_RESOURCE = z.object({
  resource: z.string(),
  authorization_servers: z.array(z.string()).min(1),
  bearer_methods_supported: z.array(z.string()),
  scopes_supported: z.array(z.string()),
});

const AUTH_SERVER = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  registration_endpoint: z.string(),
  revocation_endpoint: z.string().optional(),
  code_challenge_methods_supported: z.array(z.string()),
  authorization_response_iss_parameter_supported: z.boolean(),
});

const PROFILE_SHAPE = z.object({
  id: z.uuid(),
  space: z.object({
    baseCurrency: z.string().regex(/^[A-Z]{3}$/),
  }),
});

const REGISTERED_CLIENT = z.object({
  client_id: z.string(),
  redirect_uris: z.array(z.string()),
  token_endpoint_auth_method: z.literal("none"),
  scope: z.string(),
});

const AUTHORIZE_DECISION = z.object({
  redirectUrl: z.string(),
});

const TOKEN_RESPONSE = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number().positive(),
  refresh_token: z.string(),
  scope: z.string(),
});

const INITIALIZED = z.object({
  result: z.object({
    protocolVersion: z.literal("2025-11-25"),
    serverInfo: z.object({ name: z.literal("sumdoor") }),
  }),
});

const DISCOVERED = z.object({
  result: z.object({ supportedVersions: z.array(z.string()) }),
});

const JSONRPC_TOOLS_LIST = z.object({
  result: z.object({
    tools: z.array(z.object({ name: z.string() })),
  }),
});

const JSONRPC_TOOL_CALL = z.object({
  result: z.object({
    content: z.array(z.object({ type: z.literal("text"), text: z.string() })).min(1),
  }),
});

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

function testDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL;
  if (configured !== undefined && configured.trim() !== "") return configured;
  if (process.env.CI === "true") return CI_STACK_URL;
  throw new Error(
    "DATABASE_URL is unset: outside CI run against a lane stack (`bun run stack:new <lane>`)",
  );
}

async function parseJsonOrSse(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    const dataLine = text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("data:"));
    if (dataLine === undefined) throw new Error("Missing SSE data frame");
    return JSON.parse(dataLine.slice("data:".length).trim());
  }
  return JSON.parse(text);
}

let database: Database | undefined;
let jwksServer: ReturnType<typeof Bun.serve> | undefined;
let apiServer: ReturnType<typeof Bun.serve> | undefined;
let baseUrl = "";
let ownerJwt = "";
let isExternal = false;
const createdClientIds: string[] = [];
const createdTokens: Array<{
  readonly revocationEndpoint: string;
  readonly token: string;
  readonly clientId: string;
}> = [];
const tempDirs: string[] = [];

function assertProfileMatchesMode(profileJson: unknown): void {
  const parsed = PROFILE_SHAPE.parse(profileJson);
  if (!isExternal) {
    expect(parsed.id === OWNER_ID && parsed.space.baseCurrency === "GBP").toBe(true);
  }
}

async function cleanupOAuthClients(db: Database, clientIds: readonly string[]): Promise<void> {
  if (clientIds.length === 0) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local role sumdoor_service`);
    for (const clientId of clientIds) {
      await tx.execute(sql`delete from private.oauth_tokens where client_id = ${clientId}`);
      await tx.execute(sql`delete from private.oauth_codes where client_id = ${clientId}`);
      await tx.execute(sql`delete from private.oauth_clients where client_id = ${clientId}`);
    }
  });
}

beforeAll(async () => {
  const externalUrl = process.env.MCP_CONTRACT_URL?.trim();
  if (externalUrl !== undefined && externalUrl !== "") {
    baseUrl = externalUrl.replace(/\/+$/, "");
    ownerJwt = process.env.MCP_CONTRACT_OWNER_JWT?.trim() ?? "";
    if (ownerJwt === "") {
      throw new Error(
        "MCP_CONTRACT_OWNER_JWT is required when MCP_CONTRACT_URL is set for external contract runs",
      );
    }
    isExternal = true;
    return;
  }

  database = createDatabase(testDatabaseUrl(), { max: 4 });
  const pair = await generateKeyPair("ES256", { extractable: true });
  const kid = crypto.randomUUID();
  const publicJwk = { ...(await exportJWK(pair.publicKey)), kid, alg: "ES256" };
  jwksServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ keys: [publicJwk] }),
  });
  ownerJwt = await new SignJWT({ aal: "aal1", role: "authenticated" })
    .setProtectedHeader({ alg: "ES256", kid })
    .setSubject(OWNER_ID)
    .setAudience("authenticated")
    .setExpirationTime("1h")
    .sign(pair.privateKey);

  let activeApp: ReturnType<typeof createApp> | undefined;
  apiServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      if (activeApp === undefined) return new Response("starting", { status: 503 });
      return activeApp.fetch(request);
    },
  });
  baseUrl = `http://127.0.0.1:${apiServer.port}`;
  activeApp = createApp({
    database,
    router: appRouter,
    env: {
      NODE_ENV: "test",
      PORT: String(apiServer.port),
      SUMDOOR_API_URL: baseUrl,
      SUMDOOR_APP_URL: "https://app.sumdoor.localhost",
      SUPABASE_JWKS_URL: `http://127.0.0.1:${jwksServer.port}/keys.json`,
      INTERNAL_API_KEY: "contract-test-internal-key",
    },
    onToolCalled: () => {},
  });
});

afterAll(async () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  if (database !== undefined) {
    try {
      await cleanupOAuthClients(database, createdClientIds);
    } finally {
      await database.$client.end({ timeout: 1 });
    }
  } else {
    for (const entry of createdTokens) {
      try {
        const revokeRes = await fetch(entry.revocationEndpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            token: entry.token,
            client_id: entry.clientId,
          }).toString(),
        });
        if (!revokeRes.ok) console.warn("Contract token revocation failed");
      } catch {
        console.warn("Contract token revocation failed");
      }
    }
  }
  await apiServer?.stop(true);
  await jwksServer?.stop(true);
});

const JSON_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

type Grant = readonly (Scope | ScopeAlias)[];

function expectedTools(grant: Grant): string[] {
  const scopes = new Set(expandScopes(grant));
  return buildRegistry(appRouter)
    .flatMap(({ mcp, scope }) => (mcp !== null && scopes.has(scope) ? [mcp.tool] : []))
    .sort();
}

async function checkTools(response: Response, grant: Grant) {
  expect(response.status).toBe(200);
  expect(response.headers.has("mcp-session-id")).toBe(false);
  const listed = JSONRPC_TOOLS_LIST.parse(await parseJsonOrSse(response));
  const names = listed.result.tools.map(({ name }) => name).sort();
  expect(names).toEqual(expectedTools(grant));
  expect(names).toEqual(expect.arrayContaining(["profile_get", "profile_options"]));
  expect(names).not.toContain("profile_update");
}

type ConnectorProfile = {
  readonly clientName: string;
  readonly redirectUri: string;
  readonly scope: string;
  readonly grant: Grant;
  readonly origin?: string;
  readonly otherRedirect?: string;
};

async function runOAuthDcrPkceHandshake(options: ConnectorProfile): Promise<string> {
  const origin: Record<string, string> = options.origin ? { origin: options.origin } : {};
  const challengeRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { ...JSON_HEADERS, ...origin },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  expect(challengeRes.status).toBe(401);
  const wwwAuth = challengeRes.headers.get("www-authenticate") ?? "";
  const protectedResourceUrl = `${baseUrl}/.well-known/oauth-protected-resource`;
  expect(wwwAuth).toBe(`Bearer resource_metadata="${protectedResourceUrl}", scope="read"`);

  const prRes = await fetch(protectedResourceUrl);
  expect(prRes.status).toBe(200);
  const protectedResource = PROTECTED_RESOURCE.parse(await prRes.json());
  expect(protectedResource.resource).toBe(baseUrl);
  expect(protectedResource.bearer_methods_supported).toEqual(["header"]);
  expect(protectedResource.scopes_supported).toEqual(
    expect.arrayContaining(options.scope.split(" ")),
  );
  const [authServerBase] = protectedResource.authorization_servers;
  expect(authServerBase).toBe(baseUrl);

  const asRes = await fetch(`${authServerBase}/.well-known/oauth-authorization-server`);
  expect(asRes.status).toBe(200);
  const asRaw: unknown = await asRes.json();
  expect(
    typeof asRaw === "object" && asRaw !== null && "client_id_metadata_document_supported" in asRaw,
  ).toBe(false);
  const authServer = AUTH_SERVER.parse(asRaw);
  expect(authServer.issuer).toBe(baseUrl);
  expect(authServer.registration_endpoint).toBe(`${baseUrl}/oauth/register`);
  expect(authServer.token_endpoint).toBe(`${baseUrl}/oauth/token`);
  expect(new URL(authServer.authorization_endpoint).pathname).toBe("/oauth/authorize");
  expect(authServer.authorization_response_iss_parameter_supported).toBe(true);
  expect(authServer.token_endpoint_auth_methods_supported).toEqual(["none"]);
  expect(authServer.code_challenge_methods_supported).toEqual(["S256"]);

  const dcrRes = await fetch(authServer.registration_endpoint, {
    method: "POST",
    headers: { ...JSON_HEADERS, ...origin },
    body: JSON.stringify({
      client_name: options.clientName,
      redirect_uris: [options.redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: options.scope,
    }),
  });
  expect(dcrRes.status).toBe(201);
  const registered = REGISTERED_CLIENT.parse(await dcrRes.json());
  createdClientIds.push(registered.client_id);

  expect(registered.redirect_uris).toEqual([options.redirectUri]);
  expect(registered.scope).toBe(options.scope);

  const verifier = generateCodeVerifier();
  const authorization = {
    client_id: registered.client_id,
    redirect_uri: options.redirectUri,
    response_type: "code",
    scope: options.scope,
    state: generateState(),
    code_challenge: deriveCodeChallenge(verifier),
    code_challenge_method: "S256",
    resource: protectedResource.resource,
  };
  const authorize = `${authServerBase}/oauth/authorize`;
  const query = new URLSearchParams(authorization);
  const previewRes = await fetch(`${authorize}?${query}`);
  expect(previewRes.status).toBe(200);
  const preview = z
    .object({
      client: z.object({ redirectUri: z.string() }),
      requestedScopes: z.array(z.string()),
      codeChallengeMethod: z.literal("S256"),
    })
    .parse(await previewRes.json());
  expect(preview.client.redirectUri).toBe(options.redirectUri);
  expect(preview.requestedScopes).toEqual(options.scope.split(" "));

  async function decide(decision: "allow" | "deny", redirect = options.redirectUri) {
    return fetch(authorize, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        ...authorization,
        redirect_uri: redirect,
        decision,
        ...(decision === "allow" ? { granted_scopes: options.grant } : {}),
      }),
    });
  }

  async function callback(response: Response) {
    expect(response.status).toBe(200);
    const { redirectUrl } = AUTHORIZE_DECISION.parse(await response.json());
    const url = new URL(redirectUrl);
    expect(redirectUrl.split("?")[0] === options.redirectUri && url.hash === "").toBe(true);
    expect(url.searchParams.get("state") === authorization.state).toBe(true);
    expect(url.searchParams.get("iss")).toBe(authServer.issuer);
    return url.searchParams;
  }

  if (options.otherRedirect) {
    expect(query.toString().includes("&scope=profile.read+accounts.read+profile.write&")).toBe(
      true,
    );
    const mismatch = new URLSearchParams({ ...authorization, redirect_uri: options.otherRedirect });
    for (const res of [
      await fetch(`${authorize}?${mismatch}`),
      await decide("allow", options.otherRedirect),
    ]) {
      expect(res.status).toBe(400);
      expect(z.object({ error: z.string() }).parse(await res.json()).error).toBe("invalid_request");
    }
  }
  const denied = await callback(await decide("deny"));
  expect(denied.get("error")).toBe("access_denied");
  expect([...denied.keys()].sort()).toEqual(["error", "iss", "state"]);

  const approved = await callback(await decide("allow"));
  expect([...approved.keys()].sort()).toEqual(["code", "iss", "state"]);
  const code = approved.get("code") ?? "";
  expect(code.length > 0).toBe(true);

  const tokenRes = await fetch(authServer.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...origin },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: options.redirectUri,
      client_id: registered.client_id,
      code_verifier: verifier,
    }).toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokens = TOKEN_RESPONSE.parse(await tokenRes.json());
  expect(tokens.access_token.startsWith("sumdoor_at_")).toBe(true);
  const revocationEndpoint = authServer.revocation_endpoint ?? `${authServerBase}/oauth/revoke`;
  createdTokens.push(
    { revocationEndpoint, token: tokens.access_token, clientId: registered.client_id },
    { revocationEndpoint, token: tokens.refresh_token, clientId: registered.client_id },
  );
  expect(tokens.scope).toBe(expandScopes(options.grant).join(" "));
  return tokens.access_token;
}

async function initializeAndList(client: string, token: string, grant: Grant, origin?: string) {
  const headers = {
    ...JSON_HEADERS,
    ...(origin ? { origin } : {}),
    authorization: `Bearer ${token}`,
  };
  const init = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: client, version: "1.0.0" },
      },
    }),
  });
  expect(init.status).toBe(200);
  expect(init.headers.has("mcp-session-id")).toBe(false);
  const { protocolVersion } = INITIALIZED.parse(await parseJsonOrSse(init)).result;
  const list = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { ...headers, "mcp-protocol-version": protocolVersion },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  await checkTools(list, grant);
  console.log(client, protocolVersion);
}

describe("[control:B05-MCP-CONTRACT] connector handshakes (ADR 0011 D6)", () => {
  test("Claude Code profile completes 401 -> discovery -> DCR -> PKCE -> 2026-07-28 server/discover, tools/list, and tools/call", async () => {
    const accessToken = await runOAuthDcrPkceHandshake({
      clientName: "Claude Code",
      redirectUri: "http://127.0.0.1:49152/callback",
      scope: "profile.read",
      grant: ["profile.read"],
    });

    const discoverRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "server/discover",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: { _meta: MODERN_META },
      }),
    });
    expect(discoverRes.status).toBe(200);
    const discover = DISCOVERED.parse(await parseJsonOrSse(discoverRes));
    const revision = MODERN_META["io.modelcontextprotocol/protocolVersion"];
    expect(discover.result.supportedVersions).toContain(revision);

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: { _meta: MODERN_META },
      }),
    });
    await checkTools(listRes, ["profile.read"]);
    console.log("Claude Code", revision);

    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "profile_get",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "profile_get", arguments: {}, _meta: MODERN_META },
      }),
    });
    expect(callRes.status).toBe(200);
    const called = JSONRPC_TOOL_CALL.parse(await parseJsonOrSse(callRes));
    const profileJson: unknown = JSON.parse(called.result.content[0]?.text ?? "{}");
    assertProfileMatchesMode(profileJson);

    const hiddenRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "profile_update",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "profile_update",
          arguments: { fullName: "Blocked" },
          _meta: MODERN_META,
        },
      }),
    });
    expect(hiddenRes.status).toBe(403);
    expect(await hiddenRes.json()).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope: "profile.write",
    });
  });

  const platform = "https://chatgpt.com/connector_platform_oauth_redirect";
  const callback = "https://chatgpt.com/connector/oauth/sumdoor";
  const chatgpt = {
    clientName: "ChatGPT",
    origin: "https://chatgpt.com",
    scope: "profile.read accounts.read profile.write",
  };
  for (const profile of [
    {
      ...chatgpt,
      redirectUri: platform,
      otherRedirect: callback,
      grant: ["profile.read", "accounts.read"],
    },
    {
      ...chatgpt,
      redirectUri: callback,
      otherRedirect: callback + "-other",
      grant: ["profile.read"],
    },
  ] satisfies ConnectorProfile[]) {
    test(`ChatGPT ${new URL(profile.redirectUri).pathname} [control:S8-CHATGPT]`, async () => {
      const token = await runOAuthDcrPkceHandshake(profile);
      await initializeAndList(profile.clientName, token, profile.grant, profile.origin);
    });
  }

  test("Claude.ai connector", async () => {
    const profile = {
      clientName: "Claude.ai Connector",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      scope: "read",
      grant: ["read"],
      origin: "https://claude.ai",
    } satisfies ConnectorProfile;
    const token = await runOAuthDcrPkceHandshake(profile);
    await initializeAndList("claude.ai", token, profile.grant, profile.origin);
  });

  test("CLI loopback profile runs sumdoor auth login end-to-end against live API and reads profile.get --json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sumdoor-contract-cli-"));
    tempDirs.push(dir);
    const configPath = join(dir, "config.json");
    const authServer = await discoverAuthorizationServer(baseUrl);
    const authServerBase = authServer.issuer.replace(/\/+$/, "");

    const login = await runLoopbackLogin({
      apiUrl: baseUrl,
      configPath,
      profileName: "contract",
      scope: "profile.read",
      openBrowser: async (authorizeUrl) => {
        const parsed = new URL(authorizeUrl);
        const registeredClientId = parsed.searchParams.get("client_id");
        if (registeredClientId !== null) createdClientIds.push(registeredClientId);
        const decideRes = await fetch(`${authServerBase}/oauth/authorize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${ownerJwt}`,
          },
          body: JSON.stringify({
            decision: "allow",
            client_id: registeredClientId,
            redirect_uri: parsed.searchParams.get("redirect_uri"),
            response_type: parsed.searchParams.get("response_type"),
            scope: parsed.searchParams.get("scope"),
            granted_scopes: ["profile.read"],
            state: parsed.searchParams.get("state"),
            code_challenge: parsed.searchParams.get("code_challenge"),
            code_challenge_method: parsed.searchParams.get("code_challenge_method"),
            resource: parsed.searchParams.get("resource"),
          }),
        });
        expect(decideRes.status).toBe(200);
        const { redirectUrl } = AUTHORIZE_DECISION.parse(await decideRes.json());
        const callbackRes = await fetch(redirectUrl);
        expect(callbackRes.status).toBe(200);
      },
    });
    const storedProfile = readCliConfig(configPath).profiles.contract;
    if (storedProfile?.authKind !== "oauth") throw new Error("Expected loopback grant");
    const revocationEndpoint = `${authServerBase}/oauth/revoke`;
    createdTokens.push(
      { revocationEndpoint, token: storedProfile.accessToken, clientId: login.clientId },
      { revocationEndpoint, token: storedProfile.refreshToken, clientId: login.clientId },
    );
    await initializeAndList("CLI loopback", storedProfile.accessToken, ["profile.read"]);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);

    const out: string[] = [];
    const exitCode = await runCli(["node", "sumdoor", "profile", "get", "--json"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      stdout: (text) => out.push(text),
    });
    expect(exitCode).toBe(EXIT_CODES.OK);
    assertProfileMatchesMode(JSON.parse(out.join("")));
  });
});
