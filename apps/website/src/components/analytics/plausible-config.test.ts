import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  applyPlausibleOptOut,
  gateFetch,
  PLAUSIBLE_DOMAIN,
  PLAUSIBLE_EVENT_PATH,
  PLAUSIBLE_EXCLUDE_KEY,
  PLAUSIBLE_SCRIPT_PATH,
  PLAUSIBLE_SCRIPT_STRATEGY,
  plausibleExcludeBootstrap,
  websitePlausibleScript,
} from "./plausible-config";
import { OPT_OUT_STORAGE_KEY, type StorageLike } from "./posthog-config";

function memoryStorage(seed?: Readonly<Record<string, string>>): StorageLike & {
  readonly keys: () => string[];
} {
  const map = new Map<string, string>(Object.entries(seed ?? {}));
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

function runBootstrap(storage: StorageLike): void {
  const bootstrap = new Function("localStorage", plausibleExcludeBootstrap(OPT_OUT_STORAGE_KEY));
  bootstrap(storage);
}

describe("website Plausible script [control:V-website-plausible]", () => {
  test("stays off unless VERCEL_ENV is production", () => {
    expect(websitePlausibleScript({})).toBeUndefined();
    expect(websitePlausibleScript({ VERCEL_ENV: undefined })).toBeUndefined();
    expect(websitePlausibleScript({ VERCEL_ENV: "" })).toBeUndefined();
    expect(websitePlausibleScript({ VERCEL_ENV: "development" })).toBeUndefined();
    expect(websitePlausibleScript({ VERCEL_ENV: "preview" })).toBeUndefined();
    expect(websitePlausibleScript({ VERCEL_ENV: "Production" })).toBeUndefined();
  });

  test("production pages count sumdoor.com through the first-party script and event paths", () => {
    expect(websitePlausibleScript({ VERCEL_ENV: "production" })).toEqual({
      domain: PLAUSIBLE_DOMAIN,
      src: PLAUSIBLE_SCRIPT_PATH,
      api: PLAUSIBLE_EVENT_PATH,
      strategy: PLAUSIBLE_SCRIPT_STRATEGY,
    });
    expect(PLAUSIBLE_SCRIPT_STRATEGY).toBe("afterInteractive");
    expect(PLAUSIBLE_DOMAIN).toBe("sumdoor.com");
    expect(PLAUSIBLE_SCRIPT_PATH).toBe("/q/script.js");
    expect(PLAUSIBLE_EVENT_PATH).toBe("/q/event");
    expect(PLAUSIBLE_SCRIPT_PATH.includes("plausible")).toBe(false);
    expect(PLAUSIBLE_EVENT_PATH.includes("plausible")).toBe(false);
    expect(existsSync(join(import.meta.dir, "../../app/q/[[...path]]/route.ts"))).toBe(true);
  });

  test("the pre-script bootstrap and the live opt-out share one exclude flag", () => {
    const fresh = memoryStorage();
    runBootstrap(fresh);
    applyPlausibleOptOut(fresh, undefined, false);
    expect(fresh.keys()).toEqual([]);

    const optedOut = memoryStorage({ [OPT_OUT_STORAGE_KEY]: "1" });
    runBootstrap(optedOut);
    expect(optedOut.getItem(PLAUSIBLE_EXCLUDE_KEY)).toBe("true");

    const calls: string[] = [];
    applyPlausibleOptOut(optedOut, (eventName) => calls.push(eventName), true);
    expect(calls).toEqual(["pageview"]);
    expect(optedOut.getItem(PLAUSIBLE_EXCLUDE_KEY)).toBe("true");

    optedOut.removeItem(OPT_OUT_STORAGE_KEY);
    runBootstrap(optedOut);
    expect(optedOut.getItem(PLAUSIBLE_EXCLUDE_KEY)).toBeNull();
    applyPlausibleOptOut(optedOut, (eventName) => calls.push(eventName), false);
    expect(calls).toEqual(["pageview"]);
    expect(optedOut.keys()).toEqual([]);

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
    const blockedCalls: string[] = [];
    applyPlausibleOptOut(blocked, (eventName) => blockedCalls.push(eventName), true);
    expect(blockedCalls).toEqual([]);
    runBootstrap(blocked);
  });

  test("drops event captures when the opt-out cannot be stored", async () => {
    const forwarded: string[] = [];
    const fetchImpl = (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      forwarded.push(url);
      return Promise.resolve(new Response(null, { status: 202 }));
    };
    let optedOut = true;
    const gated = gateFetch(fetchImpl, () => optedOut, PLAUSIBLE_EVENT_PATH);

    const dropped = await gated("/q/event", { method: "POST", body: "{}" });
    expect(dropped.status).toBe(202);
    expect(forwarded).toEqual([]);

    await gated(new Request("https://sumdoor.com/q/event?x=1"), { method: "POST" });
    await gated("https://sumdoor.com/relay/e/", { method: "POST" });
    await gated("/q/script.js");
    expect(forwarded).toEqual(["https://sumdoor.com/relay/e/", "/q/script.js"]);

    optedOut = false;
    await gated("/q/event", { method: "POST", body: "{}" });
    expect(forwarded).toEqual(["https://sumdoor.com/relay/e/", "/q/script.js", "/q/event"]);
  });
});
