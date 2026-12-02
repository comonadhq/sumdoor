import { describe, expect, test } from "bun:test";

import {
  classifyApiKey,
  expiryIsoFromPreset,
  GRANTABLE_GRANULAR_SCOPES,
  scopesForSelection,
} from "./scope-presets";

describe("developer API key presets and lifecycle [control:developer-presets]", () => {
  test("never offers merchants.admin in grantable granular scopes", () => {
    expect(GRANTABLE_GRANULAR_SCOPES.includes("merchants.admin")).toBe(false);
    expect(GRANTABLE_GRANULAR_SCOPES.includes("profile.read")).toBe(true);
    expect(GRANTABLE_GRANULAR_SCOPES.includes("profile.write")).toBe(true);
  });

  test("maps read, all, and custom selections deterministically", () => {
    expect(scopesForSelection("read", new Set())).toEqual(["read"]);
    expect(scopesForSelection("all", new Set())).toEqual(["all"]);
    expect(scopesForSelection("custom", new Set(["profile.write", "profile.read"]))).toEqual([
      "profile.read",
      "profile.write",
    ]);
  });

  test("computes expiry timestamps and classifies key lifecycle states", () => {
    const base = Date.parse("2026-11-25T00:00:00.000Z");
    expect(expiryIsoFromPreset("never", base)).toBeNull();
    expect(expiryIsoFromPreset("30d", base)).toBe("2026-12-25T00:00:00.000Z");
    expect(expiryIsoFromPreset("90d", base)).toBe("2027-02-23T00:00:00.000Z");
    expect(expiryIsoFromPreset("365d", base)).toBe("2027-11-25T00:00:00.000Z");

    expect(classifyApiKey({ revokedAt: "2026-11-20T00:00:00.000Z", expiresAt: null }, base)).toBe(
      "revoked",
    );
    expect(classifyApiKey({ revokedAt: null, expiresAt: "2026-11-24T23:59:59.000Z" }, base)).toBe(
      "expired",
    );
    expect(classifyApiKey({ revokedAt: null, expiresAt: "2026-12-01T00:00:00.000Z" }, base)).toBe(
      "active",
    );
    expect(classifyApiKey({ revokedAt: null, expiresAt: null }, base)).toBe("active");
  });
});
