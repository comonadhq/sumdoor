"use client";

import posthog from "posthog-js";
import { useEffect } from "react";
import {
  OPT_OUT_EVENT,
  readWebsiteOptOut,
  websitePostHogConfig,
  writeWebsiteOptOut,
} from "./posthog-config";

let initialized = false;
let optedOutInMemory = false;

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function isWebsiteAnalyticsOptedOut(): boolean {
  return optedOutInMemory || readWebsiteOptOut(browserStorage());
}

export function setWebsiteAnalyticsOptOut(optedOut: boolean): void {
  optedOutInMemory = optedOut;
  writeWebsiteOptOut(browserStorage(), optedOut);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPT_OUT_EVENT, { detail: optedOut }));
  }
}

function maybeInitPostHog(): void {
  if (initialized || isWebsiteAnalyticsOptedOut()) return;
  const config = websitePostHogConfig(
    {
      NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
      NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    },
    isWebsiteAnalyticsOptedOut,
  );
  if (config === undefined) return;
  posthog.init(config.key, config.options);
  initialized = true;
}

export function WebsitePostHogProvider() {
  useEffect(() => {
    optedOutInMemory = readWebsiteOptOut(browserStorage());
    maybeInitPostHog();

    const onChange = () => {
      optedOutInMemory = readWebsiteOptOut(browserStorage());
      maybeInitPostHog();
    };
    window.addEventListener(OPT_OUT_EVENT, onChange);
    return () => window.removeEventListener(OPT_OUT_EVENT, onChange);
  }, []);

  return null;
}
