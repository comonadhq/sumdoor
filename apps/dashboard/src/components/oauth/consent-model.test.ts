import { describe, expect, test } from "bun:test";

import {
  buildScopeOptions,
  hostOf,
  initialSelectedScopes,
  isValidRedirectTarget,
  isValidRedirectUri,
  matchesSubmittedRedirect,
  parseAuthorizeSearchParams,
} from "./consent-model";

describe("OAuth consent model (B05/S3b)", () => {
  test("pre-selects read and leaves write unchecked when all, mixed, or write-only scopes are requested [control:OC-scopes]", () => {
    const allOptions = buildScopeOptions(["all"]);
    expect(allOptions.map((option) => [option.id, option.defaultSelected])).toEqual([
      ["read", true],
      ["all", false],
    ]);
    expect(initialSelectedScopes(allOptions)).toEqual(["read"]);

    const mixedOptions = buildScopeOptions(["profile.read", "profile.write", "accounts.read"]);
    expect(mixedOptions.map((option) => [option.id, option.defaultSelected])).toEqual([
      ["profile.read", true],
      ["profile.write", false],
      ["accounts.read", true],
    ]);
    expect(initialSelectedScopes(mixedOptions)).toEqual(["profile.read", "accounts.read"]);

    const writeOnly = buildScopeOptions(["profile.write"]);
    expect(initialSelectedScopes(writeOnly)).toEqual([]);

    const readOnly = buildScopeOptions(["read"]);
    expect(initialSelectedScopes(readOnly)).toEqual(["read"]);
  });

  test("extracts redirect host and matches backend redirect URI allowlist strictly [control:OC-redirect]", () => {
    expect(hostOf("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(hostOf("http://127.0.0.1:41234/callback")).toBe("127.0.0.1:41234");
    expect(hostOf("not a url")).toBeNull();

    expect(isValidRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isValidRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(isValidRedirectUri("https://chatgpt.com/connector/oauth/abc123")).toBe(true);
    expect(isValidRedirectUri("http://127.0.0.1:41234/callback")).toBe(true);
    expect(isValidRedirectUri("https://claude.ai/api/mcp/auth_callback?next=evil")).toBe(false);

    expect(isValidRedirectTarget("https://claude.ai/api/mcp/auth_callback?code=x&state=y")).toBe(
      true,
    );
    expect(
      isValidRedirectTarget(
        "https://claude.ai/api/mcp/auth_callback?code=sumdoor_code_1&state=opaque..state&iss=https%3A%2F%2Fapi.sumdoor.com",
      ),
    ).toBe(true);
    expect(
      isValidRedirectTarget("https://claude.ai/api/mcp/auth_callback?code=x&state=a%2eb"),
    ).toBe(true);
    expect(isValidRedirectTarget("http://127.0.0.1:41234/callback?code=x")).toBe(true);

    expect(
      matchesSubmittedRedirect(
        "https://claude.ai/api/mcp/auth_callback?code=x&state=opaque..state",
        "https://claude.ai/api/mcp/auth_callback",
      ),
    ).toBe(true);
    expect(
      matchesSubmittedRedirect(
        "https://chatgpt.com/connector_platform_oauth_redirect?code=x",
        "https://claude.ai/api/mcp/auth_callback",
      ),
    ).toBe(false);
    expect(
      matchesSubmittedRedirect(
        "http://127.0.0.1:41235/callback?code=x",
        "http://127.0.0.1:41234/callback",
      ),
    ).toBe(false);
    for (const rejected of [
      " https://claude.ai/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback\t",
      "https://claude.ai/api/mcp/auth_callback?code=x#frag",
      "https://chatgpt.com/connector/oauth/a/../b",
      "https://chatgpt.com/connector/oauth/%2e%2e/b",
      "https://chatgpt.com/connector/oauth/a\\b",
      "https://user:pass@claude.ai/api/mcp/auth_callback",
      "http://127.0.0.1:0/callback",
      "javascript:alert(1)",
      "https://evil.example/callback",
    ]) {
      expect(isValidRedirectUri(rejected)).toBe(false);
      expect(isValidRedirectTarget(rejected)).toBe(false);
    }
  });

  test("forwards only single-string known OAuth authorize query parameters", () => {
    const query = parseAuthorizeSearchParams({
      client_id: "sumdoor_client_1",
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      response_type: "code",
      scope: "read",
      state: ["dup1", "dup2"],
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      ignored: "noise",
    });
    expect(query.get("client_id")).toBe("sumdoor_client_1");
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("state")).toBeNull();
    expect(query.get("ignored")).toBeNull();
  });
});
