import { describe, expect, test } from "bun:test";

import { config as vercelConfig } from "../../../vercel";
import {
  dashboardPostHogConfig,
  resolvePostHogHost,
  shouldInitDashboardPostHog,
} from "./posthog-config";

describe("dashboardPostHogConfig [control:V-dashboard-analytics]", () => {
  test("returns undefined when NEXT_PUBLIC_POSTHOG_KEY is unset or blank", () => {
    expect(dashboardPostHogConfig({})).toBeUndefined();
    expect(dashboardPostHogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "   " })).toBeUndefined();
  });

  test("refuses to initialize before analytics consent is granted", () => {
    expect(
      shouldInitDashboardPostHog(false, { NEXT_PUBLIC_POSTHOG_KEY: "phc_test_dashboard" }),
    ).toBeUndefined();
    expect(
      shouldInitDashboardPostHog(true, { NEXT_PUBLIC_POSTHOG_KEY: "phc_test_dashboard" })?.key,
    ).toBe("phc_test_dashboard");
  });

  test("defaults to opted-out, memory-only persistence with remote flags and autocapture off via /relay", () => {
    const init = dashboardPostHogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test_dashboard" });
    expect(init).toEqual({
      key: "phc_test_dashboard",
      options: {
        api_host: "/relay",
        ui_host: "https://eu.posthog.com",
        opt_out_capturing_by_default: true,
        opt_out_persistence_by_default: true,
        persistence: "memory",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_performance: false,
        capture_dead_clicks: false,
        capture_exceptions: false,
        disable_session_recording: true,
        enable_heatmaps: false,
        disable_surveys: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        person_profiles: "identified_only",
      },
    });
  });

  test("validates NEXT_PUBLIC_POSTHOG_HOST, preserving URL paths and rejecting unsafe relative paths", () => {
    expect(resolvePostHogHost("/relay")).toBe("/relay");
    expect(resolvePostHogHost("/relay/")).toBe("/relay");
    expect(resolvePostHogHost("https://eu.i.posthog.com/")).toBe("https://eu.i.posthog.com");
    expect(resolvePostHogHost("https://app.sumdoor.com/relay/")).toBe(
      "https://app.sumdoor.com/relay",
    );
    expect(resolvePostHogHost("https://app.sumdoor.com/relay?x=1#y")).toBe(
      "https://app.sumdoor.com/relay",
    );
    expect(resolvePostHogHost("//evil.example")).toBe("/relay");
    expect(resolvePostHogHost("/\\evil.example")).toBe("/relay");
    expect(resolvePostHogHost("/relay?x=1")).toBe("/relay");
    expect(resolvePostHogHost("/relay/../other")).toBe("/relay");
    expect(resolvePostHogHost("javascript:alert(1)")).toBe("/relay");
    expect(resolvePostHogHost("not-a-url")).toBe("/relay");
  });

  test("dashboard vercel.ts pins Fluid Compute in lhr1", () => {
    expect(vercelConfig).toEqual({ fluid: true, regions: ["lhr1"] });
  });
});
