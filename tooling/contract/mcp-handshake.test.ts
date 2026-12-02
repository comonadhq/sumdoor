import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "@sumdoor/api/app";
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
import { sql } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";

// Source: ADR 0011 D6, B05/S5 contract, B05 Open question 2 (Claude Code + Claude.ai + CLI loopback).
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
    if (dataLine === undefined) throw new Error(`Missing SSE data frame: ${text}`);
    return JSON.parse(dataLine.slice("data:".length).trim());
  }
  return JSON.parse(text);
}

function parseResourceMetadataUrl(wwwAuthenticate: string): string {
  const match = /resource_metadata="([^"]+)"/.exec(wwwAuthenticate);
  if (match?.[1] === undefined) {
    throw new Error(`Missing resource_metadata in WWW-Authenticate: ${wwwAuthenticate}`);
  }
  return match[1];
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
    expect(parsed).toMatchObject({ id: OWNER_ID, space: { baseCurrency: "GBP" } });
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
        if (!revokeRes.ok) {
          console.warn(
            `Contract test token revocation for ${entry.clientId} returned HTTP ${revokeRes.status}`,
          );
        }
      } catch (err) {
        console.warn(`Failed to revoke contract test token for ${entry.clientId}:`, err);
      }
    }
  }
  await apiServer?.stop(true);
  await jwksServer?.stop(true);
});

async function runOAuthDcrPkceHandshake(options: {
  readonly clientName: string;
  readonly redirectUri: string;
  readonly scope: string;
  readonly origin?: string;
}): Promise<{
  readonly clientId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly authServer: z.output<typeof AUTH_SERVER>;
}> {
  const challengeRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  expect(challengeRes.status).toBe(401);
  const wwwAuth = challengeRes.headers.get("www-authenticate") ?? "";
  const protectedResourceUrl = parseResourceMetadataUrl(wwwAuth);

  const prRes = await fetch(protectedResourceUrl);
  expect(prRes.status).toBe(200);
  const protectedResource = PROTECTED_RESOURCE.parse(await prRes.json());
  const authServerBase = protectedResource.authorization_servers[0] ?? baseUrl;

  const asRes = await fetch(`${authServerBase}/.well-known/oauth-authorization-server`);
  expect(asRes.status).toBe(200);
  const asRaw: unknown = await asRes.json();
  expect(
    typeof asRaw === "object" && asRaw !== null && "client_id_metadata_document_supported" in asRaw,
  ).toBe(false);
  const authServer = AUTH_SERVER.parse(asRaw);
  expect(authServer.code_challenge_methods_supported).toContain("S256");

  const dcrRes = await fetch(authServer.registration_endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
    },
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

  const verifier = generateCodeVerifier();
  const challenge = deriveCodeChallenge(verifier);
  const state = generateState();

  const previewUrl = new URL(`${authServerBase}/oauth/authorize`);
  previewUrl.searchParams.set("client_id", registered.client_id);
  previewUrl.searchParams.set("redirect_uri", options.redirectUri);
  previewUrl.searchParams.set("response_type", "code");
  previewUrl.searchParams.set("scope", options.scope);
  previewUrl.searchParams.set("state", state);
  previewUrl.searchParams.set("code_challenge", challenge);
  previewUrl.searchParams.set("code_challenge_method", "S256");
  previewUrl.searchParams.set("resource", baseUrl);

  const previewRes = await fetch(previewUrl.toString());
  expect(previewRes.status).toBe(200);

  const decideRes = await fetch(`${authServerBase}/oauth/authorize`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${ownerJwt}`,
    },
    body: JSON.stringify({
      decision: "allow",
      client_id: registered.client_id,
      redirect_uri: options.redirectUri,
      response_type: "code",
      scope: options.scope,
      granted_scopes: [options.scope],
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: baseUrl,
    }),
  });
  expect(decideRes.status).toBe(200);
  const { redirectUrl } = AUTHORIZE_DECISION.parse(await decideRes.json());
  const parsedRedirect = new URL(redirectUrl);
  expect(parsedRedirect.searchParams.get("state")).toBe(state);
  expect(parsedRedirect.searchParams.get("iss")).toBe(authServer.issuer);
  const code = parsedRedirect.searchParams.get("code") ?? "";
  expect(code).not.toBe("");

  const tokenRes = await fetch(authServer.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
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
  return {
    clientId: registered.client_id,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    authServer,
  };
}

describe("[control:B05-MCP-CONTRACT] connector handshakes (Claude Code, Claude.ai, CLI loopback) (ADR 0011 D6)", () => {
  test("Claude Code profile completes 401 -> discovery -> DCR -> PKCE -> 2026-07-28 server/discover, tools/list, and tools/call", async () => {
    const { accessToken } = await runOAuthDcrPkceHandshake({
      clientName: "Claude Code",
      redirectUri: "http://127.0.0.1:49152/callback",
      scope: "profile.read",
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
    expect(listRes.status).toBe(200);
    const listed = JSONRPC_TOOLS_LIST.parse(await parseJsonOrSse(listRes));
    const toolNames = listed.result.tools.map((tool) => tool.name);
    expect(toolNames).toEqual(expect.arrayContaining(["profile_get", "profile_options"]));
    expect(toolNames).not.toContain("profile_update");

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

  test("Claude.ai connector profile completes 401 -> discovery -> DCR -> PKCE -> 2025-11-25 initialize and tools/list", async () => {
    const { accessToken } = await runOAuthDcrPkceHandshake({
      clientName: "Claude.ai Connector",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      scope: "read",
      origin: "https://claude.ai",
    });

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        origin: "https://claude.ai",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "claude.ai", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("mcp-session-id")).toBeNull();

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        origin: "https://claude.ai",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });
    expect(listRes.status).toBe(200);
    const listed = JSONRPC_TOOLS_LIST.parse(await parseJsonOrSse(listRes));
    const toolNames = listed.result.tools.map((tool) => tool.name);
    expect(toolNames).toEqual(expect.arrayContaining(["profile_get", "profile_options"]));
    expect(toolNames).not.toContain("profile_update");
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
    if (storedProfile?.authKind === "oauth") {
      const revocationEndpoint = `${authServerBase}/oauth/revoke`;
      createdTokens.push(
        { revocationEndpoint, token: storedProfile.accessToken, clientId: login.clientId },
        { revocationEndpoint, token: storedProfile.refreshToken, clientId: login.clientId },
      );
    }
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
