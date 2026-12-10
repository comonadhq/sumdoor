"use client";

import { useEffect } from "react";

import {
  applyPlausibleOptOut,
  gateFetch,
  PLAUSIBLE_EVENT_PATH,
  type PlausiblePageview,
} from "./plausible-config";
import { isWebsiteAnalyticsOptedOut, websiteOptOutStore } from "./posthog-provider";

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function pageviewCaller(): PlausiblePageview | undefined {
  const value: unknown = Object.getOwnPropertyDescriptor(window, "plausible")?.value;
  if (typeof value !== "function") return undefined;
  return (eventName) => {
    value(eventName);
  };
}

export function WebsitePlausibleExclude() {
  useEffect(() => {
    const original = window.fetch;
    const gated = Object.assign(
      gateFetch(
        (input, init) => original(input, init),
        isWebsiteAnalyticsOptedOut,
        PLAUSIBLE_EVENT_PATH,
      ),
      { preconnect: original.preconnect },
    );
    window.fetch = gated;
    const apply = (optedOut: boolean) => {
      applyPlausibleOptOut(browserStorage(), pageviewCaller(), optedOut);
    };
    apply(isWebsiteAnalyticsOptedOut());
    const unsubscribe = websiteOptOutStore.subscribe(apply);
    return () => {
      unsubscribe();
      window.fetch = original;
    };
  }, []);
  return null;
}
