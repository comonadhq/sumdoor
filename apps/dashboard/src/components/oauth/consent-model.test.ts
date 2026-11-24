import { describe, expect, test } from "bun:test";
import {
  buildScopeOptions,
  hostOf,
  initialSelectedScopes,
  isValidRedirectTarget,
  parseAuthorizeSearchParams,
} from "./consent-model";

describe("OAuth consent model (B05/S3b)", () => {
  test("pre-selects read and leaves write unchecked when all or mixed scopes are requested [control:OC-scopes]", () => {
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

    const readOnly = buildScopeOptions(["read"]);
    expect(initialSelectedScopes(readOnly)).toEqual(["read"]);
  });

  test("extracts redirect host and admits only allowlisted redirect targets [control:OC-redirect]", () => {
    expect(hostOf("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(hostOf("http://127.0.0.1:41234/callback")).toBe("127.0.0.1:41234");
    expect(hostOf("not a url")).toBeNull();

    expect(isValidRedirectTarget("https://claude.ai/api/mcp/auth_callback?code=x&state=y")).toBe(
      true,
    );
    expect(isValidRedirectTarget("http://127.0.0.1:41234/callback?code=x")).toBe(true);
    expect(isValidRedirectTarget("javascript:alert(1)")).toBe(false);
    expect(isValidRedirectTarget("https://evil.example/callback")).toBe(false);
  });

  test("forwards only known OAuth authorize query parameters", () => {
    const query = parseAuthorizeSearchParams({
      client_id: "nech_client_1",
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      response_type: "code",
      scope: "read",
      state: "st-1",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      ignored: "noise",
    });
    expect(query.get("client_id")).toBe("nech_client_1");
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("ignored")).toBeNull();
  });
});
