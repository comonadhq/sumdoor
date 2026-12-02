"use client";

import posthog from "posthog-js";
import { useEffect } from "react";

import { shouldInitDashboardPostHog } from "./posthog-config";

let initialized = false;

export function DashboardPostHogProvider({
  consentGranted = false,
}: {
  readonly consentGranted?: boolean;
}) {
  useEffect(() => {
    if (initialized) return;
    const config = shouldInitDashboardPostHog(consentGranted, {
      NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
      NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    });
    if (config === undefined) return;
    posthog.init(config.key, config.options);
    initialized = true;
  }, [consentGranted]);

  return null;
}
