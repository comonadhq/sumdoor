import { afterAll, describe, expect, test } from "bun:test";

import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import { openDatabase } from "./harness";

const database = openDatabase();

afterAll(() => database.$client.end());

const RFC_8414 = z.strictObject({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  registration_endpoint: z.url(),
  revocation_endpoint: z.url(),
  response_types_supported: z.array(z.string()),
  grant_types_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()),
  scopes_supported: z.array(z.string()),
  authorization_response_iss_parameter_supported: z.literal(true),
});

const RFC_9728 = z.strictObject({
  resource: z.url(),
  authorization_servers: z.array(z.url()),
  bearer_methods_supported: z.array(z.string()),
  scopes_supported: z.array(z.string()),
});

describe(".well-known OAuth metadata (RFC 8414 and RFC 9728)", () => {
  const app = createApp({
    database,
    env: { SUMDOOR_API_URL: "https://api.sumdoor.com", SUMDOOR_APP_URL: "https://app.sumdoor.com" },
    router: appRouter,
  });

  test("GET /.well-known/oauth-authorization-server matches RFC 8414 without CIMD or admin scopes", async () => {
    const res = await app.request("/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    const doc = RFC_8414.parse(await res.json());
    expect(doc.issuer).toBe("https://api.sumdoor.com");
    expect(doc.authorization_endpoint).toBe("https://app.sumdoor.com/oauth/authorize");
    expect(doc.token_endpoint).toBe("https://api.sumdoor.com/oauth/token");
    expect(doc.registration_endpoint).toBe("https://api.sumdoor.com/oauth/register");
    expect(doc.revocation_endpoint).toBe("https://api.sumdoor.com/oauth/revoke");
    expect(doc.response_types_supported).toEqual(["code"]);
    expect(doc.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(doc.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.scopes_supported).not.toContain("merchants.admin");
    expect(doc.scopes_supported).not.toContain("markets.admin");
    expect(doc.scopes_supported).not.toContain("profile.delete");
    expect(doc.scopes_supported).toContain("read");
    expect(doc.scopes_supported).toContain("profile.read");
  });

  test("GET /.well-known/oauth-protected-resource matches RFC 9728", async () => {
    const res = await app.request("/.well-known/oauth-protected-resource");
    expect(res.status).toBe(200);
    const doc = RFC_9728.parse(await res.json());
    expect(doc.resource).toBe("https://api.sumdoor.com");
    expect(doc.authorization_servers).toEqual(["https://api.sumdoor.com"]);
    expect(doc.bearer_methods_supported).toEqual(["header"]);
    expect(doc.scopes_supported).not.toContain("merchants.admin");
  });
});

describe("401 WWW-Authenticate challenge on /mcp and /v1", () => {
  const app = createApp({
    database,
    env: { SUMDOOR_API_URL: "https://api.sumdoor.com" },
    router: appRouter,
  });

  test("/mcp without auth answers 401 with byte-exact WWW-Authenticate resource_metadata header [control:OA-challenge]", async () => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "x-request-id": "req-mcp-401" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://api.sumdoor.com/.well-known/oauth-protected-resource", scope="read"',
    );
    expect(await res.json()).toEqual({
      error: "Authentication required",
      code: "UNAUTHORIZED",
      requestId: "req-mcp-401",
    });
  });

  test("/v1/profile without auth answers 401 with WWW-Authenticate naming profile.read", async () => {
    const res = await app.request("/v1/profile", {
      headers: { "x-request-id": "req-v1-401" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://api.sumdoor.com/.well-known/oauth-protected-resource", scope="profile.read"',
    );
  });

  test("/v1/profile with an invalid bearer answers 401 with WWW-Authenticate resource_metadata", async () => {
    const res = await app.request("/v1/profile", {
      headers: { authorization: "Bearer sumdoor_at_invalid00000000000000000000" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://api.sumdoor.com/.well-known/oauth-protected-resource", scope="read"',
    );
  });
});
