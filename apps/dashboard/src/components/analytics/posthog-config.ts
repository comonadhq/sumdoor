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
      persistence: "memory",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      enable_heatmaps: false,
      person_profiles: "identified_only",
    },
  };
}
