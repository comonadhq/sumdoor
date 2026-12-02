import { describe, expect, test } from "bun:test";

import { createLruCache } from "./lru";

function clock(start = 1_000) {
  const at = { now: start };
  return { at, now: () => at.now };
}

describe("createLruCache", () => {
  test("an entry answers until ttlMs has passed since it was set, and not at ttlMs", () => {
    const { at, now } = clock();
    const cache = createLruCache<string, string>({ max: 10, ttlMs: 300, now });
    cache.set("key", "value");

    at.now += 299;
    expect(cache.get("key")).toBe("value");
    at.now += 1;
    expect(cache.get("key")).toBeUndefined();
  });

  test("a read does not extend the time to live", () => {
    const { at, now } = clock();
    const cache = createLruCache<string, string>({ max: 10, ttlMs: 300, now });
    cache.set("key", "value");

    at.now += 200;
    expect(cache.get("key")).toBe("value");
    at.now += 100;
    expect(cache.get("key")).toBeUndefined();
  });

  test("a set past max evicts the least recently used entry", () => {
    const cache = createLruCache<string, number>({ max: 2, ttlMs: 300, now: clock().now });
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);

    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual([1, undefined, 3]);
  });

  test("a set of a held key replaces its value without evicting another", () => {
    const cache = createLruCache<string, number>({ max: 2, ttlMs: 300, now: clock().now });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("a", 10);

    expect([cache.get("a"), cache.get("b")]).toEqual([10, 2]);
  });

  test("a set of a held key makes it the most recently used", () => {
    const cache = createLruCache<string, number>({ max: 2, ttlMs: 300, now: clock().now });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("a", 10);
    cache.set("c", 3);

    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual([10, undefined, 3]);
  });

  test("delete removes the entry at once", () => {
    const cache = createLruCache<string, string>({ max: 10, ttlMs: 300, now: clock().now });
    cache.set("key", "value");
    cache.delete("key");

    expect(cache.get("key")).toBeUndefined();
  });
});
