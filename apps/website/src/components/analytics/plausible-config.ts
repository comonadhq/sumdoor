import type { StorageLike } from "./posthog-config";

export const PLAUSIBLE_DOMAIN = "sumdoor.com";
export const PLAUSIBLE_SCRIPT_PATH = "/q/script.js";
export const PLAUSIBLE_EVENT_PATH = "/q/event";
export const PLAUSIBLE_EXCLUDE_KEY = "plausible_ignore";

export type WebsitePlausibleEnv = {
  readonly VERCEL_ENV?: string | undefined;
};

export const PLAUSIBLE_SCRIPT_STRATEGY = "afterInteractive" as const;

export type WebsitePlausibleScript = {
  readonly domain: typeof PLAUSIBLE_DOMAIN;
  readonly src: typeof PLAUSIBLE_SCRIPT_PATH;
  readonly api: typeof PLAUSIBLE_EVENT_PATH;
  readonly strategy: typeof PLAUSIBLE_SCRIPT_STRATEGY;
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
    strategy: PLAUSIBLE_SCRIPT_STRATEGY,
  };
}

function eventPathname(input: RequestInfo | URL, base: string): string | undefined {
  try {
    if (typeof input === "string") return new URL(input, base).pathname;
    if (input instanceof URL) return input.pathname;
    return new URL(input.url, base).pathname;
  } catch {
    return undefined;
  }
}

export function shouldDropPlausibleEvent(
  input: RequestInfo | URL,
  eventPath: string,
  isOptedOut: () => boolean,
  base = "https://sumdoor.com",
): boolean {
  if (!isOptedOut()) return false;
  return eventPathname(input, base) === eventPath;
}

type FetchCall = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => ReturnType<typeof fetch>;

export function gateFetch(
  fetchImpl: FetchCall,
  isOptedOut: () => boolean,
  eventPath: string,
): FetchCall {
  return (input, init) => {
    if (shouldDropPlausibleEvent(input, eventPath, isOptedOut)) {
      return Promise.resolve(new Response(null, { status: 202 }));
    }
    return fetchImpl(input, init);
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
