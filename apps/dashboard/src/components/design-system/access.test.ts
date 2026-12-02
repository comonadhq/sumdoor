import { describe, expect, test } from "bun:test";

import { canAccessDesignSystem } from "./access";

describe("canAccessDesignSystem [control:gallery-access]", () => {
  test("allows access when VERCEL_ENV is unset, development, or preview", () => {
    expect(canAccessDesignSystem({ vercelEnv: undefined, isPlatformAdmin: false })).toBe(true);
    expect(canAccessDesignSystem({ vercelEnv: "development", isPlatformAdmin: false })).toBe(true);
    expect(canAccessDesignSystem({ vercelEnv: "preview", isPlatformAdmin: false })).toBe(true);
  });

  test("refuses non-admins in Vercel production and allows Platform Admins", () => {
    expect(canAccessDesignSystem({ vercelEnv: "production", isPlatformAdmin: false })).toBe(false);
    expect(canAccessDesignSystem({ vercelEnv: "production", isPlatformAdmin: true })).toBe(true);
  });
});
