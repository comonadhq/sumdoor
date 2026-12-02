import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import { asServiceRole, openDatabase } from "./harness";

const database = openDatabase();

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

beforeAll(async () => {
  await asServiceRole(database, sql`delete from private.oauth_clients where name like 'DCR Test%'`);
});

afterAll(async () => {
  for (const clientId of createdClients) {
    await asServiceRole(
      database,
      sql`delete from private.oauth_clients where client_id = ${clientId}`,
    );
  }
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

  test("refuses a non-allowlisted redirect URI with 400 and writes nothing", async () => {
    const res = await app.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "DCR Test Evil",
        redirect_uris: ["https://evil.example/callback"],
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_redirect_uri" });
    const rows = await asServiceRole(
      database,
      sql`select client_id from private.oauth_clients where name = 'DCR Test Evil'`,
    );
    expect(rows).toHaveLength(0);
  });

  test.each([
    [
      "confidential auth method",
      {
        client_name: "DCR Test Secret",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "client_secret_basic",
      },
      "invalid_client_metadata",
    ],
    [
      "non-grantable merchants.admin scope",
      {
        client_name: "DCR Test Admin",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        scope: "profile.read merchants.admin",
      },
      "invalid_client_metadata",
    ],
    [
      "non-grantable markets.admin scope",
      {
        client_name: "DCR Test Markets Admin",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        scope: "markets.admin",
      },
      "invalid_client_metadata",
    ],
    [
      "non-grantable profile.delete scope",
      {
        client_name: "DCR Test Delete",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        scope: "profile.delete",
      },
      "invalid_client_metadata",
    ],
    [
      "unnormalized whitespace redirect URI",
      {
        client_name: "DCR Test Whitespace",
        redirect_uris: [" https://claude.ai/api/mcp/auth_callback"],
      },
      "invalid_redirect_uri",
    ],
  ])("refuses %s with 400", async (_label, payload, expectedError) => {
    const res = await app.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expectedError });
  });

  test("rate-limits DCR to 10 requests per minute per Fly-Client-IP with 429 and Retry-After", async () => {
    const limitedApp = createApp({ database, env: {}, router: appRouter });
    const statuses: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const res = await limitedApp.request("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json", "fly-client-ip": "203.0.113.10" },
        body: JSON.stringify({
          client_name: `DCR Test Burst ${i}`,
          redirect_uris: ["http://127.0.0.1:41234/callback"],
        }),
      });
      statuses.push(res.status);
      if (res.status === 201) {
        createdClients.push(REGISTERED.parse(await res.json()).client_id);
      }
    }
    const eleventh = await limitedApp.request("/oauth/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "fly-client-ip": "203.0.113.10",
        "x-request-id": "req-dcr-limit",
      },
      body: JSON.stringify({
        client_name: "DCR Test Burst 11",
        redirect_uris: ["http://127.0.0.1:41234/callback"],
      }),
    });
    const otherIp = await limitedApp.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "fly-client-ip": "203.0.113.11" },
      body: JSON.stringify({
        client_name: "DCR Test Other IP",
        redirect_uris: ["http://127.0.0.1:41235/callback"],
      }),
    });
    if (otherIp.status === 201) {
      createdClients.push(REGISTERED.parse(await otherIp.json()).client_id);
    }

    expect(statuses).toEqual(Array(10).fill(201));
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await eleventh.json()).toEqual({
      error: "Too many requests",
      code: "RATE_LIMITED",
      requestId: "req-dcr-limit",
    });
    expect(otherIp.status).toBe(201);
  });
});
