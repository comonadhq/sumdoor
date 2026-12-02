import { describe, expect, test } from "bun:test";

import type { CaptureResult } from "posthog-js";

import { config as vercelConfig } from "../../../vercel";
import {
  createWebsiteOptOutStore,
  OPT_OUT_STORAGE_KEY,
  readWebsiteOptOut,
  resolveWebsitePostHogHost,
  safeAppUrl,
  type StorageLike,
  websitePostHogConfig,
  writeWebsiteOptOut,
} from "./posthog-config";

function memoryStorage(): StorageLike & { readonly keys: () => string[] } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
}

describe("websitePostHogConfig [control:V-website-cookieless]", () => {
  test("returns undefined when NEXT_PUBLIC_POSTHOG_KEY is unset or blank", () => {
    expect(websitePostHogConfig({}, () => false)).toBeUndefined();
    expect(websitePostHogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "  " }, () => false)).toBeUndefined();
  });

  test("configures always-cookieless, personless, memory-only capture via /relay", () => {
    let optedOut = false;
    const init = websitePostHogConfig(
      { NEXT_PUBLIC_POSTHOG_KEY: "phc_test_website" },
      () => optedOut,
    );
    expect(init?.key).toBe("phc_test_website");
    expect(init?.options).toMatchObject({
      api_host: "/relay",
      ui_host: "https://eu.posthog.com",
      cookieless_mode: "always",
      person_profiles: "never",
      persistence: "memory",
      autocapture: false,
      capture_performance: false,
      capture_dead_clicks: false,
      capture_exceptions: false,
      disable_session_recording: true,
      enable_heatmaps: false,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
    });

    const beforeSend = init?.options.before_send;
    expect(typeof beforeSend).toBe("function");
    if (typeof beforeSend !== "function") throw new Error("expected before_send function");

    const sample: CaptureResult = {
      uuid: "00000000-0000-4000-8000-000000000001",
      event: "$pageview",
      properties: {},
    };
    expect(beforeSend(sample)).toBe(sample);
    optedOut = true;
    expect(beforeSend(sample)).toBeNull();
  });

  test("reading opt-out on a fresh browser writes no storage keys; opting out writes and clears cleanly", () => {
    const storage = memoryStorage();
    expect(readWebsiteOptOut(storage)).toBe(false);
    expect(storage.keys()).toEqual([]);

    writeWebsiteOptOut(storage, true);
    expect(readWebsiteOptOut(storage)).toBe(true);
    expect(storage.keys()).toEqual([OPT_OUT_STORAGE_KEY]);

    writeWebsiteOptOut(storage, false);
    expect(readWebsiteOptOut(storage)).toBe(false);
    expect(storage.keys()).toEqual([]);
  });

  test("preserves in-memory opt-out when localStorage throws and syncs cross-tab storage updates", () => {
    const blocked: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const blockedStore = createWebsiteOptOutStore(() => blocked);
    const seenBlocked: boolean[] = [];
    blockedStore.subscribe((value) => seenBlocked.push(value));
    const init = websitePostHogConfig(
      { NEXT_PUBLIC_POSTHOG_KEY: "phc_test_website" },
      blockedStore.isOptedOut,
    );
    const beforeSend = init?.options.before_send;
    if (typeof beforeSend !== "function") throw new Error("expected before_send function");
    const sample: CaptureResult = {
      uuid: "00000000-0000-4000-8000-000000000002",
      event: "$pageview",
      properties: {},
    };

    expect(blockedStore.isOptedOut()).toBe(false);
    blockedStore.setOptOut(true);
    expect(blockedStore.isOptedOut()).toBe(true);
    expect(blockedStore.syncFromStorage(null)).toBe(true);
    expect(blockedStore.isOptedOut()).toBe(true);
    expect(seenBlocked).toEqual([true]);
    expect(beforeSend(sample)).toBeNull();

    const quotaStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    const quotaStore = createWebsiteOptOutStore(() => quotaStorage);
    quotaStore.setOptOut(true);
    expect(quotaStore.syncFromStorage(null)).toBe(true);
    expect(quotaStore.isOptedOut()).toBe(true);
    expect(quotaStore.syncFromStorage(OPT_OUT_STORAGE_KEY)).toBe(false);
    expect(quotaStore.syncFromStorage(null)).toBe(false);
    expect(quotaStore.isOptedOut()).toBe(false);

    const shared = memoryStorage();
    const tabStore = createWebsiteOptOutStore(() => shared);
    const seenTab: boolean[] = [];
    tabStore.subscribe((value) => seenTab.push(value));
    expect(tabStore.isOptedOut()).toBe(false);
    shared.setItem(OPT_OUT_STORAGE_KEY, "1");
    expect(tabStore.syncFromStorage(OPT_OUT_STORAGE_KEY)).toBe(true);
    expect(tabStore.isOptedOut()).toBe(true);
    expect(seenTab).toEqual([true]);
  });

  test("validates host and app URLs and pins Fluid Compute in lhr1", () => {
    expect(resolveWebsitePostHogHost("/relay/")).toBe("/relay");
    expect(resolveWebsitePostHogHost("//evil.example")).toBe("/relay");
    expect(resolveWebsitePostHogHost("/\\evil.example")).toBe("/relay");
    expect(resolveWebsitePostHogHost("/relay?x=1")).toBe("/relay");
    expect(resolveWebsitePostHogHost("https://eu.i.posthog.com/")).toBe("https://eu.i.posthog.com");
    expect(resolveWebsitePostHogHost("https://sumdoor.com/relay/")).toBe(
      "https://sumdoor.com/relay",
    );
    expect(safeAppUrl(undefined)).toBe("https://app.sumdoor.com");
    expect(safeAppUrl("https://app.sumdoor.com/login")).toBe("https://app.sumdoor.com");
    expect(safeAppUrl("javascript:alert(1)")).toBe("https://app.sumdoor.com");
    expect(vercelConfig).toEqual({ fluid: true, regions: ["lhr1"] });
  });
});
