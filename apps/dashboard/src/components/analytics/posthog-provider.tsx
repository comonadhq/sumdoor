"use client";

import posthog from "posthog-js";
import { useEffect } from "react";
import { dashboardPostHogConfig } from "./posthog-config";

let initialized = false;

export function DashboardPostHogProvider() {
  useEffect(() => {
    if (initialized) return;
    const config = dashboardPostHogConfig({
      NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
      NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    });
    if (config === undefined) return;
    posthog.init(config.key, config.options);
    initialized = true;
  }, []);

  return null;
}
