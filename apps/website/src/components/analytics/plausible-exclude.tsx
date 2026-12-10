"use client";

import { useEffect } from "react";

import { applyPlausibleOptOut, type PlausiblePageview } from "./plausible-config";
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
    const apply = (optedOut: boolean) => {
      applyPlausibleOptOut(browserStorage(), pageviewCaller(), optedOut);
    };
    apply(isWebsiteAnalyticsOptedOut());
    return websiteOptOutStore.subscribe(apply);
  }, []);
  return null;
}
