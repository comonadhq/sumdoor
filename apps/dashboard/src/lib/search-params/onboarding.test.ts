import { describe, expect, test } from "bun:test";

import { sanitizeOnboardingNext } from "./onboarding";

describe("onboarding next parameter sanitization [control:onboarding-next]", () => {
  test("accepts same-origin single-slash paths with query strings", () => {
    expect(sanitizeOnboardingNext("/transactions")).toBe("/transactions");
    expect(sanitizeOnboardingNext("/oauth/authorize?client_id=abc&state=123")).toBe(
      "/oauth/authorize?client_id=abc&state=123",
    );
    expect(sanitizeOnboardingNext("/")).toBe("/");
  });

  test("drops protocol-relative, cross-origin, backslash, control-char, and self-loop paths", () => {
    expect(sanitizeOnboardingNext("//evil.example")).toBeNull();
    expect(sanitizeOnboardingNext("https://evil.example/transactions")).toBeNull();
    expect(sanitizeOnboardingNext("/\\evil.example")).toBeNull();
    expect(sanitizeOnboardingNext("javascript:alert(1)")).toBeNull();
    expect(sanitizeOnboardingNext("/transactions\r\nSet-Cookie: a=1")).toBeNull();
    expect(sanitizeOnboardingNext("/onboarding?step=base_currency")).toBeNull();
    expect(sanitizeOnboardingNext("/en-GB/onboarding")).toBeNull();
    expect(sanitizeOnboardingNext("/en-GB/onboarding?step=base_currency")).toBeNull();
    expect(sanitizeOnboardingNext("")).toBeNull();
    expect(sanitizeOnboardingNext(null)).toBeNull();
  });
});
