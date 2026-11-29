import { describe, expect, test } from "bun:test";
import { config as vercelConfig } from "../../../vercel";
import { dashboardPostHogConfig, resolvePostHogHost } from "./posthog-config";

describe("dashboardPostHogConfig [control:V-dashboard-analytics]", () => {
  test("returns undefined when NEXT_PUBLIC_POSTHOG_KEY is unset or blank", () => {
    expect(dashboardPostHogConfig({})).toBeUndefined();
    expect(dashboardPostHogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "   " })).toBeUndefined();
  });

  test("defaults to opted-out, memory-only persistence and no autocapture via /relay", () => {
    const init = dashboardPostHogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test_dashboard" });
    expect(init).toEqual({
      key: "phc_test_dashboard",
      options: {
        api_host: "/relay",
        ui_host: "https://eu.posthog.com",
        opt_out_capturing_by_default: true,
        persistence: "memory",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        disable_session_recording: true,
        enable_heatmaps: false,
        person_profiles: "identified_only",
      },
    });
  });

  test("validates NEXT_PUBLIC_POSTHOG_HOST and rejects protocol-relative or non-http values", () => {
    expect(resolvePostHogHost("/relay")).toBe("/relay");
    expect(resolvePostHogHost("https://eu.i.posthog.com/")).toBe("https://eu.i.posthog.com");
    expect(resolvePostHogHost("//evil.example")).toBe("/relay");
    expect(resolvePostHogHost("javascript:alert(1)")).toBe("/relay");
    expect(resolvePostHogHost("not-a-url")).toBe("/relay");
  });

  test("dashboard vercel.ts pins Fluid Compute in lhr1", () => {
    expect(vercelConfig).toEqual({ fluid: true, regions: ["lhr1"] });
  });
});
