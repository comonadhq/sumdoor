"use client";

import posthog from "posthog-js";
import { useEffect } from "react";

import {
  createWebsiteOptOutStore,
  OPT_OUT_STORAGE_KEY,
  websitePostHogConfig,
} from "./posthog-config";

let initialized = false;

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const websiteOptOutStore = createWebsiteOptOutStore(browserStorage);

export function isWebsiteAnalyticsOptedOut(): boolean {
  return websiteOptOutStore.isOptedOut();
}

export function setWebsiteAnalyticsOptOut(optedOut: boolean): void {
  websiteOptOutStore.setOptOut(optedOut);
}

function maybeInitPostHog(): void {
  if (initialized || websiteOptOutStore.isOptedOut()) return;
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
    maybeInitPostHog();

    const unsubscribe = websiteOptOutStore.subscribe((optedOut) => {
      if (!optedOut) maybeInitPostHog();
    });
    const onStorage = (event: StorageEvent) => {
      const local = browserStorage();
      if (local === null || event.storageArea !== local) return;
      if (event.key === null || event.key === OPT_OUT_STORAGE_KEY) {
        if (!websiteOptOutStore.syncFromStorage(event.key)) maybeInitPostHog();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return null;
}
