import type { StorageLike } from "./posthog-config";

export const PLAUSIBLE_DOMAIN = "sumdoor.com";
export const PLAUSIBLE_SCRIPT_PATH = "/q/script.js";
export const PLAUSIBLE_EVENT_PATH = "/q/event";
export const PLAUSIBLE_EXCLUDE_KEY = "plausible_ignore";

export type WebsitePlausibleEnv = {
  readonly VERCEL_ENV?: string | undefined;
};

export type WebsitePlausibleScript = {
  readonly domain: typeof PLAUSIBLE_DOMAIN;
  readonly src: typeof PLAUSIBLE_SCRIPT_PATH;
  readonly api: typeof PLAUSIBLE_EVENT_PATH;
};

export type PlausiblePageview = (eventName: "pageview") => void;

export function websitePlausibleScript(
  env: WebsitePlausibleEnv,
): WebsitePlausibleScript | undefined {
  if (env.VERCEL_ENV !== "production") return undefined;
  return {
    domain: PLAUSIBLE_DOMAIN,
    src: PLAUSIBLE_SCRIPT_PATH,
    api: PLAUSIBLE_EVENT_PATH,
  };
}

export function plausibleExcludeBootstrap(optOutKey: string): string {
  const optOut = JSON.stringify(optOutKey);
  const exclude = JSON.stringify(PLAUSIBLE_EXCLUDE_KEY);
  return `try{if(localStorage.getItem(${optOut})==="1")localStorage.setItem(${exclude},"true");else localStorage.removeItem(${exclude})}catch(e){}`;
}

export function applyPlausibleOptOut(
  storage: StorageLike | null,
  plausible: PlausiblePageview | undefined,
  optedOut: boolean,
): void {
  if (storage === null) return;
  try {
    if (optedOut) storage.setItem(PLAUSIBLE_EXCLUDE_KEY, "true");
    else storage.removeItem(PLAUSIBLE_EXCLUDE_KEY);
  } catch {
    return;
  }
  if (optedOut && plausible !== undefined) plausible("pageview");
}
