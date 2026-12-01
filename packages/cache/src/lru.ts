import type { Cache } from "./index";

export type LruOptions = {
  readonly max: number;
  readonly ttlMs: number;
  readonly now?: () => number;
};

type Entry<V> = { readonly value: V; readonly setAt: number };

export function createLruCache<K, V>(options: LruOptions): Cache<K, V> {
  const now = options.now ?? Date.now;
  const entries = new Map<K, Entry<V>>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      entries.delete(key);
      if (now() - entry.setAt >= options.ttlMs) return undefined;
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, setAt: now() });
      for (const oldest of entries.keys()) {
        if (entries.size <= options.max) break;
        entries.delete(oldest);
      }
    },
    delete(key) {
      entries.delete(key);
    },
  };
}

export const LRU_PROBE_VERSION = 1;
