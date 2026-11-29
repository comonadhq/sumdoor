import type { PostHogConfig } from "posthog-js";

export const OPT_OUT_STORAGE_KEY = "nech_web_analytics_opt_out";
const DEFAULT_RELAY_HOST = "/relay";
const DEFAULT_APP_URL = "https://app.nech.ai";
const EU_UI_HOST = "https://eu.posthog.com";
const SAFE_RELATIVE_HOST_PATH = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

export type WebsitePostHogEnv = {
  readonly NEXT_PUBLIC_POSTHOG_KEY?: string | undefined;
  readonly NEXT_PUBLIC_POSTHOG_HOST?: string | undefined;
};

export type WebsitePostHogInit = {
  readonly key: string;
  readonly options: Partial<PostHogConfig>;
};

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function resolveWebsitePostHogHost(raw: string | undefined): string {
  const value = raw?.trim() ?? "";
  if (value === "") return DEFAULT_RELAY_HOST;
  const trimmedPath = value.endsWith("/") && value.length > 1 ? value.replace(/\/+$/, "") : value;
  if (SAFE_RELATIVE_HOST_PATH.test(trimmedPath)) return trimmedPath;
  if (value.startsWith("/")) return DEFAULT_RELAY_HOST;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return DEFAULT_RELAY_HOST;
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    return normalizedPath === "" ? parsed.origin : `${parsed.origin}${normalizedPath}`;
  } catch {
    return DEFAULT_RELAY_HOST;
  }
}

export function safeAppUrl(raw: string | undefined): string {
  const value = raw?.trim() ?? "";
  if (value === "") return DEFAULT_APP_URL;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return DEFAULT_APP_URL;
    return parsed.origin;
  } catch {
    return DEFAULT_APP_URL;
  }
}

function tryReadWebsiteOptOut(storage: StorageLike | null): boolean | undefined {
  if (storage === null) return undefined;
  try {
    return storage.getItem(OPT_OUT_STORAGE_KEY) === "1";
  } catch {
    return undefined;
  }
}

export function readWebsiteOptOut(storage: StorageLike | null): boolean {
  return tryReadWebsiteOptOut(storage) ?? false;
}

export function writeWebsiteOptOut(storage: StorageLike | null, optedOut: boolean): boolean {
  if (storage === null) return false;
  try {
    if (optedOut) {
      storage.setItem(OPT_OUT_STORAGE_KEY, "1");
    } else {
      storage.removeItem(OPT_OUT_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

export type WebsiteOptOutStore = {
  readonly isOptedOut: () => boolean;
  readonly setOptOut: (optedOut: boolean) => void;
  readonly syncFromStorage: (changedKey?: string | null) => boolean;
  readonly subscribe: (listener: (optedOut: boolean) => void) => () => void;
};

export function createWebsiteOptOutStore(getStorage: () => StorageLike | null): WebsiteOptOutStore {
  let optedOutInMemory: boolean | undefined;
  let unpersistedOptOut = false;
  const listeners = new Set<(optedOut: boolean) => void>();

  const isOptedOut = (): boolean => {
    if (optedOutInMemory !== undefined) return optedOutInMemory;
    return readWebsiteOptOut(getStorage());
  };

  return {
    isOptedOut,
    setOptOut(optedOut: boolean) {
      optedOutInMemory = optedOut;
      const persisted = writeWebsiteOptOut(getStorage(), optedOut);
      unpersistedOptOut = optedOut && !persisted;
      for (const listener of listeners) listener(optedOut);
    },
    syncFromStorage(changedKey?: string | null) {
      const stored = tryReadWebsiteOptOut(getStorage());
      if (stored === undefined) return isOptedOut();
      if (unpersistedOptOut && !stored && (changedKey === undefined || changedKey === null)) {
        return true;
      }
      if (stored) unpersistedOptOut = false;
      if (optedOutInMemory !== stored) {
        optedOutInMemory = stored;
        for (const listener of listeners) listener(stored);
      }
      return stored;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function websitePostHogConfig(
  env: WebsitePostHogEnv,
  isOptedOut: () => boolean,
): WebsitePostHogInit | undefined {
  const key = env.NEXT_PUBLIC_POSTHOG_KEY?.trim() ?? "";
  if (key === "") return undefined;

  return {
    key,
    options: {
      api_host: resolveWebsitePostHogHost(env.NEXT_PUBLIC_POSTHOG_HOST),
      ui_host: EU_UI_HOST,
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
      before_send: (event) => (isOptedOut() ? null : event),
    },
  };
}
