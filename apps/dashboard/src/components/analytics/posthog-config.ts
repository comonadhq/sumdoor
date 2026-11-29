import type { PostHogConfig } from "posthog-js";

const DEFAULT_RELAY_HOST = "/relay";
const EU_UI_HOST = "https://eu.posthog.com";

export type PostHogEnv = {
  readonly NEXT_PUBLIC_POSTHOG_KEY?: string | undefined;
  readonly NEXT_PUBLIC_POSTHOG_HOST?: string | undefined;
};

export type DashboardPostHogInit = {
  readonly key: string;
  readonly options: Partial<PostHogConfig>;
};

export function resolvePostHogHost(raw: string | undefined): string {
  const value = raw?.trim() ?? "";
  if (value === "") return DEFAULT_RELAY_HOST;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch {
    return DEFAULT_RELAY_HOST;
  }
  return DEFAULT_RELAY_HOST;
}

export function dashboardPostHogConfig(env: PostHogEnv): DashboardPostHogInit | undefined {
  const key = env.NEXT_PUBLIC_POSTHOG_KEY?.trim() ?? "";
  if (key === "") return undefined;

  return {
    key,
    options: {
      api_host: resolvePostHogHost(env.NEXT_PUBLIC_POSTHOG_HOST),
      ui_host: EU_UI_HOST,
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
  };
}

export function shouldInitDashboardPostHog(
  consentGranted: boolean,
  env: PostHogEnv,
): DashboardPostHogInit | undefined {
  if (!consentGranted) return undefined;
  return dashboardPostHogConfig(env);
}
