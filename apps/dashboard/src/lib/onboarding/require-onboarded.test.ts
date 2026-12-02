import { describe, expect, test } from "bun:test";

import { resolveOnboardingRedirect } from "./require-onboarded";

describe("requireOnboarded redirect resolution [control:onboarding-gate]", () => {
  test("returns null when onboardedAt is stamped", () => {
    expect(
      resolveOnboardingRedirect({
        onboardedAt: "2026-11-24T12:00:00.000Z",
        nextPath: "/transactions",
      }),
    ).toBeNull();
  });

  test("redirects un-onboarded users to /onboarding with safe same-origin next", () => {
    expect(resolveOnboardingRedirect({ onboardedAt: null, nextPath: "/" })).toBe("/onboarding");
    expect(resolveOnboardingRedirect({ onboardedAt: null, nextPath: "/transactions" })).toBe(
      "/onboarding?next=%2Ftransactions",
    );
    expect(
      resolveOnboardingRedirect({
        onboardedAt: null,
        nextPath: "/oauth/authorize?client_id=123&state=xyz",
      }),
    ).toBe("/onboarding?next=%2Foauth%2Fauthorize%3Fclient_id%3D123%26state%3Dxyz");
  });

  test("drops unsafe next URLs while still enforcing the onboarding redirect", () => {
    expect(resolveOnboardingRedirect({ onboardedAt: null, nextPath: "//evil.example" })).toBe(
      "/onboarding",
    );
    expect(
      resolveOnboardingRedirect({ onboardedAt: null, nextPath: "https://evil.example/steal" }),
    ).toBe("/onboarding");
  });
});
