import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  applyPlausibleOptOut,
  PLAUSIBLE_DOMAIN,
  PLAUSIBLE_EVENT_PATH,
  PLAUSIBLE_EXCLUDE_KEY,
  PLAUSIBLE_SCRIPT_PATH,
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
    });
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
});
