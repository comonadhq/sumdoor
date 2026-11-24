import { describe, expect, test } from "bun:test";
import { createApp } from "../app";
import {
  isAllowedOAuthOrigin,
  isAllowedRedirectUri,
  matchesRegisteredRedirect,
} from "../services/access/oauth";
import { appRouter } from "../trpc/routers/_app";
import { openDatabase } from "./harness";

describe("OAuth redirect URI allowlist (ADR 0011 D3)", () => {
  test.each([
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "https://chatgpt.com/connector/oauth/abc123",
    "https://chatgpt.com/connector/oauth/v1/callback",
    "http://127.0.0.1:49152/callback",
    "http://127.0.0.1:8080/callback",
  ])("admits allowlisted redirect %s", (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(true);
  });

  test.each([
    "http://claude.ai/api/mcp/auth_callback",
    "https://claude.ai.evil.example/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback?next=evil",
    "https://claude.ai/api/mcp/auth_callback#frag",
    "https://chatgpt.com/connector/oauth/",
    "https://chatgpt.com/connector/oauth/../other",
    "https://chatgpt.com/connector/oauth/%2e%2e/other",
    "https://127.0.0.1:8080/callback",
    "http://127.0.0.1:8080/other",
    "http://localhost:8080/callback",
    "http://[::1]:8080/callback",
    "javascript:alert(1)",
  ])("refuses non-allowlisted redirect %s", (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(false);
  });

  test("matches loopback redirect URIs port-agnostically per RFC 8252 and other URIs exactly", () => {
    expect(
      matchesRegisteredRedirect(
        ["http://127.0.0.1:41000/callback"],
        "http://127.0.0.1:52000/callback",
      ),
    ).toBe(true);
    expect(
      matchesRegisteredRedirect(
        ["https://claude.ai/api/mcp/auth_callback"],
        "https://chatgpt.com/connector_platform_oauth_redirect",
      ),
    ).toBe(false);
  });
});

describe("OAuth Origin validation", () => {
  const allowed = new Set([
    "https://api.nech.ai",
    "https://app.nech.ai",
    "https://claude.ai",
    "https://chatgpt.com",
  ]);

  test("allows missing Origin, own origins, and connector origins, and refuses foreign origins", () => {
    expect(isAllowedOAuthOrigin(undefined, allowed)).toBe(true);
    expect(isAllowedOAuthOrigin("https://app.nech.ai", allowed)).toBe(true);
    expect(isAllowedOAuthOrigin("https://claude.ai", allowed)).toBe(true);
    expect(isAllowedOAuthOrigin("https://evil.example", allowed)).toBe(false);
  });

  test("POST /oauth/token with a foreign Origin answers 403", async () => {
    const database = openDatabase();
    try {
      const app = createApp({
        database,
        env: { NECH_API_URL: "https://api.nech.ai", NECH_APP_URL: "https://app.nech.ai" },
        router: appRouter,
      });
      const res = await app.request("/oauth/token", {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=authorization_code&code=x",
      });
      expect(res.status).toBe(403);
    } finally {
      await database.$client.end();
    }
  });
});
